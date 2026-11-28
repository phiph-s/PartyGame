import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Paare finden: a 6x6 floor of face-down tiles. Stepping on a tile flips it for everyone; the
 * first tile you flip stays open until you step on a second one. Same symbol = pair (+2 points),
 * otherwise both turn back after a moment. The solution lives only on the server.
 */

export const PAIRS = {
  cols: 6,
  rows: 6,
  pitch: 2.4,
  /** half size of a tile (gap = pitch - 2*half) */
  half: 1.08,
  /** tiles stand this high above the base floor */
  tileTop: ARENA_ORIGIN.y + 0.2,
  baseTop: ARENA_ORIGIN.y + 0.05,
  /** you must be this far inside a tile for it to count (seams don't flip) */
  inset: 0.02,
  /** a wrong pair stays visible this long */
  showWrong: 1.1,
  /** an open first tile closes by itself after this long */
  openTimeout: 9,
  points: 2,
  /** size of the walkway floor around the grid (half) */
  floorHalf: 10.2,
} as const;

export const PAIRS_N = PAIRS.cols * PAIRS.rows;

/** Symbols: 9 shapes x 2 colours = 18 pairs. Shape = id % 9, colour variant = id / 9 | 0. */
export const PAIR_SHAPES = ['star', 'heart', 'ring', 'moon', 'diamond', 'cube', 'pyramid', 'plus', 'flower'] as const;
export type PairShape = typeof PAIR_SHAPES[number];
export const PAIR_EMOJI: Record<PairShape, string> = {
  star: '⭐', heart: '❤', ring: '⭕', moon: '🌙', diamond: '💎', cube: '🧊', pyramid: '🔺', plus: '➕', flower: '🌸',
};
/** [colour hex, German name] per shape and variant (variant 0 warm, 1 cool) */
const PAIR_COLORS: [string, string][][] = [
  [['#ffc928', 'gelb'], ['#3f8cff', 'blau']],     // star
  [['#ff3f55', 'rot'], ['#b46bff', 'lila']],      // heart
  [['#ff9a1f', 'orange'], ['#20c9b8', 'türkis']], // ring
  [['#ffd84a', 'gelb'], ['#7a86ff', 'blau']],     // moon
  [['#ff5ab8', 'pink'], ['#35d0ff', 'hellblau']], // diamond
  [['#ff7a3a', 'orange'], ['#4fd67a', 'grün']],   // cube
  [['#ff4a4a', 'rot'], ['#41b86a', 'grün']],      // pyramid
  [['#ffb21f', 'gold'], ['#5a7dff', 'blau']],     // plus
  [['#ff7ac8', 'pink'], ['#9b6bff', 'lila']],     // flower
];
export function pairShape(sym: number): PairShape { return PAIR_SHAPES[sym % PAIR_SHAPES.length]; }
export function pairColor(sym: number): string { return PAIR_COLORS[sym % 9][Math.floor(sym / 9) % 2][0]; }
export function pairLabel(sym: number): string {
  return `${PAIR_EMOJI[pairShape(sym)]} ${PAIR_COLORS[sym % 9][Math.floor(sym / 9) % 2][1]}`;
}

/** tile center of index i (row-major) */
export function pairTilePos(i: number): { x: number; z: number } {
  const c = i % PAIRS.cols, r = Math.floor(i / PAIRS.cols);
  return {
    x: ARENA_ORIGIN.x + (c - (PAIRS.cols - 1) / 2) * PAIRS.pitch,
    z: ARENA_ORIGIN.z + (r - (PAIRS.rows - 1) / 2) * PAIRS.pitch,
  };
}

/** tile under (x, z), at least `inset` inside it, or -1 */
export function pairTileAt(x: number, z: number, inset: number = PAIRS.inset): number {
  const fx = (x - ARENA_ORIGIN.x) / PAIRS.pitch + PAIRS.cols / 2;
  const fz = (z - ARENA_ORIGIN.z) / PAIRS.pitch + PAIRS.rows / 2;
  const c = Math.floor(fx), r = Math.floor(fz);
  if (c < 0 || r < 0 || c >= PAIRS.cols || r >= PAIRS.rows) return -1;
  const i = r * PAIRS.cols + c;
  const p = pairTilePos(i);
  const lim = PAIRS.half - inset;
  if (Math.abs(x - p.x) > lim || Math.abs(z - p.z) > lim) return -1;
  return i;
}

const TILE_COLORS = ['#fff1d6', '#ffe2b8'];
const DECO = ['#ff5a5f', '#ffd36e', '#7fd1ff', '#9be27a', '#c58cff', '#ff9f80'];

export const pairs: MinigameDef = {
  info: {
    id: 'pairs',
    name: 'Paare finden',
    icon: '🃏',
    description: 'Tritt auf Platten, um ihr Symbol aufzudecken. Deck zwei gleiche nacheinander auf: Paar gefunden, +2 Punkte! Schau den anderen zu und merk dir die Symbole.',
    controls: 'WASD laufen · Leertaste springen (über Platten hüpfen deckt nicht auf)',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };
    // tiles first: object index = tile index
    for (let i = 0; i < PAIRS_N; i++) {
      const p = pairTilePos(i);
      const c = i % PAIRS.cols, r = Math.floor(i / PAIRS.cols);
      add({ kind: 'box', x: p.x, y: PAIRS.tileTop - 0.15, z: p.z, hx: PAIRS.half, hy: 0.15, hz: PAIRS.half, color: TILE_COLORS[(c + r) % 2], tag: 'tile' });
    }
    const F = PAIRS.floorHalf;
    // base floor + darker grid bed under the tiles
    add({ kind: 'box', x: ox, y: PAIRS.baseTop - 0.4, z: oz, hx: F, hy: 0.4, hz: F, color: '#9fd8ff', tag: 'floor' });
    const gh = PAIRS.cols * PAIRS.pitch / 2 + 0.12;
    add({ kind: 'box', x: ox, y: PAIRS.baseTop + 0.005, z: oz, hx: gh, hy: 0.01, hz: gh, color: '#6d8fb8', collide: false });
    add({ kind: 'box', x: ox, y: PAIRS.baseTop - 1.3, z: oz, hx: F - 0.8, hy: 0.6, hz: F - 0.8, color: '#7fb6e0', collide: false });
    // rim: colourful low border blocks + invisible walls
    for (let s = 0; s < 4; s++) {
      const n = 8;
      for (let k = 0; k < n; k++) {
        const along = -F + (k + 0.5) * (2 * F / n);
        const col = DECO[(k + s * 2) % DECO.length];
        const [x, z] = s === 0 ? [ox + along, oz + F + 0.3] : s === 1 ? [ox + along, oz - F - 0.3] : s === 2 ? [ox + F + 0.3, oz + along] : [ox - F - 0.3, oz + along];
        const along2 = F / n - 0.04;
        add({ kind: 'box', x, y: PAIRS.baseTop + 0.35, z, hx: s < 2 ? along2 : 0.3, hy: 0.4, hz: s < 2 ? 0.3 : along2, color: col, tag: 'rim' });
      }
      const [x, z, hx, hz] = s === 0 ? [ox, oz + F + 0.4, F + 0.7, 0.2] : s === 1 ? [ox, oz - F - 0.4, F + 0.7, 0.2] : s === 2 ? [ox + F + 0.4, oz, 0.2, F + 0.7] : [ox - F - 0.4, oz, 0.2, F + 0.7];
      add({ kind: 'box', x, y: PAIRS.baseTop + 2.2, z, hx, hy: 2.2, hz, color: '#ffffff', visible: false, tag: 'wall' });
    }
    // corner towers with spinning-card-like toppers
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x = ox + sx * (F + 0.3), z = oz + sz * (F + 0.3);
      add({ kind: 'cyl', x, y: PAIRS.baseTop + 1.4, z, hx: 0.7, hy: 1.4, hz: 0, tess: 8, color: '#fff4e0', tag: 'tower' });
      add({ kind: 'cyl', x, y: PAIRS.baseTop + 2.95, z, hx: 0.9, hy: 0.15, hz: 0, tess: 8, color: DECO[(sx + 1 + (sz + 1) / 2) % DECO.length], tag: 'tower' });
      add({ kind: 'box', x, y: PAIRS.baseTop + 3.9, z, hx: 0.55, hy: 0.75, hz: 0.06, yaw: rnd() * Math.PI, color: DECO[(sx + 2 + sz + 3) % DECO.length], collide: false, tag: 'deco' });
    }
    // floating decorative cards around the arena (seeded)
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + rnd() * 0.3, d = F + 4 + rnd() * 3;
      add({ kind: 'box', x: ox + Math.cos(a) * d, y: oy + 1 + rnd() * 5, z: oz + Math.sin(a) * d, hx: 0.6, hy: 0.8, hz: 0.05, yaw: rnd() * Math.PI, color: DECO[i % DECO.length], collide: false, tag: 'deco' });
    }
    // spectator balcony
    add({ kind: 'box', x: ox, y: oy + 8, z: oz - F - 5, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });

    // spawns on the walkway, 2 per side, opposite sides first
    const sp = F - 1.4;
    const spawns: { x: number; y: number; z: number }[] = [];
    const y = PAIRS.baseTop + 1.0;
    // in line with tile centers, so walking straight in crosses tiles (not a seam)
    for (const off of [-PAIRS.pitch / 2, PAIRS.pitch * 1.5]) {
      spawns.push({ x: ox + off, y, z: oz - sp }, { x: ox - off, y, z: oz + sp }, { x: ox - sp, y, z: oz - off }, { x: ox + sp, y, z: oz + off });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 9.5, z: oz - F - 5 }, killY: oy - 9 };
  },
};
