import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Türchen-Glück: a start platform facing a wall with up to 5 doors. Behind every door a short
 * corridor. Pick a door in time, then the floor behind 1–2 doors drops into the pit.
 * Layout coordinates below use a local "depth" d (start platform d ∈ [-9, 0], wall d ∈ [0, 0.5],
 * corridors d ∈ [0.5, 7]); world z = ARENA_ORIGIN.z - d, so the door wall faces +z (towards the sun).
 */

export const DOORS = {
  slots: [-8, -4, 0, 4, 8],
  /** half width / height of a door opening */
  halfW: 1.1,
  height: 3.0,
  wallTop: 4.6,
  wallZ0: 0,
  wallZ1: 0.5,
  corridorEnd: 7,
  /** a player counts as "inside" once the capsule center passed this depth */
  commitZ: 0.95,
  /** first round pick time, shrinking each round */
  pickStart: 7,
  pickStep: 0.7,
  pickMin: 3.5,
  reveal: 2.2,
  drop: 1.9,
} as const;

export const DOOR_COLORS = ['#ff5a5f', '#ffd36e', '#9be27a', '#7fd1ff', '#c7a4ff'];
export const DOOR_NAMES = ['Rot', 'Gelb', 'Grün', 'Blau', 'Lila'];

/** which door slots are used for n doors (symmetric) */
export function doorSlots(n: number): number[] {
  if (n <= 2) return [1, 3];
  if (n === 3) return [1, 2, 3];
  if (n === 4) return [0, 1, 3, 4];
  return [0, 1, 2, 3, 4];
}

/** depth into the corridors of a world z (see layout note above) */
export function doorDepth(z: number): number {
  return ARENA_ORIGIN.z - z;
}
/** world z of a depth */
export function depthZ(d: number): number {
  return ARENA_ORIGIN.z - d;
}

export function pickTime(round: number): number {
  return Math.max(DOORS.pickMin, DOORS.pickStart - (round - 1) * DOORS.pickStep);
}

export const doors: MinigameDef = {
  info: {
    id: 'doors',
    name: 'Türchen-Glück',
    icon: '🚪',
    description: 'Lauf rechtzeitig durch eine der Türen! Hinter 1–2 Türen fällt der Boden weg. Wer zuletzt übrig ist, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: string, extra: Partial<ArenaObject> = {}) => {
      objects.push({
        kind: 'box', x: ox + (x0 + x1) / 2, y: oy + (y0 + y1) / 2, z: oz - (z0 + z1) / 2,
        hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, hz: (z1 - z0) / 2, color, ...extra,
      });
    };
    const { halfW, height, wallTop, wallZ0, wallZ1, corridorEnd } = DOORS;
    const S = DOORS.slots;

    // --- start platform (two-tone stripes) ---
    box(-11, 11, -0.8, 0, -9, 0, '#c9c2b4', { tag: 'start' });
    for (let i = 0; i < 5; i++) box(-11 + i * 4.4 + 0.2, -11 + (i + 1) * 4.4 - 0.2, 0, 0.02, -8.6, -0.4, i % 2 ? '#e9e4d8' : '#f4f1ea', { collide: false });
    // low rails at the sides and back of the start platform
    box(-11.3, -11, 0, 1.1, -9, 0, '#ff9f80');
    box(11, 11.3, 0, 1.1, -9, 0, '#ff9f80');
    box(-11.3, 11.3, 0, 1.1, -9.3, -9, '#ff9f80');
    // invisible walls above the rails: this is a game of luck, not of falling off
    box(-11.3, -11, 1.1, 4, -9, 0, '#ffffff', { visible: false });
    box(11, 11.3, 1.1, 4, -9, 0, '#ffffff', { visible: false });
    box(-11.3, 11.3, 1.1, 4, -9.3, -9, '#ffffff', { visible: false });

    // --- the door wall: segments between the openings + lintels ---
    const edges = [-11.3, ...S.flatMap((x) => [x - halfW, x + halfW]), 11.3];
    for (let k = 0; k < edges.length; k += 2) box(edges[k], edges[k + 1], 0, wallTop, wallZ0, wallZ1, '#f4f1ea');
    for (const x of S) box(x - halfW, x + halfW, height, wallTop, wallZ0, wallZ1, '#f4f1ea');
    // top trim
    box(-11.4, 11.4, wallTop, wallTop + 0.25, wallZ0 - 0.1, wallZ1 + 0.1, '#ff9f80', { collide: false });

    // --- corridors: dividers, back wall, floors (tag floor:k), closable panels (tag panel:k) ---
    const div = [-10.2, -6, -2, 2, 6, 10.2];
    for (const x of div) box(x - 0.2, x + 0.2, 0, wallTop, wallZ1, corridorEnd + 0.4, '#e9e4d8');
    box(-10.4, 10.4, 0, wallTop, corridorEnd, corridorEnd + 0.4, '#e9e4d8');
    S.forEach((x, k) => {
      const c = DOOR_COLORS[k];
      box(x - 1.82, x + 1.82, -0.6, 0, wallZ0, corridorEnd, k % 2 ? '#f4f1ea' : '#ffffff', { tag: 'floor:' + k });
      // colored stripe on the corridor floor (drops with nothing: pure deco above the floor? no — stays on the floor mesh)
      box(x - halfW, x + halfW, 0, height, 0.15, 0.35, c, { tag: 'panel:' + k });
      // door frame (deco)
      box(x - halfW - 0.18, x - halfW + 0.02, 0, height + 0.15, -0.12, wallZ1 + 0.02, c, { collide: false });
      box(x + halfW - 0.02, x + halfW + 0.18, 0, height + 0.15, -0.12, wallZ1 + 0.02, c, { collide: false });
      box(x - halfW - 0.18, x + halfW + 0.18, height, height + 0.2, -0.12, wallZ1 + 0.02, c, { collide: false });
      // little welcome mat in front of each door
      box(x - 1.0, x + 1.0, 0, 0.03, -1.4, -0.2, c, { collide: false });
      // back wall color patch inside the corridor
      box(x - 1.4, x + 1.4, 0.6, 3.2, corridorEnd - 0.05, corridorEnd, c, { collide: false });
    });

    // --- spectator balcony high behind the start platform (looks over the wall into the corridors) ---
    box(-6, 6, 15.6, 16.0, -12, -8, '#c9c2b4', { tag: 'spectator' });
    box(-6, 6, 16.0, 16.8, -8.2, -8, '#ff9f80', { collide: false });
    box(-0.5, 0.5, -6, 15.6, -10.5, -9.5, '#a39a8c', { collide: false });

    // --- deco: floating clouds and bunting ---
    for (let i = 0; i < 10; i++) {
      const x = (rnd() - 0.5) * 60, z = -20 + rnd() * 50, y = -14 - rnd() * 8, r = 2 + rnd() * 3;
      objects.push({ kind: 'cyl', x: ox + x, y: oy + y, z: oz - z, hx: r, hy: 0.6, hz: 0, tess: 7, yaw: rnd() * 3, color: '#ffffff', collide: false });
    }
    for (let i = 0; i < 22; i++) {
      const x = -10.5 + i;
      objects.push({ kind: 'box', x: ox + x, y: oy + wallTop + 0.6 + Math.sin(i * 1.3) * 0.05, z: oz + 0.25, hx: 0.3, hy: 0.25, hz: 0.02, yaw: 0, color: DOOR_COLORS[i % 5], collide: false });
    }

    const spawns = [];
    for (let i = 0; i < 8; i++) spawns.push({ x: ox + 7 - i * 2, y: oy + 1.2, z: oz + 5.5 });
    return {
      objects,
      spawns,
      spectator: { x: ox, y: oy + 17.2, z: oz + 10.5 },
      killY: oy - 10,
      spawnYaw: Math.PI,
    };
  },
};
