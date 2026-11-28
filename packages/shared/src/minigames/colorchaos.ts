import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Farbchaos: a grid of colored tiles. A color is announced, a countdown runs, then every tile
 * of another color drops away. Tiles come back reshuffled, the countdown gets shorter.
 * Last one standing wins.
 */

export const CC = {
  /** tiles per side */
  grid: 7,
  /** tile pitch (center to center) */
  pitch: 2.2,
  /** half size of a tile (small gap between tiles) */
  half: 1.04,
  /** countdown of the first round, shrinks by `cdStep` per round down to `cdMin` */
  cdStart: 2.6,
  cdStep: 0.25,
  cdMin: 0.85,
  /** how long the wrong tiles stay gone */
  dropTime: 1.2,
  /** pause after the tiles came back (new colors visible, no color announced yet) */
  pauseTime: 0.5,
} as const;

export const CC_COLORS = ['#ff5a5f', '#ffd36e', '#7be35a', '#5fb8ff', '#c98bff'] as const;
export const CC_NAMES = ['Rot', 'Gelb', 'Grün', 'Blau', 'Lila'] as const;

/**
 * Balanced random coloring of the grid: every color appears equally often (±1) and from every
 * tile each color is within 2 tiles (Chebyshev) where possible, so a short countdown stays fair.
 */
export function ccShuffle(rnd: () => number): number[] {
  const n = CC.grid, N = n * n, k = CC_COLORS.length;
  let best: number[] = [], bestBad = Infinity;
  for (let attempt = 0; attempt < 40 && bestBad > 0; attempt++) {
    const c: number[] = [];
    const off = Math.floor(rnd() * k);
    for (let i = 0; i < N; i++) c.push((i + off) % k);
    for (let i = N - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = c[i]; c[i] = c[j]; c[j] = t;
    }
    let bad = 0;
    for (let i = 0; i < N; i++) {
      const x = i % n, z = Math.floor(i / n);
      let seen = 0;
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= n || zz >= n) continue;
        seen |= 1 << c[zz * n + xx];
      }
      for (let col = 0; col < k; col++) if (!(seen & (1 << col))) bad++;
    }
    if (bad < bestBad) { bestBad = bad; best = c; }
  }
  return best;
}

export const colorchaos: MinigameDef = {
  info: {
    id: 'colorchaos',
    name: 'Farbchaos',
    icon: '🎨',
    description: 'Eine Farbe wird angesagt – stell dich rechtzeitig auf ein Feld dieser Farbe, alle anderen Felder fallen weg. Wer zuletzt steht, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const colors = ccShuffle(rnd);
    const n = CC.grid, objects: ArenaObject[] = [];
    const c0 = -(n - 1) / 2;
    // tiles: indices 0 .. n*n-1, row-major (x fastest)
    for (let i = 0; i < n * n; i++) {
      const gx = i % n, gz = Math.floor(i / n);
      objects.push({
        kind: 'box', x: ox + (c0 + gx) * CC.pitch, y: oy, z: oz + (c0 + gz) * CC.pitch,
        hx: CC.half, hy: 0.3, hz: CC.half, color: CC_COLORS[colors[i]], tag: 'tile',
      });
    }
    // four corner towers with a beacon on top (the view recolors the beacons)
    const r = (n / 2) * CC.pitch + 2.2;
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = ox + sx * r, z = oz + sz * r;
      objects.push({ kind: 'cyl', x, y: oy - 1, z, hx: 0.7, hy: 4, hz: 0, tess: 8, color: '#c9c2b4', collide: false, tag: 'tower' });
      objects.push({ kind: 'cyl', x, y: oy + 3.3, z, hx: 1.05, hy: 0.3, hz: 0, tess: 8, color: '#a69d8f', collide: false, tag: 'tower' });
      objects.push({ kind: 'box', x, y: oy + 4.6, z, hx: 0.75, hy: 0.75, hz: 0.75, yaw: Math.PI / 4, color: '#ffffff', collide: false, tag: 'beacon' });
    }
    // invisible kinematic dummy: makes the framework refresh the physics world every tick, so
    // ctx.setObject() on/off takes effect for collision immediately (see animate below)
    objects.push({ kind: 'box', x: ox, y: oy - 30, z: oz, hx: 0.1, hy: 0.1, hz: 0.1, color: '#000000', visible: false, collide: false, kinematic: true, tag: 'sync' });
    // spectator balcony
    const sz = oz - r - 3.5;
    objects.push({ kind: 'box', x: ox, y: oy + 5, z: sz, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      spawns.push({ x: ox + Math.cos(a) * 4.2, y: oy + 1.5, z: oz + Math.sin(a) * 4.2 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 6.5, z: sz }, killY: oy - 10 };
  },

  /** no-op: only there so the framework steps the physics world each tick (setObject needs that) */
  animate() {},
};
