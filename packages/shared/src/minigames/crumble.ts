import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Bröckelboden: a hex floor where every tile you stand on crumbles shortly after.
 * Keep moving, cut off the others, be the last one standing.
 */

export const CRUMBLE = {
  tileRadius: 1.25,
  rings: 4,
  /** seconds a tile survives after first being stepped on */
  crumbleDelay: 0.75,
  /** after this many seconds untouched tiles start dropping randomly too */
  suddenDeathAt: 35,
} as const;

const COLORS = ['#7fd1ff', '#9be27a', '#ffd36e', '#ff9f80'];

export const crumble: MinigameDef = {
  info: {
    id: 'crumble',
    name: 'Bröckelboden',
    icon: '🧱',
    description: 'Jede Platte, auf der du stehst, bröckelt kurz danach weg. Wer zuletzt noch oben steht, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 75,
  },

  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const r = CRUMBLE.tileRadius;
    const objects: ArenaObject[] = [];
    // axial hex coordinates, flat spacing so tiles nearly touch
    const w = Math.sqrt(3) * r * 0.98;
    for (let q = -CRUMBLE.rings; q <= CRUMBLE.rings; q++) {
      for (let s = -CRUMBLE.rings; s <= CRUMBLE.rings; s++) {
        if (Math.abs(q + s) > CRUMBLE.rings) continue;
        const x = ox + w * (q + s / 2), z = oz + w * s * (Math.sqrt(3) / 2);
        const ring = Math.max(Math.abs(q), Math.abs(s), Math.abs(q + s));
        objects.push({ kind: 'cyl', x, y: oy, z, hx: r, hy: 0.25, hz: 0, tess: 6, yaw: Math.PI / 6, color: COLORS[ring % COLORS.length], tag: 'tile' });
      }
    }
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - 16, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 5.5, y: oy + 1.5, z: oz + Math.sin(a) * 5.5 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 16 }, killY: oy - 10 };
  },
};
