import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Farbspur: a square floor made of a 16×16 grid of cells. Every cell you stand on turns into your
 * color (overwriting others). Paint buckets splash a big blob, jump pads fling you across the
 * field, crates block the way. Score = number of cells in your color when time runs out.
 *
 * Collision is one big floor box; the client draws the cells as one mesh with vertex colors.
 * Grid encoding (server state `g`): one char per cell, row-major (x fastest):
 *   '.' = unpainted, '#' = blocked (crate / pad), '0'..'7' = participant index
 */

export const PAINT = {
  /** cells per side */
  n: 16,
  /** cell size (m) */
  cell: 1.25,
  /** floor top */
  floorY: ARENA_ORIGIN.y + 0.4,
  /** splash radius of a paint bucket (m) */
  splash: 2.3,
  /** jump pad launch */
  padVy: 15,
  padPush: 5,
  padR: 0.6,
  crateH: 1.1,
  bucketR: 1.0,
} as const;

/** half size of the painted field */
export const PAINT_HALF = (PAINT.n * PAINT.cell) / 2;

/** cell index at world x/z, -1 outside the field */
export function paintCellAt(x: number, z: number): number {
  const gx = Math.floor((x - ARENA_ORIGIN.x + PAINT_HALF) / PAINT.cell);
  const gz = Math.floor((z - ARENA_ORIGIN.z + PAINT_HALF) / PAINT.cell);
  if (gx < 0 || gz < 0 || gx >= PAINT.n || gz >= PAINT.n) return -1;
  return gz * PAINT.n + gx;
}
/** world x of the center of cell column gx */
export function paintCellX(gx: number): number { return ARENA_ORIGIN.x - PAINT_HALF + (gx + 0.5) * PAINT.cell; }
export function paintCellZ(gz: number): number { return ARENA_ORIGIN.z - PAINT_HALF + (gz + 0.5) * PAINT.cell; }

export interface PaintLayout {
  /** blocked cells (under crates and pads) */
  blocked: Uint8Array;
  /** jump pads: cell index + center */
  pads: { cell: number; x: number; z: number }[];
}

/**
 * Deterministic layout from the seed (4-fold rotational symmetry → fair for every spawn):
 * 4 crates of 2×2 cells and 4 jump pads.
 */
export function paintLayout(seed: number): PaintLayout {
  const rnd = seeded(seed ^ 0x5a17);
  const n = PAINT.n;
  const blocked = new Uint8Array(n * n);
  // rotate a cell (gx, gz) by 90° k times around the field center
  const rot = (gx: number, gz: number, k: number): [number, number] => {
    let x = gx, z = gz;
    for (let i = 0; i < k; i++) { const t = x; x = n - 1 - z; z = t; }
    return [x, z];
  };
  // crate: 2×2 block with its lower corner in quadrant cells 2..3, away from spawns
  const cx = 2 + Math.floor(rnd() * 2), cz = 2 + Math.floor(rnd() * 2);
  const crateCells: [number, number][] = [[cx, cz], [cx + 1, cz], [cx, cz + 1], [cx + 1, cz + 1]];
  for (let k = 0; k < 4; k++) for (const [x, z] of crateCells) { const [a, b] = rot(x, z, k); blocked[b * n + a] = 1; }
  // pad: one cell near the edge middle-ish, not on a crate
  let px = 0, pz = 0;
  for (let tries = 0; tries < 20; tries++) {
    px = 1 + Math.floor(rnd() * 2); pz = 5 + Math.floor(rnd() * 3);
    if (!blocked[pz * n + px]) break;
  }
  const pads: PaintLayout['pads'] = [];
  for (let k = 0; k < 4; k++) {
    const [a, b] = rot(px, pz, k);
    blocked[b * n + a] = 1;
    pads.push({ cell: b * n + a, x: paintCellX(a), z: paintCellZ(b) });
  }
  return { blocked, pads };
}

/** blocked cells + pads recovered from a built arena (server/client don't need the seed) */
export function paintLayoutFromArena(arena: ArenaDef): PaintLayout {
  const blocked = new Uint8Array(PAINT.n * PAINT.n);
  const pads: PaintLayout['pads'] = [];
  for (const o of arena.objects) {
    if (o.tag === 'pad') {
      const c = paintCellAt(o.x, o.z);
      if (c >= 0) { blocked[c] = 1; pads.push({ cell: c, x: o.x, z: o.z }); }
    } else if (o.tag === 'crate') {
      for (let gz = 0; gz < PAINT.n; gz++) for (let gx = 0; gx < PAINT.n; gx++) {
        if (Math.abs(paintCellX(gx) - o.x) < o.hx && Math.abs(paintCellZ(gz) - o.z) < o.hz) blocked[gz * PAINT.n + gx] = 1;
      }
    }
  }
  return { blocked, pads };
}

export const paint: MinigameDef = {
  info: {
    id: 'paint',
    name: 'Farbspur',
    icon: '🖌️',
    description: 'Jedes Feld, über das du läufst, bekommt deine Farbe. Farbeimer klecksen groß! Wer am Ende die meisten Felder hat, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 45,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const H = PAINT_HALF, fy = PAINT.floorY;
    const objects: ArenaObject[] = [];
    // 0: the floor (one collider; the client lays the colored cell mesh on top)
    objects.push({ kind: 'box', x: ox, y: oy, z: oz, hx: H, hy: 0.4, hz: H, color: '#d9d2c4', tag: 'floor' });
    // base skirt below the floor
    objects.push({ kind: 'box', x: ox, y: oy - 1.0, z: oz, hx: H - 0.6, hy: 0.6, hz: H - 0.6, color: '#a89f8f', collide: false });
    // low rim around the field (stops walking off, a jump still gets you over)
    const rimH = 0.35, rimT = 0.3;
    const rimCols = ['#ff9f80', '#7fd1ff', '#9be27a', '#ffd36e'];
    objects.push({ kind: 'box', x: ox, y: fy + rimH - 0.25, z: oz - H - rimT, hx: H + rimT * 2, hy: rimH + 0.15, hz: rimT, color: rimCols[0], tag: 'rim' });
    objects.push({ kind: 'box', x: ox, y: fy + rimH - 0.25, z: oz + H + rimT, hx: H + rimT * 2, hy: rimH + 0.15, hz: rimT, color: rimCols[1], tag: 'rim' });
    objects.push({ kind: 'box', x: ox - H - rimT, y: fy + rimH - 0.25, z: oz, hx: rimT, hy: rimH + 0.15, hz: H, color: rimCols[2], tag: 'rim' });
    objects.push({ kind: 'box', x: ox + H + rimT, y: fy + rimH - 0.25, z: oz, hx: rimT, hy: rimH + 0.15, hz: H, color: rimCols[3], tag: 'rim' });
    // corner posts with paint-pot tops
    const potCols = ['#ff5a5f', '#5fb8ff', '#7be35a', '#ffc531'];
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], i) => {
      const x = ox + sx * (H + rimT), z = oz + sz * (H + rimT);
      objects.push({ kind: 'cyl', x, y: fy + 0.6, z, hx: 0.7, hy: 1.0, hz: 0, tess: 8, color: '#f4efe6' });
      objects.push({ kind: 'cyl', x, y: fy + 1.65, z, hx: 0.6, hy: 0.06, hz: 0, tess: 8, color: potCols[i], collide: false });
    });
    // crates and jump pads
    const lay = paintLayout(seed);
    const n = PAINT.n;
    const crateCols = ['#c98bff', '#ff9f80', '#7fd1ff', '#9be27a'];
    const seen = new Uint8Array(n * n);
    let ci = 0;
    const isPad = new Set(lay.pads.map((p) => p.cell));
    for (let gz = 0; gz < n; gz++) for (let gx = 0; gx < n; gx++) {
      const i = gz * n + gx;
      if (!lay.blocked[i] || seen[i] || isPad.has(i)) continue;
      // a 2×2 crate starts at its lowest x/z cell
      seen[i] = seen[i + 1] = seen[i + n] = seen[i + n + 1] = 1;
      const x = paintCellX(gx) + PAINT.cell / 2, z = paintCellZ(gz) + PAINT.cell / 2;
      objects.push({ kind: 'box', x, y: fy + PAINT.crateH / 2, z, hx: PAINT.cell - 0.04, hy: PAINT.crateH / 2, hz: PAINT.cell - 0.04, color: crateCols[ci % 4], tag: 'crate' });
      objects.push({ kind: 'box', x, y: fy + PAINT.crateH + 0.03, z, hx: PAINT.cell - 0.25, hy: 0.03, hz: PAINT.cell - 0.25, color: '#f4efe6', collide: false });
      ci++;
    }
    for (const p of lay.pads) {
      objects.push({ kind: 'cyl', x: p.x, y: fy + 0.05, z: p.z, hx: PAINT.padR, hy: 0.05, hz: 0, tess: 8, color: '#ff5aa8', collide: false, tag: 'pad' });
      objects.push({ kind: 'cyl', x: p.x, y: fy + 0.11, z: p.z, hx: PAINT.padR * 0.55, hy: 0.02, hz: 0, tess: 8, color: '#fff3a0', collide: false, tag: 'padtop' });
    }
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - H - 6, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 6.2, y: fy + 1.0, z: oz + Math.sin(a) * 6.2 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - H - 6 }, killY: oy - 10 };
  },
};
