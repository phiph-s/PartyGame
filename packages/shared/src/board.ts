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
export type TileType = 'start' | 'coins' | 'bad' | 'damage' | 'heal' | 'graveyard' | 'item' | 'shop' | 'special';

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
}

export interface BoardDef {
  nodes: BoardNode[];
  start: number;
  graveyard: number;
  /** tiles the trophy shop may move to */
  trophyCandidates: number[];
}

export const TILE_RADIUS = 1.15;
export const TILE_HALF_HEIGHT = 0.15;
/** How far players may wander from their tile center on the board. */
export const LEASH_RADIUS = 2.2;

function placeTile(x: number, z: number): { y: number; baseY: number } {
  let hi = terrainHeight(x, z), lo = hi;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const h = terrainHeight(x + Math.cos(a) * TILE_RADIUS, z + Math.sin(a) * TILE_RADIUS);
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
export function tileOutward(n: { x: number; z: number }): { x: number; z: number } {
  const l = Math.hypot(n.x, n.z);
  return l < 0.5 ? { x: 0, z: 1 } : { x: n.x / l, z: n.z / l };
}

/** Market stall next to a shop tile: position on the outer side, facing the tile. */
export const STALL = { dist: 2.95, hx: 0.95, hy: 0.55, hz: 0.42 };
export function stallPose(n: BoardNode): { x: number; y: number; z: number; yaw: number } {
  const o = tileOutward(n);
  const x = n.x + o.x * STALL.dist, z = n.z + o.z * STALL.dist;
  // local +Z of the stall faces the tile
  return { x, y: terrainHeight(x, z), z, yaw: Math.atan2(-o.x, -o.z) };
}

/** Shortest path (fewest moves) from one tile to another over the directed board graph, incl. both ends. */
export function shortestPath(board: { nodes: BoardNode[] }, from: number, to: number): number[] {
  if (from < 0 || to < 0) return [];
  const prev = new Map<number, number>([[from, -1]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const n of board.nodes[cur].next) {
      if (!prev.has(n)) { prev.set(n, cur); queue.push(n); }
    }
  }
  if (!prev.has(to)) return [];
  const path: number[] = [];
  for (let c = to; c !== -1; c = prev.get(c)!) path.unshift(c);
  return path;
}
