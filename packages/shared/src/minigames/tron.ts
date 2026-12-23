import { ARENA_ORIGIN, type ArenaDef, type MinigameDef } from './types.ts';

/*
 * Lichtrenner: light cycles (VEH_CYCLE) on a dark square. Every cycle draws a wall behind it.
 * Trails are NOT arena objects: they are polylines (`TronTrails`) with analytic collision
 * (swept cycle segment vs. trail segments, bucketed in a uniform grid), shared by server and tests.
 */

export const TRON = {
  /** border half size at the start / at the end of the shrink */
  half0: 16, halfMin: 7,
  shrinkStart: 22, shrinkEnd: 55,
  floorHalf: 19,
  floorY: ARENA_ORIGIN.y + 0.3,
  trailH: 0.85,
  /** half thickness of the drawn wall */
  trailW: 0.11,
  /** cycle center vs trail centerline */
  hitR: 0.36,
  /** cycle vs cycle (head-on) */
  headR: 0.75,
  /** own trail: this much arc length behind you never counts */
  selfSkip: 1.4,
  /** trail points: commit when the heading turned this much (rad) ... */
  turnCommit: 0.07,
  minSeg: 0.3,
  /** ... or the straight piece got this long */
  maxSeg: 6,
  boost: 0.9,
  boostCd: 5,
  spawnR: 8.5,
} as const;

/** border half size at play time t */
export function tronHalf(t: number) {
  const k = Math.max(0, Math.min(1, (t - TRON.shrinkStart) / (TRON.shrinkEnd - TRON.shrinkStart)));
  return TRON.half0 + (TRON.halfMin - TRON.half0) * k;
}

/** distance between segments p0-p1 and q0-q1 (2D) */
export function segSegDist(p0x: number, p0z: number, p1x: number, p1z: number, q0x: number, q0z: number, q1x: number, q1z: number) {
  // intersection test first
  const rx = p1x - p0x, rz = p1z - p0z, sx = q1x - q0x, sz = q1z - q0z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) > 1e-12) {
    const qpx = q0x - p0x, qpz = q0z - p0z;
    const t = (qpx * sz - qpz * sx) / den, u = (qpx * rz - qpz * rx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(
    ptSegDist(p0x, p0z, q0x, q0z, q1x, q1z), ptSegDist(p1x, p1z, q0x, q0z, q1x, q1z),
    ptSegDist(q0x, q0z, p0x, p0z, p1x, p1z), ptSegDist(q1x, q1z, p0x, p0z, p1x, p1z),
  );
}
export function ptSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px, ez = az + dz * t - pz;
  return Math.sqrt(ex * ex + ez * ez);
}

const CELL = 2;
const GRID_HALF = 26; // covers the floor (+ margin)
const GN = Math.ceil((GRID_HALF * 2) / CELL);

/** Every player's trail as a polyline + a grid of segment references for fast hit tests. */
export class TronTrails {
  xs = new Map<number, number[]>();
  zs = new Map<number, number[]>();
  /** cumulative arc length at each point */
  ls = new Map<number, number[]>();
  /** grid cell -> flat list of (owner, segment index) pairs */
  private cells: number[][] = Array.from({ length: GN * GN }, () => []);
  private cx: number;
  private cz: number;

  constructor(cx: number = ARENA_ORIGIN.x, cz: number = ARENA_ORIGIN.z) { this.cx = cx; this.cz = cz; }

  count(id: number) { return this.xs.get(id)?.length ?? 0; }
  lastX(id: number) { const a = this.xs.get(id)!; return a[a.length - 1]; }
  lastZ(id: number) { const a = this.zs.get(id)!; return a[a.length - 1]; }
  /** arc length of the trail if it went on to (x, z) */
  headArc(id: number, x: number, z: number) {
    const l = this.ls.get(id);
    if (!l || !l.length) return 0;
    return l[l.length - 1] + Math.hypot(x - this.lastX(id), z - this.lastZ(id));
  }

  add(id: number, x: number, z: number) {
    let xs = this.xs.get(id), zs = this.zs.get(id), ls = this.ls.get(id);
    if (!xs || !zs || !ls) { xs = []; zs = []; ls = []; this.xs.set(id, xs); this.zs.set(id, zs); this.ls.set(id, ls); }
    const n = xs.length;
    ls.push(n ? ls[n - 1] + Math.hypot(x - xs[n - 1], z - zs[n - 1]) : 0);
    xs.push(x); zs.push(z);
    if (n === 0) return;
    // insert segment n-1 (point n-1 -> n) into every cell its AABB (grown by the hit radius) touches
    const R = TRON.hitR + 0.05;
    const x0 = this.gx(Math.min(xs[n - 1], x) - R), x1 = this.gx(Math.max(xs[n - 1], x) + R);
    const z0 = this.gz(Math.min(zs[n - 1], z) - R), z1 = this.gz(Math.max(zs[n - 1], z) + R);
    for (let gz = z0; gz <= z1; gz++) for (let gx = x0; gx <= x1; gx++) this.cells[gz * GN + gx].push(id, n - 1);
  }

  private gx(x: number) { return Math.max(0, Math.min(GN - 1, Math.floor((x - this.cx + GRID_HALF) / CELL))); }
  private gz(z: number) { return Math.max(0, Math.min(GN - 1, Math.floor((z - this.cz + GRID_HALF) / CELL))); }

  /**
   * Did player `id`, moving from (x0,z0) to (x1,z1) this tick, touch a trail? Committed segments via
   * the grid, plus every other player's live piece (last point -> current position, `heads`).
   * Returns the trail owner's id or -1.
   */
  hit(id: number, x0: number, z0: number, x1: number, z1: number, heads: ReadonlyMap<number, { x: number; z: number }>): number {
    const R = TRON.hitR;
    const arc = this.headArc(id, x1, z1);
    const ga = this.gx(Math.min(x0, x1)), gb = this.gx(Math.max(x0, x1));
    const za = this.gz(Math.min(z0, z1)), zb = this.gz(Math.max(z0, z1));
    for (let gz = za; gz <= zb; gz++) for (let gx = ga; gx <= gb; gx++) {
      const list = this.cells[gz * GN + gx];
      for (let k = 0; k < list.length; k += 2) {
        const o = list[k], s = list[k + 1];
        const xs = this.xs.get(o)!, zs = this.zs.get(o)!;
        if (o === id && arc - this.ls.get(o)![s + 1] < TRON.selfSkip) continue;
        if (segSegDist(x0, z0, x1, z1, xs[s], zs[s], xs[s + 1], zs[s + 1]) < R) return o;
      }
    }
    for (const [o, h] of heads) {
      if (o === id || !this.count(o)) continue;
      if (segSegDist(x0, z0, x1, z1, this.lastX(o), this.lastZ(o), h.x, h.z) < R) return o;
    }
    return -1;
  }
}

/** spawn order around the ring: opposite slots first, so 2 players start far apart */
const ORDER = [0, 4, 2, 6, 1, 5, 3, 7];

/** heading of slot i on the spawn ring: tangential (all ride clockwise seen from above) */
export function tronSpawnHeading(x: number, z: number) {
  const a = Math.atan2(x - ARENA_ORIGIN.x, z - ARENA_ORIGIN.z); // direction from the center
  return a + Math.PI / 2;
}

export const tron: MinigameDef = {
  info: {
    id: 'tron',
    name: 'Lichtrenner',
    icon: '🏍️',
    description: 'Dein Lichtrad fährt von selbst und zieht eine Wand hinter sich her. Nichts berühren – wer zuletzt fährt, gewinnt!',
    controls: 'A/D lenken · Leertaste Turbo',
    duration: 70,
  },

  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const F = TRON.floorHalf;
    const spawns = ORDER.map((slot) => {
      const a = (slot / 8) * Math.PI * 2;
      return { x: ox + Math.sin(a) * TRON.spawnR, y: TRON.floorY + 0.95, z: oz + Math.cos(a) * TRON.spawnR };
    });
    return {
      objects: [
        { kind: 'box', x: ox, y: oy, z: oz, hx: F, hy: 0.3, hz: F, color: '#1c2238', tag: 'floor' },
        // a skirt so the floor edge looks solid from the tilted camera
        { kind: 'box', x: ox, y: oy - 0.9, z: oz, hx: F - 0.6, hy: 0.6, hz: F - 0.6, color: '#121626', collide: false },
        { kind: 'box', x: ox, y: oy - 4, z: oz - F - 8, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' },
      ],
      spawns,
      spectator: { x: ox, y: oy - 2.5, z: oz - F - 8 },
      killY: oy - 10,
    };
  },
};
