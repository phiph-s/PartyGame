import { terrainHeight } from './terrain.ts';

/*
 * Board = directed graph of tiles. A tile with several `next` entries is a
 * fork (the active player chooses). Real maps will ship this as board.json
 * exported from Blender empties; the test board is generated in code.
 */

/**
 * 'special': a unique tile that hands out one specific special item (see `BoardNode.special`)
 * that can't be found anywhere else. Every map has a few of these.
 */
export type TileType = 'start' | 'coins' | 'bad' | 'damage' | 'heal' | 'graveyard' | 'item' | 'shop' | 'special' | 'cannon';

export interface BoardNode {
  id: number;
  x: number;
  /** top surface of the tile */
  y: number;
  z: number;
  /** lowest terrain point under the tile (column goes down to here) */
  baseY: number;
  type: TileType;
  next: number[];
  /** only for type 'special': id of the special item this tile gives */
  special?: string;
  /** only for type 'cannon': landing here fires you to this tile */
  cannon?: number;
  /** where decorations go (default: away from the map center) */
  out?: { x: number; z: number };
  /** market stall pose for shop tiles (computed at build time on the map's ground) */
  stall?: { x: number; y: number; z: number; yaw: number };
}

/**
 * A map special that can switch an edge of the board off (drawbridge raised, bridge collapsed).
 * While the gate id is in `GameView.blocked`, `from -> to` can't be used. Level colliders with
 * the same `gate` id are disabled at the same time.
 */
export interface GateDef { id: string; from: number; to: number; name: string }

export interface BoardDef {
  nodes: BoardNode[];
  start: number;
  graveyard: number;
  /** tiles the trophy shop may move to */
  trophyCandidates: number[];
  /** switchable edges (map specials) */
  gates?: GateDef[];
}

export const TILE_RADIUS = 1.15;
export const TILE_HALF_HEIGHT = 0.15;
/** How far players may wander from their tile center on the board. */
export const LEASH_RADIUS = 2.2;

export type GroundFn = (x: number, z: number) => number;

export function placeTile(x: number, z: number, ground: GroundFn = terrainHeight): { y: number; baseY: number } {
  let hi = ground(x, z), lo = hi;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const h = ground(x + Math.cos(a) * TILE_RADIUS, z + Math.sin(a) * TILE_RADIUS);
    hi = Math.max(hi, h);
    lo = Math.min(lo, h);
  }
  return { y: hi + 0.12, baseY: lo - 0.3 };
}

const LOOP_PATTERN: TileType[] = ['coins', 'item', 'bad', 'coins', 'heal', 'coins', 'damage', 'item', 'coins', 'bad', 'coins', 'damage', 'heal'];
const SHORTCUT_PATTERN: TileType[] = ['damage', 'coins', 'bad', 'item', 'damage', 'coins', 'damage'];

export function buildTestBoard(): BoardDef {
  const nodes: BoardNode[] = [];
  const add = (x: number, z: number, type: TileType): BoardNode => {
    const n: BoardNode = { id: nodes.length, x, z, ...placeTile(x, z), type, next: [] };
    nodes.push(n);
    return n;
  };

  // Main loop: ellipse around the plaza.
  const N = 26, rx = 21, rz = 18;
  const loop: BoardNode[] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    loop.push(add(Math.cos(a) * rx, Math.sin(a) * rz, LOOP_PATTERN[i % LOOP_PATTERN.length]));
  }
  for (let i = 0; i < N; i++) loop[i].next.push(loop[(i + 1) % N].id);

  // Risky shortcut through the plaza: east (loop[0]) -> west (loop[N/2]).
  const shortcut: BoardNode[] = [];
  for (let i = 0; i < 7; i++) shortcut.push(add(15 - i * 5, 0, SHORTCUT_PATTERN[i]));
  loop[0].next.push(shortcut[0].id);
  for (let i = 0; i < shortcut.length - 1; i++) shortcut[i].next.push(shortcut[i + 1].id);
  shortcut[shortcut.length - 1].next.push(loop[N / 2].id);

  const startIdx = Math.round(N * 0.75); // south side
  loop[startIdx].type = 'start';
  // two unique special-item tiles
  loop[4].type = 'special'; loop[4].special = 'shield';
  loop[17].type = 'special'; loop[17].special = 'tripleDice';
  // two item shops on opposite sides of the loop
  loop[(startIdx + 4) % N].type = 'shop';
  loop[(startIdx + 4 + N / 2) % N].type = 'shop';

  // Graveyard: off-board node that leads back onto the loop.
  const gx = -9, gz = -11;
  const grave = add(gx, gz, 'graveyard');
  let nearest = loop[0], best = Infinity;
  for (const n of loop) {
    const d = Math.hypot(n.x - gx, n.z - gz);
    if (d < best) { best = d; nearest = n; }
  }
  grave.next.push(nearest.id);

  return {
    nodes,
    start: loop[startIdx].id,
    graveyard: grave.id,
    trophyCandidates: loop.filter((n) => n.type === 'coins').map((n) => n.id),
  };
}

/** Unit vector pointing away from the island center (where decorations go). */
export function tileOutward(n: { x: number; z: number; out?: { x: number; z: number } }): { x: number; z: number } {
  if (n.out) return n.out;
  const l = Math.hypot(n.x, n.z);
  return l < 0.5 ? { x: 0, z: 1 } : { x: n.x / l, z: n.z / l };
}

/** Market stall next to a shop tile: position on the outer side, facing the tile. */
export const STALL = { dist: 2.95, hx: 0.95, hy: 0.55, hz: 0.42 };
export function stallPose(n: BoardNode): { x: number; y: number; z: number; yaw: number } {
  if (n.stall) return n.stall;
  const o = tileOutward(n);
  const x = n.x + o.x * STALL.dist, z = n.z + o.z * STALL.dist;
  // local +Z of the stall faces the tile
  return { x, y: terrainHeight(x, z), z, yaw: Math.atan2(-o.x, -o.z) };
}

/**
 * Successors of a tile that can be used right now (gates in `blocked` are closed).
 * Not strict: if every way out is closed, all of them are returned (never strand anyone).
 */
export function usableNext(board: BoardDef, id: number, blocked: readonly string[] = [], strict = false): number[] {
  const n = board.nodes[id];
  if (!blocked.length || !board.gates) return n.next;
  const out = n.next.filter((to) => !board.gates!.some((g) => g.from === id && g.to === to && blocked.includes(g.id)));
  return out.length || strict ? out : n.next;
}

/** Shortest path (fewest moves) from one tile to another over the directed board graph, incl. both ends. */
export function shortestPath(board: BoardDef, from: number, to: number, blocked: readonly string[] = []): number[] {
  if (from < 0 || to < 0) return [];
  const prev = new Map<number, number>([[from, -1]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const n of usableNext(board, cur, blocked, true)) {
      if (!prev.has(n)) { prev.set(n, cur); queue.push(n); }
    }
  }
  if (!prev.has(to)) return [];
  const path: number[] = [];
  for (let c = to; c !== -1; c = prev.get(c)!) path.unshift(c);
  return path;
}

/**
 * Small helper for building boards on any ground: tiles snap onto `ground`, polyline paths
 * are resampled to even spacing, stalls are placed on the ground next to shop tiles.
 */
export class BoardBuilder {
  readonly nodes: BoardNode[] = [];
  private ground: GroundFn;
  private center: { x: number; z: number };
  constructor(ground: GroundFn, center = { x: 0, z: 0 }) { this.ground = ground; this.center = center; }

  add(x: number, z: number, type: TileType = 'coins', extra: Partial<BoardNode> = {}): BoardNode {
    const n: BoardNode = { id: this.nodes.length, x, z, ...placeTile(x, z, this.ground), type, next: [], ...extra };
    this.nodes.push(n);
    return n;
  }
  link(a: BoardNode, b: BoardNode) { if (!a.next.includes(b.id)) a.next.push(b.id); }
  /** link a list in order (optionally closing the loop) */
  chain(list: BoardNode[], loop = false) {
    for (let i = 0; i < list.length - 1; i++) this.link(list[i], list[i + 1]);
    if (loop && list.length > 1) this.link(list[list.length - 1], list[0]);
  }
  /** tiles along a polyline with (roughly) even spacing; `types` are cycled */
  path(points: [number, number][], count: number, types: TileType[], opts: { skipFirst?: boolean; skipLast?: boolean; closed?: boolean } = {}): BoardNode[] {
    const pts = opts.closed ? [...points, points[0]] : points;
    const seg: number[] = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) { const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); seg.push(l); total += l; }
    const out: BoardNode[] = [];
    const steps = opts.closed ? count : count - 1;
    for (let k = 0; k < count; k++) {
      if (k === 0 && opts.skipFirst) continue;
      if (k === count - 1 && opts.skipLast) continue;
      let d = steps > 0 ? (k / steps) * total : 0;
      let i = 0;
      while (i < seg.length - 1 && d > seg[i]) { d -= seg[i]; i++; }
      const u = seg[i] > 0 ? Math.min(1, d / seg[i]) : 0;
      const x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u, z = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u;
      out.push(this.add(x, z, types[out.length % types.length]));
    }
    return out;
  }
  nearest(x: number, z: number, among: BoardNode[] = this.nodes): BoardNode {
    let best = among[0], bd = Infinity;
    for (const n of among) { const d = Math.hypot(n.x - x, n.z - z); if (d < bd) { bd = d; best = n; } }
    return best;
  }
  /** finalize: outward directions (from the center unless set) and stall poses on the ground */
  build(start: BoardNode, graveyard: BoardNode, trophyCandidates: BoardNode[], gates: GateDef[] = []): BoardDef {
    for (const n of this.nodes) {
      if (!n.out) {
        const dx = n.x - this.center.x, dz = n.z - this.center.z, l = Math.hypot(dx, dz);
        n.out = l < 0.5 ? { x: 0, z: 1 } : { x: dx / l, z: dz / l };
      }
      if (n.type === 'shop' && !n.stall) {
        const x = n.x + n.out.x * STALL.dist, z = n.z + n.out.z * STALL.dist;
        n.stall = { x, y: this.ground(x, z), z, yaw: Math.atan2(-n.out.x, -n.out.z) };
      }
    }
    return { nodes: this.nodes, start: start.id, graveyard: graveyard.id, trophyCandidates: trophyCandidates.map((n) => n.id), gates };
  }
}
