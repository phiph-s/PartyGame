import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Sumo-Ring: a round arena made of concentric rings of segments. Outer rings drop away
 * over time (with a wobble warning first). Punch others off; last one standing wins.
 */

export const SUMO = {
  /** ring outer radii (ring 0 = centre disc) */
  radii: [2.2, 4.4, 6.4, 8.4],
  /** segments per ring (ring 0 = 1 disc) */
  segments: [1, 8, 12, 16],
  /** when each ring starts / finishes dropping (seconds since GO), ring 3 first */
  dropFrom: [0, 44, 30, 14],
  dropTo: [0, 53, 40, 25],
  warn: 1.6,
  punch: { range: 2.3, cosHalf: Math.cos((35 * Math.PI) / 180), cooldown: 0.7, push: 10.5, up: 4, stun: 0.5 },
  dash: { cooldown: 3, speed: 13, time: 0.3, push: 9, up: 3.5 },
} as const;

const RING_COLORS = ['#ffd36e', '#ff9f80', '#7fd1ff', '#9be27a'];
const RING_COLORS_B = ['#ffd36e', '#ffb59c', '#a6e0ff', '#b8eea0'];

export const sumo: MinigameDef = {
  info: {
    id: 'sumo',
    name: 'Sumo-Ring',
    icon: '🥋',
    description: 'Schubs die anderen aus dem Ring! Der Rand bröckelt nach und nach weg – wer zuletzt oben steht, gewinnt.',
    controls: 'WASD laufen · Linksklick schlagen · Rechtsklick sprinten · Leertaste springen',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    const R = SUMO.radii;
    /*
     * Every segment is two objects: an invisible collider (all tops exactly at the same height, so
     * walking over seams is perfectly smooth) followed by its visible twin (no collision), whose top
     * is offset by a few millimetres per ring/segment so overlapping faces never z-fight.
     * Segment id = collider index; visible mesh = id + 1.
     */
    const seg = (o: Omit<ArenaObject, 'y' | 'collide' | 'visible'> & { top: number; vis: number }, r: number) => {
      const { top, vis, ...rest } = o;
      objects.push({ ...rest, y: oy + top - rest.hy, visible: false, tag: 'seg:' + r });
      objects.push({ ...rest, y: oy + top + vis - rest.hy, collide: false, tag: 'segv:' + r });
    };
    seg({ kind: 'cyl', x: ox, z: oz, hx: R[0], hy: 0.5, hz: 0, tess: 8, yaw: Math.PI / 8, color: RING_COLORS[0], top: 0, vis: 0.012 }, 0);
    const rot0 = rnd() * Math.PI;
    for (let r = 1; r < R.length; r++) {
      const n = SUMO.segments[r];
      const nIn = SUMO.segments[r - 1] === 1 ? 8 : SUMO.segments[r - 1];
      // inner edge tucks under the inner ring's flat chords; outer corners sit on the circle
      const inner = R[r - 1] * Math.cos(Math.PI / nIn) - 0.08;
      const outer = R[r] * Math.cos(Math.PI / n);
      const hw = R[r] * Math.sin(Math.PI / n);
      const rc = (inner + outer) / 2, hd = (outer - inner) / 2;
      const off = rot0 * r;
      for (let k = 0; k < n; k++) {
        const a = off + (k / n) * Math.PI * 2;
        const hy = 0.45 - r * 0.05;
        seg({
          kind: 'box', x: ox + Math.sin(a) * rc, z: oz + Math.cos(a) * rc,
          hx: hw, hy, hz: hd, yaw: a, color: k % 2 ? RING_COLORS_B[r] : RING_COLORS[r], top: 0, vis: 0.009 - r * 0.003 - (k % 2) * 0.0015,
        }, r);
      }
    }
    // decorative lanterns floating around the ring
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + 0.3;
      const x = Math.sin(a) * 13, z = Math.cos(a) * 13, y = 2.5 + rnd() * 3;
      objects.push({ kind: 'cyl', x: ox + x, y: oy + y, z: oz + z, hx: 0.5, hy: 0.6, hz: 0, tess: 6, color: k % 2 ? '#ff5a5f' : '#ffd36e', collide: false, tag: 'lantern' });
      objects.push({ kind: 'cyl', x: ox + x, y: oy + y + 0.7, z: oz + z, hx: 0.3, hy: 0.1, hz: 0, tess: 6, color: '#333344', collide: false });
      objects.push({ kind: 'cyl', x: ox + x, y: oy + y - 0.7, z: oz + z, hx: 0.3, hy: 0.1, hz: 0, tess: 6, color: '#333344', collide: false });
    }
    // underside: a big dark cone-ish stack so the ring reads as a floating island
    objects.push({ kind: 'cyl', x: ox, y: oy - 2.5, z: oz, hx: 1.6, hy: 2, hz: 0, tess: 8, color: '#8a8478', collide: false });
    objects.push({ kind: 'cyl', x: ox, y: oy - 5, z: oz, hx: 0.8, hy: 1, hz: 0, tess: 8, color: '#6f6a60', collide: false });
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - 15, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.sin(a) * 5.4, y: oy + 1.2, z: oz + Math.cos(a) * 5.4 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 15 }, killY: oy - 9 };
  },
};
