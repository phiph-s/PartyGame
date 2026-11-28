import { MOVE, type CharState } from '../movement.ts';
import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Labyrinth: a big three-storey maze shaped like a stepped pyramid (17×17 / 13×13 / 9×9 cells of 4 m).
 * Generated from the seed (same on server and clients) with 4-fold rotational symmetry around the
 * centre: four start rooms in the corners of the ground floor are exactly equally far from the goal
 * (a 3×3 room with a golden light beam in the middle of the top floor).
 *
 * The maze is one 3D graph carved with Kruskal over symmetric edge orbits: horizontal passages inside
 * a floor plus connectors between floors:
 *  - ramps (two cells long, through a hole in the floor above). Unused ramps become dead ends.
 *  - jump pads: launch you up a shaft to the floor above (one way up; the shaft drops you back).
 *  - drops: holes in dead ends of the upper floors (one way down).
 *  - speed pads in long straight corridors: a short dash.
 * Extra loops = shortcuts. Every reachable cell can reach the goal (checked), all spawns are equal.
 *
 * Collision: greedy-merged walls/slabs as invisible boxes (the view draws them as a few merged meshes).
 */

export const MAZE = {
  /** cells per side on the ground floor */
  n: 17,
  /** cell size (m) */
  cell: 4,
  /** floor-to-floor height */
  storey: 4.5,
  levels: 3,
  /** footprint inset per level (cells) */
  inset: [0, 2, 4],
  /** wall half thickness */
  wt: 0.2,
  /** top floor wall height (open sky) */
  topWall: 3.0,
  slab: 0.4,
  /** goal: radius around the centre of the top floor */
  goalR: 1.7,
  /** jump pad trigger radius */
  padR: 1.3,
  /** speed pad dash speed and control-loss time */
  dash: 16,
  dashStun: 0.45,
  dashCooldown: 0.7,
  /** horizontal push out of the jump pad shaft */
  padPush: 7,
  padPushStun: 0.4,
  /** apex of a jump pad flight above the floor above */
  padApex: 1.4,
  /** winners' balcony / spectator platform (relative to ARENA_ORIGIN) */
  balcony: { x: 0, y: 19, z: -44 },
} as const;

const N = MAZE.n, C = MAZE.cell, H = MAZE.storey, NN = N * N, LV = MAZE.levels;
const MID = (N - 1) / 2;
const LOOPS = 0.035;

/** cell types */
export const T_NONE = -1, T_FREE = 0, T_RAMP = 1, T_RHOLE = 2, T_SHAFT = 3, T_SOLID = 4, T_DROP = 5;

export interface MazeRamp {
  lv: number;
  /** first ramp cell A (bottom), direction d; B = A + d; entry E = A − d (lv); top C' = A + 2d (lv + 1) */
  ax: number; az: number; dx: number; dz: number;
  /** bottom / top end open */
  lo: boolean; hi: boolean;
}
export interface MazePad { lv: number; x: number; z: number; dx: number; dz: number; on: boolean }
export interface MazeSpeed { lv: number; x: number; z: number; alongX: boolean }

export interface MazeLayout {
  seed: number;
  /** cell type per id = lv·N² + x·N + z */
  type: Int8Array;
  /** open passages between two cells: key = lo·(LV·N²) + hi */
  open: Set<number>;
  ramps: MazeRamp[];
  pads: MazePad[];
  speeds: MazeSpeed[];
  drops: number[];
  /** directed graph: out-edges per node */
  adj: number[][];
  /** path distance (cells) to the goal, -1 = no node / unreachable */
  dist: Int16Array;
  goal: number;
  /** spawn cell ids (one per corner) */
  starts: number[];
  /** quadrant landmark cells */
  marks: { id: number; q: number }[];
  /** active jump pad index per cell id (P cell), -1 none */
  padAt: Int16Array;
  /** speed pad index per cell id, -1 none */
  speedAt: Int16Array;
}

export const cid = (lv: number, x: number, z: number) => lv * NN + x * N + z;
export const cLv = (id: number) => Math.floor(id / NN);
export const cX = (id: number) => Math.floor((id % NN) / N);
export const cZ = (id: number) => id % N;
const TOT = LV * NN;
const ekey = (a: number, b: number) => (a < b ? a * TOT + b : b * TOT + a);

export const inFoot = (lv: number, x: number, z: number) => {
  const o = MAZE.inset[lv];
  return x >= o && x < N - o && z >= o && z < N - o;
};
/** world position of a cell centre (x/z) and its floor top (y) */
export const cellX = (x: number) => ARENA_ORIGIN.x + (x - MID) * C;
export const cellZ = (z: number) => ARENA_ORIGIN.z + (z - MID) * C;
export const floorY = (lv: number) => ARENA_ORIGIN.y + lv * H;

/** rotate cell coords by 90° around the maze centre */
const rot = (x: number, z: number): [number, number] => [N - 1 - z, x];
const rotD = (dx: number, dz: number): [number, number] => [-dz, dx];
const rotId = (id: number) => { const [x, z] = rot(cX(id), cZ(id)); return cid(cLv(id), x, z); };
const orbit = (id: number) => { const a = [id]; for (let k = 0; k < 3; k++) a.push(rotId(a[a.length - 1])); return a; };

let cache: MazeLayout | null = null;
const byArena = new WeakMap<ArenaDef, MazeLayout>();
/** the layout an arena was built from (server and client get the arena via their contexts) */
export function mazeOf(arena: ArenaDef): MazeLayout {
  const L = byArena.get(arena);
  if (!L) throw new Error('not a maze arena');
  return L;
}
/** Deterministic maze for a seed (cached: server and client call it several times). */
export function mazeLayout(seed: number): MazeLayout {
  if (cache && cache.seed === seed) return cache;
  const rnd = seeded(seed ^ 0x3a2e1b);
  for (let attempt = 0; attempt < 80; attempt++) {
    const L = tryLayout(rnd, seed);
    if (L) { cache = L; return L; }
  }
  throw new Error('maze layout failed');
}

function tryLayout(rnd: () => number, seed: number): MazeLayout | null {
  const ri = (n: number) => Math.floor(rnd() * n);
  const type = new Int8Array(TOT).fill(T_NONE);
  for (let lv = 0; lv < LV; lv++) for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) if (inFoot(lv, x, z)) type[cid(lv, x, z)] = T_FREE;
  /** cells used as connector endpoints (entry/exit) or rooms: not for other connectors */
  const busy = new Uint8Array(TOT);
  const open = new Set<number>();
  const par = new Int32Array(TOT).map((_, i) => i);
  const find = (a: number): number => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const unite = (a: number, b: number) => { par[find(a)] = find(b); };
  const opn = (a: number, b: number) => { open.add(ekey(a, b)); unite(a, b); };

  // --- rooms: start rooms (2×2) in the ground floor corners, goal room (3×3) on top ---
  const room = (lv: number, x0: number, z0: number, w: number) => {
    for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) {
      const id = cid(lv, x, z);
      busy[id] = 1;
      if (x + 1 < x0 + w) opn(id, cid(lv, x + 1, z));
      if (z + 1 < z0 + w) opn(id, cid(lv, x, z + 1));
    }
  };
  for (const [x, z] of [[0, 0], [N - 2, 0], [N - 2, N - 2], [0, N - 2]]) room(0, x, z, 2);
  room(2, MID - 1, MID - 1, 3);
  const goal = cid(2, MID, MID);
  const starts = orbit(cid(0, 0, 0));

  // --- connectors (placed in symmetric orbits of 4) ---
  const ramps: MazeRamp[] = [];
  const pads: MazePad[] = [];
  const freeCell = (lv: number, x: number, z: number) => inFoot(lv, x, z) && type[cid(lv, x, z)] === T_FREE && !busy[cid(lv, x, z)];
  const tryPlace = (kind: 'ramp' | 'pad', lv: number): boolean => {
    for (let k = 0; k < 60; k++) {
      const x = ri(N), z = ri(N), di = ri(4);
      const dx = [1, 0, -1, 0][di], dz = [0, 1, 0, -1][di];
      // representative cells: [level, x, z, role] role: 'hole' | 'ramp' | 'end'
      const cells: [number, number, number, number][] = kind === 'ramp'
        ? [[lv, x - dx, z - dz, 2], [lv, x, z, 1], [lv, x + dx, z + dz, 1], [lv + 1, x, z, 0], [lv + 1, x + dx, z + dz, 0], [lv + 1, x + 2 * dx, z + 2 * dz, 2]]
        : [[lv, x, z, 2], [lv + 1, x, z, 3], [lv + 1, x + dx, z + dz, 2]];
      const all: number[] = [];
      let ok = true;
      for (const [l, cx, cz] of cells) {
        if (!freeCell(l, cx, cz)) { ok = false; break; }
        for (const id of orbit(cid(l, cx, cz))) all.push(id);
      }
      if (!ok || new Set(all).size !== all.length) continue;
      // no hole right next to the goal room / start rooms' doors etc. is fine; keep holes off the goal room
      const roles = cells.map((c) => c[3]);
      let cur = [x, z, dx, dz];
      for (let q = 0; q < 4; q++) {
        const [qx, qz, qdx, qdz] = cur;
        if (kind === 'ramp') ramps.push({ lv, ax: qx, az: qz, dx: qdx, dz: qdz, lo: false, hi: false });
        else pads.push({ lv, x: qx, z: qz, dx: qdx, dz: qdz, on: false });
        const [nx, nz] = rot(qx, qz), [ndx, ndz] = rotD(qdx, qdz);
        cur = [nx, nz, ndx, ndz];
      }
      cells.forEach(([l, cx, cz], j) => {
        for (const id of orbit(cid(l, cx, cz))) {
          busy[id] = 1;
          if (roles[j] === 1) type[id] = T_RAMP;
          else if (roles[j] === 0) type[id] = T_RHOLE;
          else if (roles[j] === 3) type[id] = T_SHAFT;
        }
      });
      return true;
    }
    return false;
  };
  const plan: ['ramp' | 'pad', number][] = [['ramp', 0], ['ramp', 0], ['pad', 0], ['ramp', 1], ['pad', 1]];
  for (const [kind, lv] of plan) if (!tryPlace(kind, lv)) return null;

  const rampEnds = (r: MazeRamp) => [cid(r.lv, r.ax - r.dx, r.az - r.dz), cid(r.lv + 1, r.ax + 2 * r.dx, r.az + 2 * r.dz)];
  const padEnds = (p: MazePad) => [cid(p.lv, p.x, p.z), cid(p.lv + 1, p.x + p.dx, p.z + p.dz)];

  // --- carve: symmetric recursive backtracker over the 3D graph (long winding routes) ---
  // connector moves per cell: [group kind, first index of the group, target cell]
  const conn = new Map<number, ['ramp' | 'pad', number, number][]>();
  const addConn = (from: number, k: 'ramp' | 'pad', g: number, to: number) => {
    if (!conn.has(from)) conn.set(from, []);
    conn.get(from)!.push([k, g, to]);
  };
  ramps.forEach((r, i) => { const [e, c] = rampEnds(r); const g = i - (i % 4); addConn(e, 'ramp', g, c); addConn(c, 'ramp', g, e); });
  pads.forEach((p, i) => { const [e, c] = padEnds(p); const g = i - (i % 4); addConn(e, 'pad', g, c); addConn(c, 'pad', g, e); });
  const roomOf = new Map<number, number[]>();
  {
    const mk = (lv: number, x0: number, z0: number, w: number) => {
      const cells: number[] = [];
      for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + w; z++) cells.push(cid(lv, x, z));
      for (const c of cells) roomOf.set(c, cells);
    };
    for (const [x, z] of [[0, 0], [N - 2, 0], [N - 2, N - 2], [0, N - 2]]) mk(0, x, z, 2);
    mk(2, MID - 1, MID - 1, 3);
  }
  const visited = new Uint8Array(TOT);
  const stack: number[] = [];
  const visit = (b: number) => {
    const cells = roomOf.get(b) ?? [b];
    for (const c of cells) for (const o of orbit(c)) {
      if (visited[o]) continue;
      visited[o] = 1;
    }
    for (const c of cells) stack.push(c);
  };
  const usedGroup = new Set<string>();
  visit(starts[0]);
  while (stack.length) {
    const a = stack[stack.length - 1];
    const lv = cLv(a), x = cX(a), z = cZ(a);
    const moves: (() => void)[] = [];
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
      if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
      const b = cid(lv, nx, nz);
      if (type[b] !== T_FREE || visited[b]) continue;
      moves.push(() => { let ea = a, eb = b; for (let q = 0; q < 4; q++) { opn(ea, eb); ea = rotId(ea); eb = rotId(eb); } visit(b); });
    }
    for (const [k, g, to] of conn.get(a) ?? []) {
      if (visited[to] || usedGroup.has(k + g)) continue;
      moves.push(() => {
        usedGroup.add(k + g);
        for (let q = 0; q < 4; q++) {
          if (k === 'ramp') { ramps[g + q].lo = ramps[g + q].hi = true; } else pads[g + q].on = true;
        }
        visit(to);
      });
    }
    if (!moves.length) { stack.pop(); continue; }
    moves[ri(moves.length)]();
  }
  // rejected = closed passages between free cells (loop candidates) and unused connector groups
  type Item = { kind: 'h'; edges: [number, number][] } | { kind: 'ramp' | 'pad'; first: number };
  const rejected: Item[] = [];
  const seen = new Set<number>();
  for (let lv = 0; lv < LV; lv++) for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) {
    const a = cid(lv, x, z);
    if (type[a] !== T_FREE) continue;
    for (const [nx, nz] of [[x + 1, z], [x, z + 1]]) {
      if (nx >= N || nz >= N) continue;
      const b = cid(lv, nx, nz);
      if (type[b] !== T_FREE || seen.has(ekey(a, b)) || open.has(ekey(a, b))) continue;
      const edges: [number, number][] = [];
      let ea = a, eb = b;
      for (let q = 0; q < 4; q++) {
        const k = ekey(ea, eb);
        if (!seen.has(k)) { seen.add(k); edges.push([ea, eb]); }
        ea = rotId(ea); eb = rotId(eb);
      }
      rejected.push({ kind: 'h', edges });
    }
  }
  for (let i = 0; i < ramps.length; i += 4) if (!usedGroup.has('ramp' + i)) rejected.push({ kind: 'ramp', first: i });
  for (let i = 0; i < pads.length; i += 4) if (!usedGroup.has('pad' + i)) rejected.push({ kind: 'pad', first: i });
  // --- loops (shortcuts) and dead-end connectors ---
  for (const it of rejected) {
    if (it.kind === 'h') { if (rnd() < LOOPS) for (const [ea, eb] of it.edges) open.add(ekey(ea, eb)); continue; }
    const u = rnd();
    for (let q = 0; q < 4; q++) {
      if (it.kind === 'ramp') {
        const r = ramps[it.first + q];
        // a second ramp as a shortcut, or a dead-end ramp (open at one end only)
        if (u < 0.35) { r.lo = r.hi = true; } else if (u < 0.7) r.lo = true; else r.hi = true;
      } else if (u < 0.4) pads[it.first + q].on = true;
    }
  }
  // ramp internals: E|A, A|B, B'|C' and A'|B' (hole) passages
  for (const r of ramps) {
    const [E, Cp] = rampEnds(r);
    const A = cid(r.lv, r.ax, r.az), B = cid(r.lv, r.ax + r.dx, r.az + r.dz);
    const Ap = A + NN, Bp = B + NN;
    open.add(ekey(A, B)); open.add(ekey(Ap, Bp));
    if (r.lo) open.add(ekey(E, A));
    if (r.hi) open.add(ekey(Bp, Cp));
  }
  for (const p of pads) if (p.on) open.add(ekey(cid(p.lv + 1, p.x, p.z), padEnds(p)[1]));

  // --- directed graph ---
  const build = () => {
    const adj: number[][] = Array.from({ length: TOT }, () => []);
    // pad shafts are no nodes: a lip at the exit keeps walkers out (the flight clears it)
    const isNode = (id: number) => type[id] === T_FREE || type[id] === T_RAMP || type[id] === T_DROP;
    for (let id = 0; id < TOT; id++) {
      if (!isNode(id)) continue;
      const lv = cLv(id), x = cX(id), z = cZ(id);
      if (type[id] === T_DROP) { adj[id].push(id - NN); continue; } // you fall down
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const b = cid(lv, nx, nz);
        if (isNode(b) && open.has(ekey(id, b))) adj[id].push(b);
      }
    }
    for (const r of ramps) {
      const B = cid(r.lv, r.ax + r.dx, r.az + r.dz);
      const Cp = rampEnds(r)[1];
      if (r.hi) { adj[B].push(Cp); adj[Cp].push(B); }
    }
    for (const p of pads) if (p.on) adj[cid(p.lv, p.x, p.z)].push(padEnds(p)[1]);
    // reverse BFS from the goal
    const radj: number[][] = Array.from({ length: TOT }, () => []);
    for (let a = 0; a < TOT; a++) for (const b of adj[a]) radj[b].push(a);
    const dist = new Int16Array(TOT).fill(-1);
    const q = [goal];
    dist[goal] = 0;
    for (let h = 0; h < q.length; h++) for (const a of radj[q[h]]) if (dist[a] < 0) { dist[a] = dist[q[h]] + 1; q.push(a); }
    return { adj, dist, isNode };
  };

  // --- drops: dead ends of the upper floors turn into holes (one way down) ---
  let g = build();
  const drops: number[] = [];
  const degree = (id: number) => g.adj[id].length;
  for (let lv = 1; lv < LV; lv++) {
    const cand: number[] = [];
    for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) {
      const id = cid(lv, x, z);
      if (type[id] !== T_FREE || busy[id] || degree(id) !== 1 || g.dist[id] < 0) continue;
      const below = id - NN;
      if (type[below] !== T_FREE || busy[below] || g.dist[below] < 0) continue;
      if (orbit(id).some((o) => type[o] !== T_FREE || busy[o])) continue;
      cand.push(id);
    }
    const want = lv === 1 ? 2 : 1;
    for (let k = 0; k < want && cand.length; k++) {
      const id = cand.splice(ri(cand.length), 1)[0];
      if (type[id] !== T_FREE) continue;
      for (const o of orbit(id)) { type[o] = T_DROP; busy[o] = 1; drops.push(o); }
    }
  }
  g = build();

  // --- validation: every reachable node can reach the goal; route length in range ---
  const reach = new Uint8Array(TOT);
  const st = [...starts];
  for (const s of st) reach[s] = 1;
  for (let h = 0; h < st.length; h++) for (const b of g.adj[st[h]]) if (!reach[b]) { reach[b] = 1; st.push(b); }
  for (let id = 0; id < TOT; id++) if (reach[id] && g.dist[id] < 0) return null;
  const d0 = g.dist[starts[0]];
  if (d0 < 40 || d0 > 75) return null;
  // cells nobody can reach are filled (solid) so they don't look like open corridors
  for (let id = 0; id < TOT; id++) if (type[id] === T_FREE && !reach[id]) type[id] = T_SOLID;

  // --- speed pads: straight corridor cells (both neighbours on the same axis open, the others closed) ---
  const speeds: MazeSpeed[] = [];
  const straight = (id: number): 0 | 1 | 2 => {
    if (type[id] !== T_FREE || busy[id] || !reach[id]) return 0;
    const lv = cLv(id), x = cX(id), z = cZ(id);
    const o = (nx: number, nz: number) => nx >= 0 && nz >= 0 && nx < N && nz < N && open.has(ekey(id, cid(lv, nx, nz)));
    const ex = o(x + 1, z), wx = o(x - 1, z), sz = o(x, z + 1), nz = o(x, z - 1);
    if (ex && wx && !sz && !nz) return 1;
    if (sz && nz && !ex && !wx) return 2;
    return 0;
  };
  const cand: { id: number; ax: boolean }[] = [];
  for (let id = 0; id < TOT; id++) {
    const s = straight(id);
    if (!s) continue;
    const lv = cLv(id), x = cX(id), z = cZ(id);
    const [dx, dz] = s === 1 ? [1, 0] : [0, 1];
    const a = cid(lv, x + dx, z + dz), b = cid(lv, x - dx, z - dz);
    // a straight run of at least 3 cells on each side counts
    if (straight(a) !== s || straight(b) !== s) continue;
    // the dash carries you ~2 cells: no hole right behind the run
    const a2 = cid(lv, x + 2 * dx, z + 2 * dz), b2 = cid(lv, x - 2 * dx, z - 2 * dz);
    if ((open.has(ekey(a, a2)) && type[a2] !== T_FREE) || (open.has(ekey(b, b2)) && type[b2] !== T_FREE)) continue;
    cand.push({ id, ax: s === 1 });
  }
  const used: number[] = [];
  for (let k = 0; k < 4 && cand.length; k++) {
    const { id, ax } = cand.splice(ri(cand.length), 1)[0];
    if (used.some((u) => cLv(u) === cLv(id) && Math.abs(cX(u) - cX(id)) + Math.abs(cZ(u) - cZ(id)) < 4)) { k--; continue; }
    let alongX = ax;
    for (const o of orbit(id)) { speeds.push({ lv: cLv(o), x: cX(o), z: cZ(o), alongX }); used.push(o); alongX = !alongX; }
  }

  // --- landmarks: a few coloured floor markers per quadrant (helps you recognise places) ---
  const marks: { id: number; q: number }[] = [];
  const quad = (x: number, z: number) => (x < MID ? (z < MID ? 0 : 3) : (z < MID ? 1 : 2));
  for (let k = 0; k < 40 && marks.length < 24; k++) {
    const lv = ri(LV), x = ri(N), z = ri(N);
    const id = cid(lv, x, z);
    if (type[id] !== T_FREE || busy[id] || !reach[id] || degree(id) < 3) continue;
    if (marks.some((m) => m.id === id)) continue;
    for (const o of orbit(id)) marks.push({ id: o, q: quad(cX(o), cZ(o)) });
  }

  const padAt = new Int16Array(TOT).fill(-1);
  pads.forEach((p, i) => { if (p.on) padAt[cid(p.lv, p.x, p.z)] = i; });
  const speedAt = new Int16Array(TOT).fill(-1);
  speeds.forEach((s, i) => { speedAt[cid(s.lv, s.x, s.z)] = i; });
  return { seed, type, open, ramps, pads, speeds, drops, adj: g.adj, dist: g.dist, goal, starts, marks, padAt, speedAt };
}

/** quadrant colours (landmarks, outer obelisks) */
export const QUAD_COLORS = ['#ff6b6b', '#ffd36e', '#5ad1b0', '#ff9f50'];
const WALL_COLORS = ['#8fd16a', '#6fb8f0', '#b08cf0'];
const FLOOR_COLORS = ['#ece6d6', '#e2ecf4', '#f0e8fb'];

/** Which maze cell (node) is a point in? Returns -1 if none. (x/y/z = capsule centre) */
export function mazeCellAt(L: MazeLayout, x: number, y: number, z: number): number {
  const feet = y - 0.9 - ARENA_ORIGIN.y;
  const cx = Math.round((x - ARENA_ORIGIN.x) / C + MID), cz = Math.round((z - ARENA_ORIGIN.z) / C + MID);
  if (cx < 0 || cz < 0 || cx >= N || cz >= N) return -1;
  let lv = Math.max(0, Math.min(LV - 1, Math.floor(feet / H + 0.3)));
  for (; lv >= 0; lv--) {
    const id = cid(lv, cx, cz);
    if (L.dist[id] >= 0) return id;
    const t = L.type[id];
    if (t !== T_RHOLE && t !== T_SHAFT && t !== T_NONE) return -1;
  }
  return -1;
}

/** remaining path distance (m) to the goal from a position, -1 unknown */
export function mazeDistAt(L: MazeLayout, x: number, y: number, z: number): number {
  const id = mazeCellAt(L, x, y, z);
  return id < 0 ? -1 : L.dist[id] * C;
}

const FEET = 0.9;
const G_UP = MOVE.gravity;
/** launch speed of a jump pad: apex `padApex` above the floor above */
export const PAD_VY = Math.sqrt(2 * G_UP * (H + MAZE.padApex));

/** Jump pad flight state of one player (server + simulation use the same code). */
export interface PadFlight { pad: number; y0: number; pushed: boolean; t: number }

/**
 * Jump pads and speed pads for one character, after its movement step. Returns what happened
 * ('jump' | 'dash' | 'push' | '') so the server can emit sounds.
 */
export function mazePadStep(L: MazeLayout, c: CharState, fl: { cur: PadFlight | null; dashCd: number }, dt: number): '' | 'jump' | 'dash' | 'push' {
  fl.dashCd = Math.max(0, fl.dashCd - dt);
  const f = fl.cur;
  if (f) {
    f.t += dt;
    const p = L.pads[f.pad];
    const feet = c.py - FEET;
    const px = cellX(p.x), pz = cellZ(p.z);
    if (!f.pushed) {
      // guided rise up the shaft: centred, no jump-release cut
      const vExp = Math.sqrt(Math.max(0, PAD_VY * PAD_VY - 2 * G_UP * (feet - f.y0)));
      if (c.vy > 0 && c.vy < vExp - 0.3) c.vy = vExp;
      c.vx = (px - c.px) * 5; c.vz = (pz - c.pz) * 5;
      c.kb = Math.max(c.kb, 0.1);
      if (feet > floorY(p.lv + 1) + 0.5) {
        f.pushed = true;
        c.vx = p.dx * MAZE.padPush; c.vz = p.dz * MAZE.padPush;
        c.kb = MAZE.padPushStun;
        return 'push';
      }
      if (f.t > 1.2 || (c.grounded && f.t > 0.2)) fl.cur = null;
      return '';
    }
    if ((c.grounded && f.t > 0.15) || f.t > 2) fl.cur = null;
    return '';
  }
  if (!c.grounded) return '';
  const id = mazeCellAt(L, c.px, c.py, c.pz);
  if (id < 0) return '';
  const feet = c.py - FEET;
  if (Math.abs(feet - floorY(cLv(id))) > 0.35) return '';
  const pi = L.padAt[id];
  if (pi >= 0) {
    const p = L.pads[pi];
    if (Math.hypot(c.px - cellX(p.x), c.pz - cellZ(p.z)) < MAZE.padR) {
      fl.cur = { pad: pi, y0: feet, pushed: false, t: 0 };
      c.vy = PAD_VY;
      c.grounded = false; c.coyote = 0; c.jumpBuffer = 0;
      c.vx = (cellX(p.x) - c.px) * 5; c.vz = (cellZ(p.z) - c.pz) * 5;
      c.kb = 0.1;
      return 'jump';
    }
  }
  const si = L.speedAt[id];
  if (si >= 0 && fl.dashCd <= 0) {
    const s = L.speeds[si];
    const off = s.alongX ? c.px - cellX(s.x) : c.pz - cellZ(s.z);
    const v = s.alongX ? c.vx : c.vz;
    if (Math.abs(off) < 1.0 && Math.abs(v) > 2) {
      const sg = Math.sign(v);
      if (s.alongX) c.vx = sg * MAZE.dash; else c.vz = sg * MAZE.dash;
      c.kb = Math.max(c.kb, MAZE.dashStun);
      fl.dashCd = MAZE.dashCooldown;
      return 'dash';
    }
  }
  return '';
}

/** spawn points (relative cell coords → world): 2 per start room, rotated per corner */
function spawnPoints() {
  const out = [];
  const base: [number, number][] = [[0.5 - 0.3, 0.5 + 0.3], [0.5 + 0.3, 0.5 - 0.3]];
  for (let i = 0; i < 8; i++) {
    let [x, z] = base[i >> 2];
    for (let q = 0; q < i % 4; q++) [x, z] = rot(x, z);
    out.push({ x: cellX(x), y: ARENA_ORIGIN.y + 1.0, z: cellZ(z) });
  }
  return out;
}

export const maze: MinigameDef = {
  info: {
    id: 'maze',
    name: 'Labyrinth',
    icon: '🌀',
    description: 'Ein riesiges Labyrinth über drei Ebenen! Finde den Weg nach oben zum goldenen Lichtstrahl – wer zuerst dort ist, gewinnt. Rampen, Sprungfelder und Sprintstreifen helfen.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 110,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const L = mazeLayout(seed);
    const rnd = seeded(seed ^ 0x77);
    const objects: ArenaObject[] = [];
    const { type, open } = L;
    const wt = MAZE.wt;

    for (let lv = 0; lv < LV; lv++) {
      const tag = 'mzL' + lv;
      const fy = floorY(lv);
      // --- floor slabs: greedy rectangles over cells with a floor ---
      const has = (x: number, z: number) => {
        if (x < 0 || z < 0 || x >= N || z >= N) return false;
        const t = type[cid(lv, x, z)];
        return t === T_FREE || t === T_RAMP || t === T_SOLID;
      };
      const done = new Uint8Array(NN);
      for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) {
        if (done[x * N + z] || !has(x, z)) continue;
        let w = 1;
        while (x + w < N && has(x + w, z) && !done[(x + w) * N + z]) w++;
        let d = 1;
        outer: while (z + d < N) {
          for (let k = 0; k < w; k++) if (!has(x + k, z + d) || done[(x + k) * N + z + d]) break outer;
          d++;
        }
        for (let a = 0; a < w; a++) for (let b = 0; b < d; b++) done[(x + a) * N + z + b] = 1;
        // grow by the wall thickness on the outer footprint edges
        const o = MAZE.inset[lv];
        const ex0 = x === o ? wt : 0, ex1 = x + w === N - o ? wt : 0, ez0 = z === o ? wt : 0, ez1 = z + d === N - o ? wt : 0;
        const x0 = cellX(x) - C / 2 - ex0, x1 = cellX(x + w - 1) + C / 2 + ex1;
        const z0 = cellZ(z) - C / 2 - ez0, z1 = cellZ(z + d - 1) + C / 2 + ez1;
        const th = lv === 0 ? 1.0 : MAZE.slab;
        objects.push({ kind: 'box', x: (x0 + x1) / 2, y: fy - th / 2, z: (z0 + z1) / 2, hx: (x1 - x0) / 2, hy: th / 2, hz: (z1 - z0) / 2, color: FLOOR_COLORS[lv], visible: false, tag });
      }
      // --- walls: greedy runs along each grid line ---
      const hgt = lv < LV - 1 ? H : MAZE.topWall;
      const wallCol = WALL_COLORS[lv];
      const wallBetween = (a: [number, number], b: [number, number]) => {
        const ia = inFoot(lv, a[0], a[1]), ib = inFoot(lv, b[0], b[1]);
        if (!ia && !ib) return false;
        if (ia !== ib) return true;
        const A = cid(lv, a[0], a[1]), B = cid(lv, b[0], b[1]);
        if (type[A] === T_SOLID && type[B] === T_SOLID) return false;
        return !open.has(ekey(A, B));
      };
      const pushWall = (cx: number, cz: number, hx: number, hz: number) => {
        const k = 0.94 + rnd() * 0.1;
        const c = shade(wallCol, k);
        objects.push({ kind: 'box', x: cx, y: fy + hgt / 2, z: cz, hx, hy: hgt / 2, hz, color: c, visible: false, tag });
      };
      // lines between z = j and z = j+1 (walls running along x)
      for (let j = -1; j < N; j++) {
        let run = -1;
        for (let x = 0; x <= N; x++) {
          const w = x < N && wallBetween([x, j], [x, j + 1]);
          if (w && run < 0) run = x;
          if (!w && run >= 0) {
            const x0 = cellX(run) - C / 2 - wt, x1 = cellX(x - 1) + C / 2 + wt;
            pushWall((x0 + x1) / 2, cellZ(j) + C / 2, (x1 - x0) / 2, wt);
            run = -1;
          }
        }
      }
      // lines between x = j and x = j+1 (walls running along z)
      for (let j = -1; j < N; j++) {
        let run = -1;
        for (let z = 0; z <= N; z++) {
          const w = z < N && wallBetween([j, z], [j + 1, z]);
          if (w && run < 0) run = z;
          if (!w && run >= 0) {
            const z0 = cellZ(run) - C / 2 - wt, z1 = cellZ(z - 1) + C / 2 + wt;
            pushWall(cellX(j) + C / 2, (z0 + z1) / 2, wt, (z1 - z0) / 2);
            run = -1;
          }
        }
      }
    }

    // --- ramps ---
    for (const r of L.ramps) {
      const sx = cellX(r.ax) - r.dx * C / 2, sz = cellZ(r.az) - r.dz * C / 2, sy = floorY(r.lv);
      const run = 2 * C - wt, rise = H + 0.02;
      const tx = sx + r.dx * run, tz = sz + r.dz * run, ty = sy + rise;
      const th = Math.atan2(rise, run), len = Math.hypot(run, rise), hy = 0.25;
      // top surface midpoint minus the surface normal · hy
      const nx = -r.dx * Math.sin(th), ny = Math.cos(th), nz = -r.dz * Math.sin(th);
      objects.push({
        kind: 'box', x: (sx + tx) / 2 - nx * hy, y: (sy + ty) / 2 - ny * hy, z: (sz + tz) / 2 - nz * hy,
        hx: C / 2 - wt - 0.02, hy, hz: len / 2, yaw: Math.atan2(r.dx, r.dz), pitch: -th,
        color: '#ffc46b', visible: false, tag: 'mzL' + r.lv,
      });
    }

    // --- lip at each pad shaft exit (0.6 m: too high to walk in, the pad flight clears it) ---
    for (const p of L.pads) {
      if (!p.on) continue;
      const bx = cellX(p.x) + p.dx * C / 2, bz = cellZ(p.z) + p.dz * C / 2;
      objects.push({ kind: 'box', x: bx, y: floorY(p.lv + 1) + 0.3, z: bz, hx: p.dx ? wt : C / 2, hy: 0.3, hz: p.dz ? wt : C / 2, color: '#ff4fa0', visible: false, tag: 'mzL' + (p.lv + 1) });
    }
    // --- pads (look only; the server checks positions) ---
    for (const p of L.pads) {
      if (!p.on) continue;
      objects.push({ kind: 'cyl', x: cellX(p.x), y: floorY(p.lv) + 0.04, z: cellZ(p.z), hx: MAZE.padR, hy: 0.04, hz: 0, tess: 6, color: '#ff4fa0', collide: false, visible: false, tag: 'mzJ' });
    }
    for (const s of L.speeds) {
      for (let k = -1; k <= 1; k++) {
        const ax = s.alongX ? k * 0.7 : 0, az = s.alongX ? 0 : k * 0.7;
        objects.push({
          kind: 'box', x: cellX(s.x) + ax, y: floorY(s.lv) + 0.03, z: cellZ(s.z) + az,
          hx: s.alongX ? 0.2 : 1.5, hy: 0.03, hz: s.alongX ? 1.5 : 0.2, color: '#4fe0ff', collide: false, visible: false, tag: 'mzS',
        });
      }
    }
    // --- landmarks: coloured floor markers + small lanterns in the cell corner ---
    for (const m of L.marks) {
      const lv = cLv(m.id), x = cellX(cX(m.id)), z = cellZ(cZ(m.id)), fy = floorY(lv);
      objects.push({ kind: 'cyl', x, y: fy + 0.02, z, hx: 1.0, hy: 0.02, hz: 0, tess: 6, color: QUAD_COLORS[m.q], collide: false, visible: false, tag: 'mzD' });
    }
    // --- goal: golden platform in the middle of the top floor ---
    objects.push({ kind: 'cyl', x: ox, y: floorY(2) + 0.12, z: oz, hx: MAZE.goalR, hy: 0.12, hz: 0, tess: 6, color: '#ffd36e', tag: 'goal' });
    // --- outer obelisks in the quadrant colours (orientation from anywhere with sky view) ---
    for (let q = 0; q < 4; q++) {
      let [x, z] = [-2.2, -2.2];
      for (let k = 0; k < q; k++) [x, z] = rot(x, z);
      objects.push({ kind: 'cyl', x: cellX(x), y: oy + 6, z: cellZ(z), hx: 1.6, hy: 10, hz: 0, tess: 4, color: QUAD_COLORS[q], collide: false, tag: 'obelisk' });
    }
    // --- base rock under the ground floor ---
    objects.push({ kind: 'cyl', x: ox, y: oy - 3, z: oz, hx: N * C * 0.62, hy: 2, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#8a8478', collide: false, tag: 'rock' });
    objects.push({ kind: 'cyl', x: ox, y: oy - 6.5, z: oz, hx: N * C * 0.42, hy: 1.5, hz: 0, tess: 7, yaw: 0.3, color: '#6e675e', collide: false, tag: 'rock' });

    // --- winners' balcony (also the spectator spot) ---
    const B = MAZE.balcony;
    objects.push({ kind: 'box', x: ox + B.x, y: oy + B.y - 0.3, z: oz + B.z, hx: 7, hy: 0.3, hz: 3, color: '#ffd36e', tag: 'spectator' });
    objects.push({ kind: 'box', x: ox + B.x, y: oy + B.y - 1.0, z: oz + B.z, hx: 6, hy: 0.4, hz: 2.4, color: '#c99a3a', collide: false });
    objects.push({ kind: 'box', x: ox + B.x, y: oy + B.y + 0.1, z: oz + B.z + 2.95, hx: 7, hy: 0.1, hz: 0.06, color: '#ff9f80', collide: false });
    for (const [dx, dz, hx, hz] of [[0, -3.1, 7.1, 0.1], [0, 3.1, 7.1, 0.1], [-7.1, 0, 0.1, 3.1], [7.1, 0, 0.1, 3.1]]) {
      objects.push({ kind: 'box', x: ox + B.x + dx, y: oy + B.y + 1.5, z: oz + B.z + dz, hx, hy: 1.5, hz, color: '#ffffff', visible: false, tag: 'fence' });
    }

    const def: ArenaDef = {
      objects,
      spawns: spawnPoints(),
      spectator: { x: ox + B.x, y: oy + B.y + 1.2, z: oz + B.z },
      killY: oy - 12,
    };
    byArena.set(def, L);
    return def;
  },
};

function shade(hex: string, k: number): string {
  const v = parseInt(hex.slice(1), 16);
  const f = (s: number) => Math.max(0, Math.min(255, Math.round(((v >> s) & 255) * k))).toString(16).padStart(2, '0');
  return '#' + f(16) + f(8) + f(0);
}
