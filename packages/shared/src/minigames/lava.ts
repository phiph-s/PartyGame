import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Lava steigt: a climbing tower. A wide base platform around a rock column, and an irregular
 * climb of floating hex ledges up to a golden summit at 30 m. The climb is generated from the seed
 * (same on server and clients) and mirrored by 180° (two identical halves = fair):
 *  - a main route that zig-zags around the column with varied gaps, heights and ledge sizes,
 *    crumbling sections (small ledges that drop fast), solid stairs and big safe islands,
 *  - side branches: some rejoin the main route, others are dead ends,
 *  - risky shortcuts: tiny crumbling ledges with long (but possible) jumps that skip a few steps.
 * The first player to reach the summit (and stand there a moment) wins; the rest race for the
 * next places. The lava keeps rising and finally swallows the summit, so the game always ends.
 *
 * All heights below are relative to ARENA_ORIGIN.y (base platform top = 0).
 * Jump budget (checked in a simulation): rise ≤ 1.0 m, flat-to-flat gap ≤ 2.2 m on normal routes,
 * up to 2.85 m on risky shortcuts (2.85 m at rise 0.7 m, 2.5 m at rise 1.0 m).
 */

export const LAVA = {
  /** lava surface at t = 0 (relative) */
  start: -4,
  /** m/s at the start */
  v0: 0.3,
  /** acceleration (m/s²): height = start + v0·t + acc·t² */
  acc: 0.0055,
  /** summit top height */
  summit: 30,
  /** summit (goal) radius */
  summitR: 3.0,
  /** the lava stops here: above the summit, so nobody can wait at the top forever */
  cap: 34,
  /** seconds on the summit until you count as "arrived" */
  hold: 0.7,
  /** seconds a cracking ledge holds after the first touch */
  crackDelay: 1.6,
  /** crumbling ledges (red, small) drop much faster */
  crumbleDelay: 0.85,
  /** seconds until a dropped ledge comes back */
  respawn: 4.0,
  crumbleRespawn: 4.5,
  columnR: 3,
  columnTop: 22,
  baseR: 10,
  /** podium for players who made it to the top (relative) */
  podium: { x: 13, y: 38, z: -21 },
} as const;

/** lava surface height relative to ARENA_ORIGIN.y at play time t */
export function lavaHeight(t: number): number {
  const tt = Math.max(0, t);
  return Math.min(LAVA.cap, LAVA.start + LAVA.v0 * tt + LAVA.acc * tt * tt);
}

/** rising speed (m/s) at play time t */
export function lavaSpeed(t: number): number {
  const tt = Math.max(0, t);
  return lavaHeight(tt) >= LAVA.cap ? 0 : LAVA.v0 + 2 * LAVA.acc * tt;
}

export type NodeKind = 'pillar' | 'crack' | 'crumble' | 'solid' | 'safe';

/** one ledge of the climb (coordinates relative to ARENA_ORIGIN) */
export interface LavaNode {
  x: number; z: number; top: number;
  /** hexagon circumradius */
  r: number;
  kind: NodeKind;
  yaw: number;
  /** 'main' route, side 'branch' or risky 'short'cut */
  role: 'main' | 'branch' | 'short';
  /** 0 or 1: which mirrored half */
  half: number;
  /** position on the main route (main nodes only), else -1 */
  step: number;
}

export interface LavaLayout {
  nodes: LavaNode[];
  /** intended jumps (indices into nodes; -1 = base platform, -2 = summit) */
  edges: [number, number][];
}

const IN = Math.cos(Math.PI / 6); // inradius / circumradius of a hexagon
/** height bands of normal ledges (no red/gold: red = crumbling, gold = summit) */
const BAND = ['#9be27a', '#7fd1ff', '#c7a4ff', '#8fe3c8', '#b6c8ff'];

/** worst-case edge gap between two hexes (flat sides facing) */
const gapOf = (a: { x: number; z: number; r: number }, b: { x: number; z: number; r: number }) =>
  Math.hypot(a.x - b.x, a.z - b.z) - (a.r + b.r) * IN;

/** longest flat-to-flat gap allowed for a risky jump with this rise */
const maxGap = (rise: number) => 2.85 - Math.max(0, rise - 0.7) * 1.2;

/** Deterministic climb layout for a seed (both halves). */
export function lavaLayout(seed: number): LavaLayout {
  const rnd = seeded(seed ^ 0x5a17);
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = tryLayout(rnd);
    if (res) return res;
  }
  throw new Error('lava layout failed');
}

function tryLayout(rnd: () => number): LavaLayout | null {
  const nodes: LavaNode[] = [];
  const edges: [number, number][] = [];
  const S = LAVA.summit, SR = LAVA.summitR;
  const summitNode = { x: 0, z: 0, top: S, r: SR };
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const rr = (a: number, b: number) => a + rnd() * (b - a);

  /** can a ledge go here (checked against everything incl. the mirrored half)? */
  const fits = (c: { x: number; z: number; top: number; r: number }, pillar: boolean) => {
    const R = Math.hypot(c.x, c.z);
    if (R + c.r > 12) return false;
    // own mirror image
    if (2 * R < 2 * c.r + 0.6) return false;
    // rock column (incl. head room above its top)
    if (c.top < LAVA.columnTop + 3.8 && R < LAVA.columnR + c.r * IN + 0.7) return false;
    // above the base platform: low ledges must be pillars, others need head room
    const overBase = R - c.r < LAVA.baseR;
    if (overBase && !pillar && c.top < 2.4) return false;
    if (pillar && (R + c.r > LAVA.baseR * 0.92 || c.top > 2.4)) return false;
    if (overBase && c.top < 2.4) for (const p of spawnRing) if (Math.hypot(c.x - p.x, c.z - p.z) < c.r + 1.2) return false;
    // summit
    {
      const D = R;
      if (D < SR + c.r + 0.4 && S - c.top < 4.0 && c.top < S + 1) return false;
      if (D < SR + c.r + 1.4 && S - c.top > 1.2 && S - c.top < 3.2) return false;
    }
    for (const n of nodes) {
      for (const m of [1, -1]) {
        const D = Math.hypot(c.x - m * n.x, c.z - m * n.z);
        const sum = c.r + n.r, dy = Math.abs(c.top - n.top);
        if (D < sum * IN + 0.25) { if (dy < 4.0) return false; }
        else if (D < sum + 0.6) { if (dy > 1.5 && dy < 3.6) return false; }
      }
    }
    return true;
  };

  type Pt = { x: number; z: number; top: number; r: number };
  /** does ledge c stand in the way of the jump P -> Q (edge to edge, incl. head room)? */
  const blocks = (c: Pt, P: Pt, Q: Pt) => {
    if (c === P || c === Q) return false;
    const lo = Math.min(P.top, Q.top), hi = Math.max(P.top, Q.top);
    if (c.top < lo - 0.7 || c.top > hi + 2.3) return false;
    const dx = Q.x - P.x, dz = Q.z - P.z, D = Math.hypot(dx, dz) || 1;
    const ux = dx / D, uz = dz / D;
    const a0 = P.r * IN, a1 = D - Q.r * IN;
    if (a1 <= a0) return false;
    let k = (c.x - P.x) * ux + (c.z - P.z) * uz;
    k = Math.max(a0, Math.min(a1, k));
    return Math.hypot(P.x + ux * k - c.x, P.z + uz * k - c.z) < c.r + 0.3;
  };
  const mirror = (n: Pt): Pt => ({ x: -n.x, z: -n.z, top: n.top, r: n.r });
  /** a new ledge c reached from P: neither may the jump be blocked nor may c block existing jumps */
  const clear = (c: Pt, P: Pt | null) => {
    for (const [ia, ib] of edges) {
      if (ia < 0 || ib < 0) continue;
      const A = nodes[ia], B = nodes[ib];
      if (blocks(c, A, B) || blocks(c, mirror(A), mirror(B))) return false;
    }
    if (P) for (const n of nodes) if (blocks(n, P, c) || blocks(mirror(n), P, c)) return false;
    return true;
  };

  const add = (n: Omit<LavaNode, 'yaw' | 'half'>): number => {
    nodes.push({ ...n, yaw: rnd() * Math.PI, half: 0 });
    return nodes.length - 1;
  };

  // ---------------- main route ----------------
  const a0 = rnd() * Math.PI * 2;
  const spawnRing = spawnPoints(a0);
  let dir = rnd() < 0.5 ? 1 : -1;
  let R = 6.2 + rnd() * 0.6;
  const first = add({ x: Math.cos(a0) * R, z: Math.sin(a0) * R, top: 0.85 + rnd() * 0.15, r: 1.6, kind: 'pillar', role: 'main', step: 0 });
  edges.push([-1, first]);
  const main = [first];
  let lastSafe = 0, section = 'normal', sectionLeft = 2, Rt = 6.8;
  let reached = false;
  let backtracks = 0;
  for (let guard = 0; guard < 200 && !reached; guard++) {
    const prev = nodes[main[main.length - 1]];
    // --- pick the next section ---
    if (sectionLeft <= 0) {
      const u = rnd();
      section = prev.top > 6 && prev.top - lastSafe > 7.5 && prev.top < S - 4 ? 'safe'
        : u < 0.22 && prev.top > 5 ? 'crumble' : u < 0.36 ? 'stairs' : u < 0.54 ? 'flat' : 'normal';
      sectionLeft = section === 'safe' ? 1 : section === 'crumble' ? 3 + Math.floor(rnd() * 2) : section === 'flat' ? 2 : 2 + Math.floor(rnd() * 4);
      if (rnd() < 0.35) dir = -dir; // zig-zag
      Rt = prev.top < 20 ? rr(5.8, 10.2) : 0;
    }
    // --- size / rise / gap by section ---
    let kind: NodeKind, r: number, rise: number, gap: number;
    if (section === 'safe') { kind = 'safe'; r = rr(2.4, 2.8); rise = rr(0.4, 0.9); gap = rr(0.8, 1.6); }
    else if (section === 'crumble') { kind = 'crumble'; r = rr(0.95, 1.2); rise = rr(0.3, 0.75); gap = rr(0.6, 1.4); }
    else if (section === 'stairs') { kind = 'solid'; r = rr(1.1, 1.5); rise = rr(0.8, 1.0); gap = rr(0.4, 1.1); }
    else if (section === 'flat') { kind = 'crack'; r = rr(1.2, 1.7); rise = rr(-0.3, 0.3); gap = rr(1.6, 2.2); }
    else { kind = 'crack'; r = rnd() < 0.3 ? rr(1.0, 1.25) : rr(1.4, 2.0); rise = rr(0.5, 1.0); gap = rr(0.6, 2.1); }
    let top = prev.top + rise;
    // near the top: aim for the summit
    const ri = top >= 21 ? Math.min(1, (top - 21) / 7.5) : 0;
    const goalR = SR * IN + 1.3 + 1.5 * IN;
    const target = ri > 0 ? lerp(Rt || 8.5, goalR, ri) : Rt;
    if (top > S - 0.35) top = S - 0.35 - rnd() * 0.2;
    // --- try candidate positions ---
    let placed = -1;
    for (let k = 0; k < 40 && placed < 0; k++) {
      if (k === 20) dir = -dir;
      const g = Math.max(0.3, gap - (k % 20) * 0.06);
      const d = (prev.r + r) * IN + g;
      const pr = Math.hypot(prev.x, prev.z), pa = Math.atan2(prev.z, prev.x);
      // heading: tangential (dir) bent towards the target radius
      const bend = Math.max(-1.1, Math.min(1.1, (target - pr) * 0.35)) + (rnd() - 0.5) * (0.5 + (k % 20) * 0.08);
      const tx = -Math.sin(pa) * dir, tz = Math.cos(pa) * dir;
      const rx = Math.cos(pa), rz = Math.sin(pa);
      const hx = tx * Math.cos(bend) + rx * Math.sin(bend), hz = tz * Math.cos(bend) + rz * Math.sin(bend);
      const c = { x: prev.x + hx * d, z: prev.z + hz * d, top, r };
      // low ledges above the base platform are pillars standing on it
      const kk: NodeKind = c.top < 2.4 && Math.hypot(c.x, c.z) - r < LAVA.baseR ? 'pillar' : kind;
      if (!fits(c, kk === 'pillar') || !clear(c, prev)) continue;
      placed = add({ ...c, kind: kk, role: 'main', step: main.length });
    }
    if (placed < 0) {
      // dead end while generating: step back a few ledges and try another way
      if (main.length <= 2 || ++backtracks > 40) return null;
      const drop = Math.min(main.length - 2, 1 + Math.floor(rnd() * 3));
      for (let q = 0; q < drop; q++) { main.pop(); nodes.pop(); edges.pop(); }
      dir = -dir; sectionLeft = 0;
      continue;
    }
    edges.push([main[main.length - 1], placed]);
    main.push(placed);
    sectionLeft--;
    if (kind === 'safe') lastSafe = top;
    const n = nodes[placed];
    const gs = gapOf(n, summitNode), rs = S - n.top;
    if (rs <= 1.0 && rs >= 0.25 && gs <= 2.0 && gs >= 0.2) reached = true;
  }
  if (!reached) return null;
  edges.push([main[main.length - 1], -2]);

  // ---------------- risky shortcuts: tiny crumbling ledges in a straight line, long jumps ----------------
  let shorts = 0;
  for (let tries = 0; tries < 900 && shorts < 3; tries++) {
    const i = 2 + Math.floor(rnd() * (main.length - 8));
    const j = i + 3 + Math.floor(rnd() * 8);
    if (j >= main.length) continue;
    const A = nodes[main[i]], B = nodes[main[j]];
    if (A.kind === 'pillar' || A.top < 3) continue;
    const dy = B.top - A.top;
    const D = Math.hypot(B.x - A.x, B.z - A.z);
    const m = Math.max(1, Math.ceil(dy / 0.98) - 1);
    const rise = dy / (m + 1);
    if (dy < 0.6 || m > 3 || j - i < m + 2) continue;
    const ux = (B.x - A.x) / D, uz = (B.z - A.z) / D;
    const r = rr(0.9, 1.0);
    let pts: Pt[] = [];
    let ok = false;
    for (let jt = 0; jt < 4 && !ok; jt++) {
      ok = true; pts = [];
      for (let q = 1; q <= m && ok; q++) {
        const k = q / (m + 1), jit = (rnd() - 0.5) * 1.4;
        const c = { x: A.x + (B.x - A.x) * k - uz * jit, z: A.z + (B.z - A.z) * k + ux * jit, top: A.top + dy * k, r };
        if (c.top < 3.6 || !fits(c, false) || !clear(c, null)) ok = false;
        pts.push(c);
      }
    }
    if (!ok) continue;
    const chain: Pt[] = [A, ...pts, B];
    for (let q = 0; q + 1 < chain.length && ok; q++) for (const n of nodes) if (blocks(n, chain[q], chain[q + 1]) || blocks(mirror(n), chain[q], chain[q + 1])) { ok = false; break; }
    let long = 0;
    for (let q = 0; q + 1 < chain.length && ok; q++) {
      const g = gapOf(chain[q], chain[q + 1]);
      if (g < 1.2 || g > maxGap(rise)) ok = false;
      if (g > 2.1) long++;
    }
    // the ledges of one shortcut must not crowd each other either
    for (let q = 0; q + 1 < pts.length && ok; q++) if (Math.hypot(pts[q].x - pts[q + 1].x, pts[q].z - pts[q + 1].z) < 2 * r + 0.6) ok = false;
    if (!ok || !long) continue;
    let prevI = main[i];
    for (const c of pts) {
      const x = add({ ...c, kind: 'crumble', role: 'short', step: -1 });
      edges.push([prevI, x]);
      prevI = x;
    }
    edges.push([prevI, main[j]]);
    shorts++;
  }

  // ---------------- side branches (alternatives and dead ends) ----------------
  const nBranch = 6 + Math.floor(rnd() * 3);
  for (let b = 0; b < nBranch; b++) {
    let cur = main[2 + Math.floor(rnd() * (main.length - 5))];
    const len = 1 + Math.floor(rnd() * 4);
    for (let s = 0; s < len; s++) {
      const p = nodes[cur];
      let placed = -1;
      for (let k = 0; k < 24 && placed < 0; k++) {
        const r = rnd() < 0.4 ? rr(0.9, 1.2) : rr(1.3, 2.0);
        const rise = rr(-0.2, 1.0), g = rr(0.6, 2.1);
        const a = rnd() * Math.PI * 2, d = (p.r + r) * IN + g;
        const c = { x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d, top: Math.min(S - 1.4, p.top + rise), r };
        if (c.top < 3.6) continue;
        if (!fits(c, false) || !clear(c, p)) continue;
        placed = add({ ...c, kind: rnd() < 0.25 ? 'crumble' : 'crack', role: 'branch', step: -1 });
      }
      if (placed < 0) break;
      edges.push([cur, placed]);
      cur = placed;
    }
  }

  // ---------------- mirrored half ----------------
  const n0 = nodes.length;
  for (let k = 0; k < n0; k++) {
    const n = nodes[k];
    nodes.push({ ...n, x: -n.x, z: -n.z, yaw: n.yaw + Math.PI, half: 1 });
  }
  const e0 = edges.length;
  for (let k = 0; k < e0; k++) {
    const [a, b] = edges[k];
    edges.push([a < 0 ? a : a + n0, b < 0 ? b : b + n0]);
  }
  return { nodes, edges };
}

/** spawn points (relative): both sides of the axis between the two route starts */
function spawnPoints(a0: number): { x: number; z: number }[] {
  const ax = Math.cos(a0), az = Math.sin(a0), nx = -az, nz = ax;
  const out = [];
  for (let i = 0; i < 8; i++) {
    const side = i % 2 ? -1 : 1, along = [-0.9, 0.9, -2.7, 2.7][i >> 1];
    out.push({ x: nx * side * 5.4 + ax * along, z: nz * side * 5.4 + az * along });
  }
  return out;
}

/** arena-object tag of a climb ledge: `<kind>:<node index>` */
export const nodeTag = (kind: NodeKind, i: number) => `${kind}:${i}`;

export const lava: MinigameDef = {
  info: {
    id: 'lava',
    name: 'Lava steigt',
    icon: '🌋',
    description: 'Die Lava steigt immer schneller! Kletter auf den goldenen Gipfel – wer zuerst oben ist, gewinnt. Rote Felsen zerbröseln sofort, Abkürzungen sind riskant.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    const deco = (o: Omit<ArenaObject, 'collide'>) => objects.push({ ...o, x: ox + o.x, y: oy + o.y, z: oz + o.z, collide: false });

    // --- base platform (octagon) + rim ---
    objects.push({ kind: 'cyl', x: ox, y: oy - 0.5, z: oz, hx: LAVA.baseR, hy: 0.5, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4', tag: 'base' });
    deco({ kind: 'cyl', x: 0, y: -1.6, z: 0, hx: LAVA.baseR * 0.85, hy: 0.7, hz: 0, tess: 8, yaw: 0.2, color: '#8a8478' });
    deco({ kind: 'cyl', x: 0, y: -2.8, z: 0, hx: LAVA.baseR * 0.6, hy: 0.6, hz: 0, tess: 8, yaw: 0.6, color: '#6e675e' });

    // --- rock column in the middle (stacked hex drums, slightly twisted) ---
    const drums = 6;
    for (let k = 0; k < drums; k++) {
      const h = LAVA.columnTop / drums;
      const rr = LAVA.columnR * (1 - k * 0.04);
      objects.push({
        kind: 'cyl', x: ox, y: oy + h * (k + 0.5), z: oz, hx: rr, hy: h / 2, hz: 0, tess: 6, yaw: k * 0.35,
        color: k % 2 ? '#a39a8c' : '#b8ae9e', tag: 'column',
      });
    }

    // --- the climb ---
    const L = lavaLayout(seed);
    L.nodes.forEach((s, k) => {
      const x = ox + s.x, z = oz + s.z;
      const tag = nodeTag(s.kind, k);
      if (s.kind === 'pillar') {
        objects.push({ kind: 'cyl', x, y: oy + s.top / 2, z, hx: s.r, hy: s.top / 2, hz: 0, tess: 6, yaw: s.yaw, color: '#e9e4d8', tag });
        return;
      }
      const hy = s.kind === 'safe' ? 0.45 : s.kind === 'crumble' ? 0.26 : 0.32;
      const color = s.kind === 'safe' ? '#f4f1ea' : s.kind === 'solid' ? '#e2dccd'
        : s.kind === 'crumble' ? (s.role === 'short' ? '#ff6b5a' : '#f08a6c')
          : BAND[Math.min(BAND.length - 1, Math.floor(s.top / (LAVA.summit / BAND.length)))];
      objects.push({ kind: 'cyl', x, y: oy + s.top - hy, z, hx: s.r, hy, hz: 0, tess: 6, yaw: s.yaw, color, tag });
      // small rock "root" hanging below each ledge (look)
      deco({ kind: 'cyl', x: s.x, y: s.top - hy * 2 - 0.35, z: s.z, hx: s.r * 0.6, hy: 0.35, hz: 0, tess: 6, yaw: s.yaw + 0.5, color: s.kind === 'crumble' ? '#7a4a3a' : '#8a8478' });
      if (s.kind === 'safe') {
        deco({ kind: 'cyl', x: s.x, y: s.top + 1.3, z: s.z, hx: 0.07, hy: 1.3, hz: 0, tess: 6, color: '#f4f1ea' });
        deco({ kind: 'box', x: s.x + 0.45, y: s.top + 2.25, z: s.z, hx: 0.42, hy: 0.28, hz: 0.03, color: '#9be27a', yaw: 0 });
      }
    });

    // --- summit: one big golden goal ---
    const st = LAVA.summit;
    objects.push({ kind: 'cyl', x: ox, y: oy + st - 0.35, z: oz, hx: LAVA.summitR, hy: 0.35, hz: 0, tess: 6, color: '#ffd36e', tag: 'summit' });
    deco({ kind: 'cyl', x: 0, y: st + 0.01, z: 0, hx: LAVA.summitR * 0.62, hy: 0.01, hz: 0, tess: 6, yaw: Math.PI / 6, color: '#fff3c4' });
    deco({ kind: 'cyl', x: 0, y: st - 1.1, z: 0, hx: LAVA.summitR * 0.7, hy: 0.4, hz: 0, tess: 6, yaw: 0.3, color: '#8a8478' });
    // goal flag
    deco({ kind: 'cyl', x: 0, y: st + 2.0, z: 0, hx: 0.09, hy: 2.0, hz: 0, tess: 6, color: '#f4f1ea' });
    deco({ kind: 'box', x: 0.7, y: st + 3.5, z: 0, hx: 0.65, hy: 0.42, hz: 0.04, color: '#ff5a5f', yaw: 0 });

    // --- spectator balcony + winners' podium, high above the lava ---
    const spec = { x: 0, y: 40, z: -25 };
    objects.push({ kind: 'box', x: ox + spec.x, y: oy + spec.y, z: oz + spec.z, hx: 6, hy: 0.35, hz: 2.5, color: '#c9c2b4', tag: 'spectator' });
    // low curb only, so the view down onto the tower stays free
    deco({ kind: 'box', x: spec.x, y: spec.y + 0.45, z: spec.z + 2.4, hx: 6, hy: 0.1, hz: 0.1, color: '#ff9f80' });
    const P = LAVA.podium;
    objects.push({ kind: 'box', x: ox + P.x, y: oy + P.y - 0.35, z: oz + P.z, hx: 4, hy: 0.35, hz: 2.2, color: '#ffd36e', tag: 'podium' });
    deco({ kind: 'box', x: P.x, y: P.y - 1.0, z: P.z, hx: 3.4, hy: 0.4, hz: 1.7, color: '#c99a3a' });
    // invisible fence around the podium
    for (const [dx, dz, hx, hz] of [[0, -2.3, 4.1, 0.1], [0, 2.3, 4.1, 0.1], [-4.1, 0, 0.1, 2.3], [4.1, 0, 0.1, 2.3]]) {
      objects.push({ kind: 'box', x: ox + P.x + dx, y: oy + P.y + 1.5, z: oz + P.z + dz, hx, hy: 1.5, hz, color: '#ffffff', visible: false, tag: 'fence' });
    }
    deco({ kind: 'box', x: P.x, y: P.y + 0.1, z: P.z + 2.25, hx: 4.1, hy: 0.1, hz: 0.08, color: '#ff9f80' });

    // --- floating rocks far away (look) ---
    for (let i = 0; i < 16; i++) {
      const a = rnd() * Math.PI * 2, d = 22 + rnd() * 22, y = -3 + rnd() * 30;
      const r = 0.8 + rnd() * 2;
      deco({ kind: 'cyl', x: Math.cos(a) * d, y, z: Math.sin(a) * d, hx: r, hy: r * 0.6, hz: 0, tess: 5 + Math.floor(rnd() * 3), yaw: rnd() * 3, color: rnd() < 0.5 ? '#6e675e' : '#8a8478' });
    }

    // spawns on both sides of the axis between the two route starts: same distance to either start
    const a0 = Math.atan2(L.nodes[0].z, L.nodes[0].x);
    const ax = Math.cos(a0), az = Math.sin(a0);
    const spawns = spawnPoints(a0).map((p) => ({ x: ox + p.x, y: oy + 1.2, z: oz + p.z }));
    return {
      objects,
      spawns,
      spectator: { x: ox + spec.x, y: oy + spec.y + 1.3, z: oz + spec.z + 1.9 },
      spawnYaw: Math.atan2(ax, az),
      killY: oy - 10,
    };
  },
};
