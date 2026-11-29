import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Gipfelsturm: a long mountain road climbing towards +Z (four slopes of 15° → 25° with flat
 * landings in between), side paths beyond low rails on both sides (fewer obstacles, but no
 * railing to the abyss), cover rocks on two landings and a gap to jump on the middle landing.
 * Everything rolls/drives down from a gate below the summit: snowballs, barrels, boulders, logs
 * and cars. Getting hit = big knockback down the slope; falling off respawns you on the landing
 * below. First on top wins, then by height reached.
 *
 * Obstacle motion is deterministic from its spawn parameters (`obstaclePose`), server hit checks
 * and client rendering use the same function.
 */

export const UH = {
  y0: ARENA_ORIGIN.y + 0.4,
  /** half width of the whole road (main road + side paths) */
  halfW: 10.4,
  /** half width of the main road (rails sit just outside) */
  mainW: 7.0,
  railX: 7.3,
  /** obstacles appear here (just below the summit lip) */
  spawnZ: 61.6,
  /** drop-in time before an obstacle starts rolling */
  drop: 0.5,
  dropH: 5.5,
  /** obstacles vanish here (bottom of the first slope; the start plaza is safe) */
  endZ: -66.5,
  /** finish: past this z on the summit */
  finishZ: 64.5,
  /** full intensity after this many seconds */
  ramp: 55,
  lanes: [-6, -4, -2, 0, 2, 4, 6],
  sideLanes: [-9, 9],
  /** main-road gap on landing 2 */
  gapZ0: 1.0, gapZ1: 3.2,
} as const;

/** profile: [kind, horizontal length, slope degrees] from the start plaza up */
const PROFILE: [('flat' | 'slope'), number, number][] = [
  ['flat', 12, 0], ['slope', 30, 15], ['flat', 7, 0], ['slope', 28, 19], ['flat', 9, 0],
  ['slope', 28, 22], ['flat', 7, 0], ['slope', 22, 25], ['flat', 16, 0],
];
export const UH_Z0 = ARENA_ORIGIN.z - 80;

export interface Seg { flat: boolean; z0: number; z1: number; y0: number; y1: number; a: number }
export const SEGMENTS: Seg[] = (() => {
  const out: Seg[] = [];
  let z = UH_Z0, y = UH.y0;
  for (const [k, L, deg] of PROFILE) {
    const a = (deg * Math.PI) / 180;
    const rise = k === 'slope' ? L * Math.tan(a) : 0;
    out.push({ flat: k === 'flat', z0: z, z1: z + L, y0: y, y1: y + rise, a });
    z += L; y += rise;
  }
  return out;
})();
export const UH_TOP_Y = SEGMENTS[SEGMENTS.length - 1].y1;
export const UH_TOTAL = UH_TOP_Y - UH.y0;

/** road surface height at z (gap ignored) */
export function surfaceY(z: number): number {
  const s = SEGMENTS;
  if (z <= s[0].z0) return s[0].y0;
  for (const g of s) if (z <= g.z1) return g.y0 + (g.y1 - g.y0) * (z - g.z0) / (g.z1 - g.z0);
  return s[s.length - 1].y1;
}
/** slope angle at z */
export function slopeAt(z: number): number {
  for (const g of SEGMENTS) if (z <= g.z1) return z >= g.z0 ? g.a : 0;
  return 0;
}

/** respawn checkpoints (z on a landing) */
export const CHECKPOINTS = [SEGMENTS[0], SEGMENTS[2], SEGMENTS[4], SEGMENTS[6]].map((g, i) => ({
  z: i === 2 ? g.z0 + 1.6 : (g.z0 + g.z1) / 2, y: g.y0,
}));

/** cover rocks: center x/z, half width/depth, height (obstacles in their way break on them) */
export interface Cover { x: number; z: number; hw: number; hd: number; h: number }
export const COVERS: Cover[] = [
  { x: -3.6, z: (SEGMENTS[2].z0 + SEGMENTS[2].z1) / 2, hw: 1.3, hd: 0.6, h: 1.7 },
  { x: 3.6, z: (SEGMENTS[2].z0 + SEGMENTS[2].z1) / 2, hw: 1.3, hd: 0.6, h: 1.7 },
  { x: 0, z: (SEGMENTS[6].z0 + SEGMENTS[6].z1) / 2, hw: 1.4, hd: 0.6, h: 1.7 },
  { x: -5.6, z: (SEGMENTS[6].z0 + SEGMENTS[6].z1) / 2 + 0.4, hw: 1.0, hd: 0.6, h: 1.7 },
  { x: 5.6, z: (SEGMENTS[6].z0 + SEGMENTS[6].z1) / 2 - 0.4, hw: 1.0, hd: 0.6, h: 1.7 },
];

export const K_BALL = 0, K_BARREL = 1, K_BOULDER = 2, K_LOG = 3, K_CAR = 4;
/** per kind: radius (rolling) or half height (car), lateral half extent, half length along z */
export const KINDS = [
  { r: 0.6, lat: 0.6, len: 0.6, roll: true, power: 8 },   // snowball
  { r: 0.5, lat: 0.65, len: 0.5, roll: true, power: 10 },  // barrel (axis along x)
  { r: 1.15, lat: 1.15, len: 1.15, roll: true, power: 12 }, // boulder
  { r: 0.42, lat: 3.0, len: 0.42, roll: true, power: 9 }, // log (axis along x)
  { r: 0.72, lat: 0.95, len: 1.9, roll: false, power: 13 }, // car (r = half height)
] as const;

/** spawn parameters of one obstacle (sent to clients as-is) */
export interface Obstacle {
  i: number;
  /** spawn time (play time); it drops in for UH.drop seconds, then rolls */
  t: number;
  k: number;
  x: number;
  /** speed m/s (along z, downhill) */
  v: number;
  /** variant (color) */
  c: number;
  /** bounce height (boulders), absent = rolls flat */
  b?: number;
  /** z where it breaks (cover) or vanishes (bottom) */
  e: number;
  /** start z (dropped from the sky somewhere on the road), absent = the summit gate (UH.spawnZ) */
  z?: number;
  /** drop height / drop seconds for sky drops (absent = the gate's UH.dropH / UH.drop) */
  dh?: number;
  dd?: number;
}

/** sky drops ("rain"): fall from high up onto any part of the road, a shadow warns where */
export const RAIN = { dropH: 16, drop: 0.95 } as const;

/** where an obstacle in lane x ends: first cover in its way, or the bottom */
export function obstacleEnd(k: number, x: number, z0: number = UH.spawnZ): number {
  const K = KINDS[k];
  let e: number = UH.endZ;
  for (const c of COVERS) {
    if (c.z + c.hd + K.len >= z0) continue; // dropped in below this cover
    if (Math.abs(x - c.x) < K.lat + c.hw - 0.15) e = Math.max(e, c.z + c.hd + K.len);
  }
  return e;
}

export interface ObstaclePose { x: number; y: number; z: number; pitch: number; along: number; live: boolean; done: boolean }

/** pose at play time t (no allocation) */
export function obstaclePose(o: Obstacle, t: number, out: ObstaclePose): ObstaclePose {
  const K = KINDS[o.k];
  const u = t - o.t;
  const z0 = o.z ?? UH.spawnZ, D = o.dd ?? UH.drop;
  out.x = o.x;
  if (u < D) {
    const z = z0;
    const k = Math.max(0, u) / D;
    out.z = z;
    out.y = surfaceY(z) + K.r + (o.dh ?? UH.dropH) * (1 - k * k);
    out.pitch = 0;
    out.along = 0;
    out.live = false;
    out.done = false;
    return out;
  }
  const d = (u - D) * o.v;
  let z = z0 - d;
  out.done = z < o.e;
  if (z < o.e) z = o.e;
  const a = slopeAt(z);
  out.z = z;
  out.y = surfaceY(z) + K.r / Math.cos(a) + (o.b ? o.b * Math.abs(Math.sin(d * 0.55)) : 0);
  out.pitch = a;
  out.along = d;
  out.live = !out.done;
  return out;
}

/** time when an obstacle reaches its end */
export function obstacleEndTime(o: Obstacle): number {
  return o.t + (o.dd ?? UH.drop) + ((o.z ?? UH.spawnZ) - o.e) / o.v;
}

/** slab from (zA, yA) to (zB, yB) (top surface, climbing +z), thickness t, half width hw */
function slab(x: number, zA: number, yA: number, zB: number, yB: number, hw: number, t: number, color: string, extra: Partial<ArenaObject> = {}): ArenaObject {
  const L = zB - zA, h = yB - yA, a = Math.atan2(h, L);
  const len = Math.hypot(L, h);
  const mz = (zA + zB) / 2, my = (yA + yB) / 2;
  // normal (up) of the surface in (z, y): (-sin a, cos a)
  return {
    kind: 'box', x, y: my - Math.cos(a) * t / 2, z: mz + Math.sin(a) * t / 2,
    hx: hw, hy: t / 2, hz: len / 2, pitch: -a, color, ...extra,
  };
}

export const uphill: MinigameDef = {
  info: {
    id: 'uphill',
    name: 'Gipfelsturm',
    icon: '⛰️',
    description: 'Renn den Berg hinauf zum Gipfel! Autos, Fässer, Felsen und Baumstämme kommen dir entgegen – ausweichen, drüberspringen, hinter Felsen verstecken. Wer zuerst oben ist, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x51a9e);
    const W = UH.halfW;
    const objects: ArenaObject[] = [];
    const road = '#c8b08a', asphalt = '#7f8496', rock = ['#9a8f86', '#a89c90', '#8c827a'], grass = '#8fd16f', snow = '#f4f7ff';
    const S = SEGMENTS;
    // --- walkable segments ---
    S.forEach((g, i) => {
      if (g.flat) {
        const plaza = i === 0, summit = i === S.length - 1;
        const col = plaza ? grass : summit ? snow : road;
        if (i === 4) {
          // landing 2: main road has a gap, the side paths bridge it with narrow planks
          objects.push({ kind: 'box', x: ox, y: g.y0 - 0.5, z: (g.z0 + UH.gapZ0) / 2, hx: W, hy: 0.5, hz: (UH.gapZ0 - g.z0) / 2, color: col, tag: 'floor' });
          objects.push({ kind: 'box', x: ox, y: g.y0 - 0.5, z: (UH.gapZ1 + g.z1) / 2, hx: W, hy: 0.5, hz: (g.z1 - UH.gapZ1) / 2, color: col, tag: 'floor' });
          for (const sx of [-1, 1]) objects.push({ kind: 'box', x: ox + sx * 9.3, y: g.y0 - 0.15, z: (UH.gapZ0 + UH.gapZ1) / 2, hx: 0.75, hy: 0.15, hz: (UH.gapZ1 - UH.gapZ0) / 2 + 0.05, color: '#a8754a' });
          // warning stripes at the gap edges (deco)
          objects.push({ kind: 'box', x: ox, y: g.y0 + 0.01, z: UH.gapZ0 - 0.25, hx: UH.mainW + 0.5, hy: 0.01, hz: 0.25, color: '#ffd23f', collide: false });
          objects.push({ kind: 'box', x: ox, y: g.y0 + 0.01, z: UH.gapZ1 + 0.25, hx: UH.mainW + 0.5, hy: 0.01, hz: 0.25, color: '#ffd23f', collide: false });
        } else {
          const ext = plaza ? 2 : summit ? 2 : 0;
          objects.push({ kind: 'box', x: ox, y: g.y0 - 0.5, z: (g.z0 + g.z1) / 2 + (plaza ? -ext / 2 : summit ? ext / 2 : 0), hx: plaza || summit ? W + 1.6 : W, hy: 0.5, hz: (g.z1 - g.z0) / 2 + ext / 2, color: col, tag: 'floor' });
        }
        // rock body below
        objects.push({ kind: 'box', x: ox, y: g.y0 - 7.5, z: (g.z0 + g.z1) / 2, hx: W - 0.3, hy: 6.5, hz: (g.z1 - g.z0) / 2, color: rock[i % 3], collide: false });
      } else {
        // slope: one wide slab (side paths included), main road surface + center line as deco
        objects.push(slab(ox, g.z0, g.y0, g.z1, g.y1, W, 0.6, road, { tag: 'floor' }));
        objects.push(slab(ox, g.z0, g.y0 + 0.02, g.z1, g.y1 + 0.02, UH.mainW, 0.05, asphalt, { collide: false }));
        objects.push(slab(ox, g.z0, g.y0 + 0.04, g.z1, g.y1 + 0.04, 0.12, 0.05, '#ffe9a0', { collide: false }));
        // rock body
        objects.push(slab(ox, g.z0, g.y0 - 0.6, g.z1, g.y1 - 0.6, W - 0.3, 12, rock[i % 3], { collide: false }));
        // rails between main road and side paths, split in two with an opening in the middle
        const zm = (g.z0 + g.z1) / 2;
        for (const sx of [-1, 1]) {
          const ys = (z: number) => g.y0 + (g.y1 - g.y0) * (z - g.z0) / (g.z1 - g.z0);
          const za = g.z0 + 0.8, zb = zm - 1.8, zc = zm + 1.8, zd = g.z1 - 0.8;
          objects.push(slab(ox + sx * UH.railX, za, ys(za) + 0.9, zb, ys(zb) + 0.9, 0.22, 1.4, '#e8e2d8', { tag: 'rail' }));
          objects.push(slab(ox + sx * UH.railX, zc, ys(zc) + 0.9, zd, ys(zd) + 0.9, 0.22, 1.4, '#e8e2d8', { tag: 'rail' }));
          // red/white posts at the rail ends (deco)
          for (const z of [za, zb, zc, zd]) objects.push({ kind: 'cyl', x: ox + sx * UH.railX, y: ys(z) + 0.6, z, hx: 0.28, hy: 0.6, hz: 0, tess: 6, color: '#ff5a5f', collide: false });
        }
      }
    });
    // --- covers ---
    for (const c of COVERS) {
      const y = surfaceY(c.z);
      objects.push({ kind: 'box', x: ox + c.x, y: y + c.h / 2, z: c.z, hx: c.hw, hy: c.h / 2, hz: c.hd, color: '#c3b6dc', tag: 'cover' });
      objects.push({ kind: 'box', x: ox + c.x, y: y + c.h + 0.12, z: c.z, hx: c.hw - 0.1, hy: 0.12, hz: c.hd - 0.05, color: snow, collide: false });
    }
    // --- start plaza: walls behind and on the sides, a start arch ---
    const P = S[0];
    objects.push({ kind: 'box', x: ox, y: P.y0 + 1.5, z: P.z0 - 2.3, hx: W + 1.6, hy: 1.5, hz: 0.3, color: rock[1] });
    for (const sx of [-1, 1]) objects.push({ kind: 'box', x: ox + sx * (W + 1.3), y: P.y0 + 1.0, z: (P.z0 + P.z1) / 2 - 1, hx: 0.3, hy: 1.0, hz: (P.z1 - P.z0) / 2 + 1, color: rock[2] });
    for (const sx of [-1, 1]) objects.push({ kind: 'cyl', x: ox + sx * 7.6, y: P.y0 + 2.4, z: P.z1 - 1, hx: 0.35, hy: 2.4, hz: 0, tess: 6, color: '#ffd36e', collide: false });
    objects.push({ kind: 'box', x: ox, y: P.y0 + 5.0, z: P.z1 - 1, hx: 8.1, hy: 0.4, hz: 0.3, color: '#ff9f80', collide: false });
    // pines on the plaza corners
    const pine = (x: number, z: number, y: number, s: number) => {
      objects.push({ kind: 'cyl', x, y: y + 0.6 * s, z, hx: 0.2 * s, hy: 0.6 * s, hz: 0, tess: 6, color: '#8a5a3a', collide: false });
      objects.push({ kind: 'cyl', x, y: y + 1.6 * s, z, hx: 1.1 * s, hy: 0.55 * s, hz: 0, tess: 6, color: '#3f9a5a', collide: false });
      objects.push({ kind: 'cyl', x, y: y + 2.5 * s, z, hx: 0.7 * s, hy: 0.5 * s, hz: 0, tess: 6, color: '#4fb36a', collide: false });
    };
    pine(ox - 10.5, P.z0 - 0.5, P.y0, 1.2);
    pine(ox + 10.6, P.z0 + 1.5, P.y0, 1.0);
    // --- summit: back wall, side walls, flag, the obstacle gate ---
    const T = S[S.length - 1];
    objects.push({ kind: 'box', x: ox, y: T.y0 + 1.5, z: T.z1 + 2.3, hx: W + 1.6, hy: 1.5, hz: 0.3, color: rock[0] });
    for (const sx of [-1, 1]) objects.push({ kind: 'box', x: ox + sx * (W + 1.3), y: T.y0 + 1.0, z: (T.z0 + T.z1) / 2 + 1, hx: 0.3, hy: 1.0, hz: (T.z1 - T.z0) / 2 + 1, color: rock[2] });
    objects.push({ kind: 'cyl', x: ox, y: T.y0 + 3, z: T.z1 - 3, hx: 0.12, hy: 3, hz: 0, tess: 6, color: '#e8e2d8', collide: false });
    objects.push({ kind: 'box', x: ox + 0.9, y: T.y0 + 5.2, z: T.z1 - 3, hx: 0.9, hy: 0.55, hz: 0.04, color: '#ff5a5f', collide: false, tag: 'flag' });
    objects.push({ kind: 'cyl', x: ox, y: T.y0 + 0.25, z: T.z1 - 3, hx: 2.2, hy: 0.25, hz: 0, tess: 6, color: '#ffd36e' });
    // finish line
    objects.push({ kind: 'box', x: ox, y: T.y0 + 0.01, z: UH.finishZ - 0.2, hx: W, hy: 0.01, hz: 0.3, color: '#2b2b38', collide: false });
    for (let i = 0; i < 10; i++) objects.push({ kind: 'box', x: ox - W + 1.04 + i * 2.08, y: T.y0 + 0.02, z: UH.finishZ - 0.2, hx: 0.52, hy: 0.01, hz: 0.3, color: '#ffffff', collide: false });
    // obstacle gate: pillars outside the main road, a lintel with a hopper on top
    const gz = UH.spawnZ + 0.6, gy = surfaceY(gz);
    for (const sx of [-1, 1]) objects.push({ kind: 'box', x: ox + sx * (UH.railX + 0.2), y: gy + 4, z: gz, hx: 0.5, hy: 4, hz: 0.8, color: '#6d6474' });
    objects.push({ kind: 'box', x: ox, y: gy + 8.4, z: gz, hx: UH.railX + 1.2, hy: 0.6, hz: 1.1, color: '#ff9f80', collide: false });
    objects.push({ kind: 'box', x: ox, y: gy + 9.6, z: gz + 0.6, hx: UH.mainW, hy: 0.7, hz: 1.4, color: '#7fd1ff', collide: false });
    objects.push({ kind: 'box', x: ox, y: gy + 7.6, z: gz - 0.3, hx: UH.mainW, hy: 0.18, hz: 0.5, color: '#ffd23f', collide: false });
    // --- scenery: distant ridges (deco only), seeded so arenas vary a bit ---
    for (const sx of [-1, 1]) {
      for (let k = 0; k < 4; k++) {
        const z = UH_Z0 + 18 + k * 40 + rnd() * 10, h = 25 + k * 12 + rnd() * 10;
        const x = ox + sx * (64 + rnd() * 16);
        objects.push({ kind: 'cyl', x, y: oy - 30 + h / 2, z, hx: 14 + rnd() * 6, hy: h / 2 + 15, hz: 0, tess: 5, color: ['#b8aec8', '#c4b8a8', '#a9b8c8'][k % 3], collide: false, yaw: rnd() * 6 });
        objects.push({ kind: 'cyl', x, y: oy - 15 + h + 0.6, z, hx: 7 + rnd() * 2, hy: 1.6, hz: 0, tess: 5, color: snow, collide: false, yaw: rnd() * 6 });
      }
    }
    // little snow piles / rocks along the side paths (deco)
    for (let i = 0; i < 10; i++) {
      const z = S[1].z0 + 4 + rnd() * (S[7].z1 - S[1].z0 - 8);
      const sx = rnd() < 0.5 ? -1 : 1;
      objects.push({ kind: 'cyl', x: ox + sx * (W - 0.2), y: surfaceY(z) + 0.15, z, hx: 0.4 + rnd() * 0.3, hy: 0.25, hz: 0, tess: 5, color: rnd() < 0.5 ? snow : rock[1], collide: false });
    }
    // spectator balcony beside the summit
    objects.push({ kind: 'box', x: ox - W - 9, y: T.y0 + 4, z: T.z0 + 4, hx: 3, hy: 0.3, hz: 4, color: '#c9c2b4', tag: 'spectator' });

    const spawns = [];
    for (let i = 0; i < 8; i++) spawns.push({ x: ox - 5.6 + i * 1.6, y: P.y0 + 1.0, z: P.z0 + 4 + (i % 2) * 1.2 });
    return { objects, spawns, spectator: { x: ox - W - 9, y: T.y0 + 5.5, z: T.z0 + 4 }, killY: oy - 14, spawnYaw: 0 };
  },
};
