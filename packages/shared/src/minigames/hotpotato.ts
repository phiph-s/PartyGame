import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Bombenpost: one player carries a ticking bomb and passes it on by touching someone.
 * Whoever holds it when it goes off is out. Last one standing wins.
 */

export const HOTPOTATO = {
  half: 11,
  /** capsule-center distance for a pass */
  passDist: 1.3,
  /** the previous holder can't get the bomb back right away */
  noPassBack: 1.0,
  fuseMin: 7,
  fuseMax: 14,
  /** pause between an explosion and the next bomb */
  pause: 2.5,
  blastRadius: 3.5,
} as const;

const CRATE = ['#e0a96d', '#d9925a'];
const PILLAR = ['#7fd1ff', '#b99cff', '#9be27a', '#ff9f80'];

export const hotpotato: MinigameDef = {
  info: {
    id: 'hotpotato',
    name: 'Bombenpost',
    icon: '💣',
    description: 'Wer die tickende Bombe hat, muss sie durch Berühren weitergeben. Wer sie beim Knall hält, fliegt raus – der Letzte gewinnt!',
    controls: 'WASD laufen · Leertaste springen · Berühren = Bombe weitergeben',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const H = HOTPOTATO.half;
    const objects: ArenaObject[] = [];
    // floor (checker tiles on top for readability, no collision)
    objects.push({ kind: 'box', x: ox, y: oy - 0.5, z: oz, hx: H, hy: 0.5, hz: H, color: '#9be27a', tag: 'floor' });
    const n = 5, ts = (2 * H) / n;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i + j) % 2) continue;
        objects.push({ kind: 'box', x: ox - H + ts * (i + 0.5), y: oy + 0.01, z: oz - H + ts * (j + 0.5), hx: ts / 2, hy: 0.01, hz: ts / 2, color: '#c3ef8f', collide: false });
      }
    }
    // low walls all around (striped)
    const wallH = 0.9, seg = 4;
    for (let side = 0; side < 4; side++) {
      for (let k = 0; k < seg; k++) {
        const along = -H + (2 * H / seg) * (k + 0.5);
        const c = k % 2 ? '#ff5a5f' : '#ffffff';
        const horizontal = side < 2;
        const off = side % 2 ? H + 0.3 : -H - 0.3;
        objects.push({
          kind: 'box',
          x: ox + (horizontal ? along : off), y: oy + wallH, z: oz + (horizontal ? off : along),
          hx: horizontal ? H / seg + (k === 0 || k === seg - 1 ? 0.3 : 0) : 0.3, hy: wallH, hz: horizontal ? 0.3 : H / seg + (k === 0 || k === seg - 1 ? 0.3 : 0),
          color: c,
        });
      }
    }
    // invisible barrier above the walls: nobody gets blasted or jumps out of the arena
    for (let side = 0; side < 4; side++) {
      const horizontal = side < 2, off = side % 2 ? H + 0.3 : -H - 0.3;
      objects.push({
        kind: 'box', x: ox + (horizontal ? 0 : off), y: oy + 2 * wallH + 3, z: oz + (horizontal ? off : 0),
        hx: horizontal ? H + 0.6 : 0.3, hy: 3, hz: horizontal ? 0.3 : H + 0.6, color: '#ffffff', visible: false,
      });
    }
    // corner posts
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      objects.push({ kind: 'cyl', x: ox + sx * (H + 0.3), y: oy + 1.3, z: oz + sz * (H + 0.3), hx: 0.55, hy: 1.3, hz: 0, tess: 6, color: '#ffd36e' });
    }
    // center: low hex podium to jump on, with a flag pole (decor)
    objects.push({ kind: 'cyl', x: ox, y: oy + 0.4, z: oz, hx: 1.7, hy: 0.4, hz: 0, tess: 6, color: '#7fd1ff', tag: 'podium' });
    objects.push({ kind: 'cyl', x: ox, y: oy + 0.85, z: oz, hx: 0.9, hy: 0.05, hz: 0, tess: 6, color: '#ffffff', collide: false });
    objects.push({ kind: 'cyl', x: ox, y: oy + 2.5, z: oz, hx: 0.07, hy: 1.7, hz: 0, tess: 6, color: '#5d6470', collide: false });
    objects.push({ kind: 'box', x: ox + 0.5, y: oy + 3.8, z: oz, hx: 0.45, hy: 0.3, hz: 0.03, color: '#ff5a5f', collide: false });
    // obstacles: one quadrant decided by the seed, mirrored into all four (fair for every spawn)
    const slots = [[2.8, 2.8], [7.6, 2.6], [2.6, 7.6], [8.2, 8.2], [5.2, 8.6], [8.6, 5.2]];
    const pick = slots.map(() => rnd());
    const quads: [number, number, boolean][] = [[1, 1, false], [-1, 1, true], [-1, -1, false], [1, -1, true]];
    slots.forEach(([a, b], si) => {
      const r = pick[si];
      if (r < 0.15) return; // empty slot
      const kind = r < 0.6 ? 'crate' : 'pillar';
      const yaw = rnd() * Math.PI;
      const color = kind === 'crate' ? CRATE[si % 2] : PILLAR[si % PILLAR.length];
      const big = rnd() < 0.5;
      for (const [sx, sz, swap] of quads) {
        const x = ox + sx * (swap ? b : a), z = oz + sz * (swap ? a : b);
        if (kind === 'crate') {
          const s = big ? 0.75 : 0.6;
          objects.push({ kind: 'box', x, y: oy + s, z, hx: s, hy: s, hz: s, yaw, color, tag: 'crate' });
        } else {
          objects.push({ kind: 'cyl', x, y: oy + 1.25, z, hx: big ? 0.7 : 0.5, hy: 1.25, hz: 0, tess: 6, yaw, color, tag: 'pillar' });
        }
      }
    });
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - H - 5, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 6.2, y: oy + 1.2, z: oz + Math.sin(a) * 6.2 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - H - 5 }, killY: oy - 10 };
  },
};

/** Spots for the single-player mailbox mode (relative to the arena origin). */
export const HOTPOTATO_MAILBOXES: [number, number][] = [
  [0, 9.5], [0, -9.5], [9.5, 0], [-9.5, 0], [9.6, 9.6], [-9.6, 9.6], [9.6, -9.6], [-9.6, -9.6], [5, 0], [-5, 0], [0, 5], [0, -5],
];
