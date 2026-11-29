import type { ArenaObject } from './types.ts';

/*
 * Race tracks for the vehicle minigames (Turbo-Zeitfahren, Kart-Chaos).
 *
 * A track is a sampled centerline (turtle graphics: straights, arcs, gaps) with a constant half
 * width. From it we derive
 *  - invisible collision boxes (one per chord, collinear chords merged) + edge walls,
 *  - the client's merged ribbon mesh (same points, so visuals match the collision),
 *  - progress tracking (`locate`): distance along the track, lateral offset, on/off track.
 * Everything is deterministic (no randomness at all).
 */

export interface TPt {
  x: number; y: number; z: number;
  /** heading of the track at this point (forward = (sin h, cos h)) */
  h: number;
  /** distance along the centerline */
  d: number;
  /** the segment from this point to the next one has road (false = jump gap) */
  road: boolean;
  /** walls on the left / right edge of the segment to the next point */
  wl: boolean; wr: boolean;
}
export interface TPad { d: number; len: number; lat: number; hw: number }
export interface TJump { d: number; vy: number }
export interface TItemRow { d: number; lats: number[] }
export interface Track {
  pts: TPt[];
  /** half width of the road */
  w: number;
  loop: boolean;
  /** centerline length (loop: one lap) */
  length: number;
  boosts: TPad[];
  jumps: TJump[];
  /** checkpoint distances (ascending; loop: the lap line at 0 is implicit) */
  cps: number[];
  /** finish line distance (open track); loop: = length */
  finish: number;
  items: TItemRow[];
}

/** road surface thickness and wall size (shared by collision and visuals) */
export const ROAD_HY = 0.4;
export const WALL_H = 0.9;
export const WALL_T = 0.5;

export class TrackBuilder {
  x: number; y: number; z: number; h: number;
  readonly w: number;
  private d = 0;
  private wl = false; private wr = false;
  private road = true;
  readonly pts: TPt[] = [];
  readonly boosts: TPad[] = [];
  readonly jumps: TJump[] = [];
  readonly cps: number[] = [];
  readonly items: TItemRow[] = [];
  private finishD = -1;

  constructor(x: number, y: number, z: number, h: number, w: number) {
    this.x = x; this.y = y; this.z = z; this.h = h; this.w = w;
    this.push();
  }

  private push() {
    this.pts.push({ x: this.x, y: this.y, z: this.z, h: this.h, d: this.d, road: true, wl: false, wr: false });
  }
  private step(nx: number, ny: number, nz: number, nh: number) {
    const last = this.pts[this.pts.length - 1];
    last.road = this.road; last.wl = this.wl; last.wr = this.wr;
    this.d += Math.hypot(nx - this.x, nz - this.z);
    this.x = nx; this.y = ny; this.z = nz; this.h = nh;
    this.push();
  }

  /** walls on the left/right edge from here on */
  walls(l: boolean, r = l) { this.wl = l; this.wr = r; return this; }

  /** straight piece, `dy` height change (smooth S-profile unless `linear`) */
  straight(len: number, dy = 0, linear = false, stepLen = 5) {
    const n = Math.max(1, Math.ceil(len / stepLen));
    const x0 = this.x, y0 = this.y, z0 = this.z, s = Math.sin(this.h), c = Math.cos(this.h);
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      const e = linear ? f : f * f * (3 - 2 * f);
      this.step(x0 + s * len * f, y0 + dy * e, z0 + c * len * f, this.h);
    }
    return this;
  }

  /** arc: `deg` > 0 turns right, radius `r`, linear height change `dy` */
  arc(deg: number, r: number, dy = 0, stepDeg = 7) {
    const a = (deg * Math.PI) / 180;
    const n = Math.max(2, Math.ceil(Math.abs(deg) / stepDeg));
    const sgn = Math.sign(a);
    // center on the inner side: right = (cos h, -sin h)
    const cx = this.x + Math.cos(this.h) * r * sgn, cz = this.z - Math.sin(this.h) * r * sgn;
    const h0 = this.h, y0 = this.y;
    for (let k = 1; k <= n; k++) {
      const hh = h0 + (a * k) / n;
      this.step(cx - Math.cos(hh) * r * sgn, y0 + (dy * k) / n, cz + Math.sin(hh) * r * sgn, hh);
    }
    return this;
  }

  /** no road for `len` m (jump gap), landing `dy` lower/higher */
  gap(len: number, dy = 0) {
    this.road = false;
    this.step(this.x + Math.sin(this.h) * len, this.y + dy, this.z + Math.cos(this.h) * len, this.h);
    this.road = true;
    return this;
  }

  /** boost pad starting here: `len` m long, lateral offset `lat`, half width `hw` */
  boost(len = 7, lat = 0, hw = 2.2) { this.boosts.push({ d: this.d, len, lat, hw }); return this; }
  /** launch: karts crossing here get `vy` upwards */
  jump(vy: number) { this.jumps.push({ d: this.d, vy }); return this; }
  cp() { this.cps.push(this.d); return this; }
  finish() { this.finishD = this.d; return this; }
  itemRow(lats: number[]) { this.items.push({ d: this.d, lats }); return this; }

  /**
   * Finish the track. `loop`: the end must come back to the start (total turn 360°); the small
   * remaining position error is spread over the whole lap.
   */
  build(loop: boolean): Track {
    const pts = this.pts;
    if (loop) {
      const a = pts[0], b = pts[pts.length - 1];
      const L = b.d;
      const ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
      for (const p of pts) { const f = p.d / L; p.x -= ex * f; p.y -= ey * f; p.z -= ez * f; }
      pts.pop(); // last == first now
      pts[pts.length - 1].road = true;
    }
    // recompute distances and headings from the (possibly warped) points
    const n = pts.length;
    let d = 0;
    for (let i = 0; i < n; i++) {
      pts[i].d = d;
      const j = i + 1 < n ? i + 1 : loop ? 0 : -1;
      if (j >= 0) d += Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z);
    }
    for (let i = 0; i < n; i++) {
      const p = loop ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
      const q = loop ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
      pts[i].h = Math.atan2(q.x - p.x, q.z - p.z);
    }
    const length = d;
    // markers were placed on the unwarped track: scale to the final length
    const k = loop ? length / (this.d || 1) : 1;
    const sc = (v: number) => v * k;
    for (const b of this.boosts) b.d = sc(b.d);
    for (const j of this.jumps) j.d = sc(j.d);
    for (const it of this.items) it.d = sc(it.d);
    for (let i = 0; i < this.cps.length; i++) this.cps[i] = sc(this.cps[i]);
    return {
      pts, w: this.w, loop, length,
      boosts: this.boosts, jumps: this.jumps, cps: this.cps,
      finish: loop ? length : this.finishD >= 0 ? this.finishD : length, items: this.items,
    };
  }
}

const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** index of the point after i (or -1 at the end of an open track) */
export function nextIdx(t: Track, i: number) {
  return i + 1 < t.pts.length ? i + 1 : t.loop ? 0 : -1;
}
export function segLen(t: Track, i: number) {
  const j = nextIdx(t, i);
  if (j < 0) return 0;
  return Math.hypot(t.pts[j].x - t.pts[i].x, t.pts[j].z - t.pts[i].z);
}

/** distance along the track between two centerline distances (loops wrap) */
function trackGap(t: Track, a: number, b: number) {
  const g = Math.abs(a - b);
  return t.loop ? Math.min(g, t.length - g) : g;
}

/**
 * Other road parts near the vertical column at (x, z) with radius `r` (visual clearance checks for
 * decoration: rocks under the road, gates over it). Ignores the stretch within `skip` of `selfD`.
 * Returns the highest road surface below `y` and the lowest road underside above `y`
 * (-Infinity / Infinity when there is none).
 */
export function roadsAround(t: Track, x: number, z: number, r: number, y: number, selfD: number, skip: number) {
  let below = -Infinity, above = Infinity;
  const reach = r + t.w + WALL_T + 1;
  for (let i = 0; i < t.pts.length; i++) {
    const p = t.pts[i];
    if (!p.road && (i === 0 || !t.pts[i - 1].road)) continue;
    if (trackGap(t, p.d, selfD) < skip) continue;
    // distance to the chord i..next (samples can be a few meters apart)
    const j = nextIdx(t, i), q = j >= 0 ? t.pts[j] : p;
    const ex = q.x - p.x, ez = q.z - p.z, L2 = ex * ex + ez * ez;
    const f = L2 > 0 ? Math.max(0, Math.min(1, ((x - p.x) * ex + (z - p.z) * ez) / L2)) : 0;
    if (Math.hypot(p.x + ex * f - x, p.z + ez * f - z) > reach) continue;
    const ry = p.y + (q.y - p.y) * f;
    if (ry <= y) below = Math.max(below, ry + WALL_H);
    else above = Math.min(above, ry - ROAD_HY * 2);
  }
  return { below, above };
}

/** Point on the centerline at distance `d` (+ lateral offset), road surface height. */
export function trackAt(t: Track, d: number, lat = 0): { x: number; y: number; z: number; h: number; i: number } {
  const n = t.pts.length;
  if (t.loop) d = ((d % t.length) + t.length) % t.length;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t.pts[mid].d <= d) lo = mid; else hi = mid - 1; }
  const a = t.pts[lo], j = nextIdx(t, lo), b = j >= 0 ? t.pts[j] : a;
  const L = j >= 0 ? segLen(t, lo) : 1;
  const f = j >= 0 && L > 0 ? Math.max(0, Math.min(1, (d - a.d) / L)) : 0;
  const h = Math.atan2(b.x - a.x, b.z - a.z) || a.h;
  const x = a.x + (b.x - a.x) * f, z = a.z + (b.z - a.z) * f;
  return { x: x + Math.cos(h) * lat, y: a.y + (b.y - a.y) * f, z: z - Math.sin(h) * lat, h: j >= 0 ? h : a.h, i: lo };
}

export interface Loc {
  /** segment index */
  i: number;
  /** distance along the centerline (0..length) */
  d: number;
  /** signed lateral offset, + = right */
  lat: number;
  /** height above the road surface (capsule center) */
  up: number;
  /** horizontal distance to the centerline segment */
  dist: number;
}

/**
 * Where on the track is (x, y, z)? Local search around the segment `hint` (forward biased), so
 * crossings over/under other parts of the track don't confuse it.
 */
export function locate(t: Track, x: number, y: number, z: number, hint: number, out: Loc, back = 6, ahead = 24): Loc {
  const n = t.pts.length;
  let best = Infinity;
  for (let k = -back; k <= ahead; k++) {
    let i = hint + k;
    if (t.loop) i = ((i % n) + n) % n;
    else if (i < 0 || i >= n - 1) continue;
    const a = t.pts[i], b = t.pts[nextIdx(t, i)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const L2 = dx * dx + dz * dz || 1;
    let f = ((x - a.x) * dx + (z - a.z) * dz) / L2;
    f = f < 0 ? 0 : f > 1 ? 1 : f;
    const px = a.x + dx * f, pz = a.z + dz * f;
    const hd = Math.hypot(x - px, z - pz);
    const ry = a.y + (b.y - a.y) * f;
    const up = y - ry;
    // below the road counts a lot (fell through), above a bit (in the air over a jump)
    const v = up < 0 ? -up * 3 : up > 3 ? (up - 3) * 1.5 : 0;
    const score = hd + v;
    if (score < best) {
      best = score;
      const L = Math.sqrt(L2);
      out.i = i; out.d = a.d + f * L; out.up = up; out.dist = hd;
      out.lat = ((x - px) * dz - (z - pz) * dx) / L; // right = (dz, -dx)/L
    }
  }
  return out;
}

/** a new, empty Loc */
export const newLoc = (): Loc => ({ i: 0, d: 0, lat: 0, up: 0, dist: 0 });

/**
 * Invisible collision for a track: one box per road chord (collinear chords merged) plus edge
 * walls. The top surface of each box goes exactly through the centerline points.
 */
export function trackColliders(t: Track): ArenaObject[] {
  const out: ArenaObject[] = [];
  const { pts, w } = t;
  const n = pts.length;
  const segs = t.loop ? n : n - 1;
  const chordH = (i: number) => { const a = pts[i], b = pts[nextIdx(t, i)]; return Math.atan2(b.x - a.x, b.z - a.z); };
  const chordP = (i: number) => { const a = pts[i], b = pts[nextIdx(t, i)]; return -Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z)); };
  const same = (i: number, j: number) => {
    const a = pts[i], b = pts[j];
    return a.road === b.road && a.wl === b.wl && a.wr === b.wr
      && Math.abs(wrapA(chordH(i) - chordH(j))) < 1e-4 && Math.abs(chordP(i) - chordP(j)) < 1e-4;
  };
  const prevSeg = (i: number) => (i > 0 ? i - 1 : t.loop ? segs - 1 : -1);
  const nextSeg = (i: number) => (i + 1 < segs ? i + 1 : t.loop ? 0 : -1);
  // extension at a joint so the outer edge has no gap: w * tan(dh / 2)
  const ext = (i: number, j: number, ww: number) => {
    if (j < 0 || !pts[j].road) return 0.05;
    const dh = Math.abs(wrapA(chordH(i) - chordH(j)));
    return ww * Math.tan(Math.min(dh, 1.2) / 2) + 0.12;
  };
  const box = (s: number, e: number, lat: number, hw: number, hy: number, topOff: number, ww: number, color: string, tag: string) => {
    const a = pts[s], b = pts[nextIdx(t, e)];
    const yaw = chordH(s), pitch = chordP(s);
    const hl = Math.hypot(b.x - a.x, b.z - a.z), L3 = Math.hypot(hl, b.y - a.y);
    const e0 = ext(s, prevSeg(s), ww), e1 = ext(e, nextSeg(e), ww);
    const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
    const fx = cp * sy, fy = -sp, fz = cp * cy; // forward
    const ux = sp * sy, uy = cp, uz = sp * cy; // up
    const rx = cy, rz = -sy; // right (horizontal)
    const shift = (e1 - e0) / 2;
    const k = topOff - hy;
    out.push({
      kind: 'box',
      x: (a.x + b.x) / 2 + fx * shift + ux * k + rx * lat,
      y: (a.y + b.y) / 2 + fy * shift + uy * k,
      z: (a.z + b.z) / 2 + fz * shift + uz * k + rz * lat,
      hx: hw, hy, hz: (L3 + e0 + e1) / 2, yaw, pitch, color, visible: false, tag,
    });
  };
  let s = 0;
  while (s < segs) {
    let e = s;
    while (e + 1 < segs && same(s, e + 1)) e++;
    if (pts[s].road) {
      box(s, e, 0, w, ROAD_HY, 0, w, '#5b6178', 'road');
      if (pts[s].wl) box(s, e, -(w + WALL_T / 2), WALL_T / 2, (WALL_H + ROAD_HY) / 2, WALL_H, w + WALL_T, '#ffffff', 'wall');
      if (pts[s].wr) box(s, e, w + WALL_T / 2, WALL_T / 2, (WALL_H + ROAD_HY) / 2, WALL_H, w + WALL_T, '#ffffff', 'wall');
    }
    s = e + 1;
  }
  return out;
}
