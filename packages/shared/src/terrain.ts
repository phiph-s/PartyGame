/*
 * Terrain of the test island: deterministic height function + jittered grid mesh.
 * Water level is y = 0.
 */

export const WORLD_SIZE = 140;
export const GRID = 70;
const ISLAND_RADIUS = 38;

// ---- deterministic noise ----
export function hash2(x: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x: number, z: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), w = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
}
export function fbm(x: number, z: number): number {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < 4; i++) { s += valueNoise(x * f, z * f) * amp; f *= 2; amp *= 0.5; }
  return s / 0.9375;
}
export const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Smooth analytic height. Water level is y = 0. */
export function terrainHeight(x: number, z: number): number {
  // slightly non-circular coastline
  const ang = Math.atan2(z, x);
  const r = ISLAND_RADIUS * (1 + 0.12 * Math.sin(ang * 3 + 1.3) + 0.06 * Math.sin(ang * 7));
  const d = Math.hypot(x, z) / r;
  const land = 1 - smoothstep(0.75, 1.05, d);
  const hills = fbm(x * 0.045 + 10, z * 0.045 - 4);
  let h = 0.8 + Math.pow(hills, 1.6) * 9 * (1 - d * 0.6);
  // flat spawn plaza in the middle
  const plaza = smoothstep(9, 5, Math.hypot(x, z));
  h = h * (1 - plaza) + 1.6 * plaza;
  return h * land - 4 * (1 - land);
}

export interface TerrainMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

/** Jittered grid so the low-poly facets look organic. */
export function buildTerrainMesh(height: (x: number, z: number) => number = terrainHeight, size = WORLD_SIZE, grid = GRID): TerrainMesh {
  const GRID = grid, WORLD_SIZE = size;
  const n = GRID + 1;
  const cell = WORLD_SIZE / GRID;
  const positions = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const edge = i === 0 || j === 0 || i === GRID || j === GRID;
      const jx = edge ? 0 : (hash2(i * 7, j * 13) - 0.5) * cell * 0.6;
      const jz = edge ? 0 : (hash2(i * 17, j * 3) - 0.5) * cell * 0.6;
      const x = -WORLD_SIZE / 2 + i * cell + jx;
      const z = -WORLD_SIZE / 2 + j * cell + jz;
      const k = (j * n + i) * 3;
      positions[k] = x;
      positions[k + 1] = height(x, z);
      positions[k + 2] = z;
    }
  }
  const indices = new Uint32Array(GRID * GRID * 6);
  let o = 0;
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // alternate diagonal for a less regular look; CW winding seen from above (Babylon front faces)
      if ((i + j) & 1) { indices.set([a, c, b, b, c, d], o); }
      else { indices.set([a, c, d, a, d, b], o); }
      o += 6;
    }
  }
  return { positions, indices };
}

