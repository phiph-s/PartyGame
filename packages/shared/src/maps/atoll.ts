import { BoardBuilder, type BoardNode, type TileType } from '../board.ts';
import type { BoxProp, CylProp, DecoProp, Level, RockProp, TreeProp } from '../level.ts';
import { buildTerrainMesh, fbm, hash2, smoothstep } from '../terrain.ts';
import { nearBoard, walkway } from './kit.ts';
import type { MapDef } from './types.ts';

/*
 * "Mini-Atoll": a small ring-shaped island around a lagoon, for 2–3 players.
 *  - short loop on the ring
 *  - shortcut across the lagoon: FLUTSTEG (south bank -> palm islet), flooded by the tide every
 *    third round (gate 'flut'); from the islet a fixed walkway leads to the north bank
 */

export const ATOLL = { gate: 'flut', ringR: 19, deck: 0.62 } as const;

function ringR(x: number, z: number) {
  const a = Math.atan2(z, x);
  return ATOLL.ringR * (1 + 0.05 * Math.sin(a * 3 + 1) + 0.03 * Math.sin(a * 5));
}

function height(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const d = Math.abs(r - ringR(x, z)) / 8.5;
  const land = 1 - smoothstep(0.6, 1.15, d);
  const h = 0.7 + Math.pow(fbm(x * 0.07 + 5, z * 0.07 - 3), 1.4) * 2.6 * (1 - d);
  // palm islet in the middle of the lagoon
  const islet = 1 - smoothstep(4.5, 6.8, Math.hypot(x, z));
  const lagoon = r < ringR(x, z) ? -1.6 : -3.5;
  const base = h * land + lagoon * (1 - land);
  return base * (1 - islet) + 1.0 * islet;
}

const RING_TYPES: TileType[] = ['coins', 'item', 'bad', 'coins', 'heal', 'coins', 'damage', 'item', 'coins', 'bad'];

function build(): Level {
  const boxes: BoxProp[] = [];
  const cyls: CylProp[] = [];
  const deco: DecoProp[] = [];
  // walkways over the lagoon: south bank -> islet (floods), islet -> north bank (fixed)
  walkway(boxes, { x: 0, z: -13.6, y: ATOLL.deck }, { x: 0, z: -5.2, y: ATOLL.deck }, { width: 2.8, gate: ATOLL.gate, tag: 'flut', plank: 1.2 });
  walkway(boxes, { x: 0, z: 5.2, y: ATOLL.deck }, { x: 0, z: 13.6, y: ATOLL.deck }, { width: 2.8, plank: 1.2 });
  for (const z of [-12, -8, 8, 12]) for (const sx of [-1, 1]) cyls.push({ x: sx * 1.5, y: -0.6, z, r: 0.16, hh: 1.3, tess: 5, kind: 'wood', color: '#7a4d27', collide: false });

  const b = new BoardBuilder(height);
  const N = 20;
  const ring: BoardNode[] = [];
  for (let i = 0; i < N; i++) {
    const a = -Math.PI / 2 + (i / N) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a), r = ringR(c, s);
    ring.push(b.add(c * r, s * r, RING_TYPES[i % RING_TYPES.length]));
  }
  b.chain(ring, true);
  const start = ring[17];
  start.type = 'start';
  ring[0].type = 'coins'; // fork towards the Flutsteg
  ring[6].type = 'shop';
  ring[13].type = 'special'; ring[13].special = 'swapper';
  // bank -> (Flutsteg) -> islet with two tiles -> fixed walkway -> north bank
  const bankS = b.add(0, -14.6, 'bad');
  const i1 = b.add(0, -2.6, 'special', { special: 'tripleDice' });
  const i2 = b.add(0, 2.6, 'coins');
  const bankN = b.add(0, 14.6, 'item');
  b.link(ring[0], bankS);
  b.link(bankS, i1);
  b.link(bankS, ring[1]); // flooded: back onto the ring
  b.link(i1, i2);
  b.link(i2, bankN);
  b.link(bankN, ring[10]);
  bankS.out = { x: 1, z: 0 }; bankN.out = { x: -1, z: 0 };
  i1.out = { x: 1, z: 0 }; i2.out = { x: -1, z: 0 };
  // graveyard: sand bar outside the ring (south-west), back onto the ring
  const ga = -Math.PI / 2 + (15.5 / N) * Math.PI * 2, gr = ringR(Math.cos(ga), Math.sin(ga)) + 2.4;
  const grave = b.add(Math.cos(ga) * gr, Math.sin(ga) * gr, 'graveyard');
  b.link(grave, b.nearest(grave.x, grave.z, ring));
  const trophies = ring.filter((n) => n.type === 'coins' && n !== ring[0]);
  const board = b.build(start, grave, trophies, [{ id: ATOLL.gate, from: bankS.id, to: i1.id, name: 'Flutsteg' }]);

  // palms, rocks, a little hut, lanterns
  const trees: TreeProp[] = [];
  const rocks: RockProp[] = [];
  for (let i = 0; i < 500 && trees.length < 26; i++) {
    const a = hash2(i, 51) * Math.PI * 2, rr = ATOLL.ringR + (hash2(i, 52) - 0.5) * 9;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr, h = height(x, z);
    if (h < 0.5 || nearBoard(board, x, z, 3) || trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2.6)) continue;
    trees.push({ x, y: h, z, scale: 0.85 + hash2(i, 53) * 0.45, yaw: a + Math.PI / 2 + (hash2(i, 54) - 0.5), kind: 'palm' });
  }
  trees.push({ x: -2.6, y: height(-2.6, 0.4), z: 0.4, scale: 1.05, yaw: 2.2, kind: 'palm' });
  trees.push({ x: 2.8, y: height(2.8, -0.2), z: -0.2, scale: 0.9, yaw: -0.8, kind: 'palm' });
  for (let i = 0; i < 120 && rocks.length < 16; i++) {
    const a = hash2(i, 61) * Math.PI * 2, rr = ATOLL.ringR + (hash2(i, 62) - 0.5) * 16;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr, h = height(x, z);
    if (h < -1 || nearBoard(board, x, z, 2.4)) continue;
    rocks.push({ x, y: h, z, scale: 0.35 + hash2(i, 63) * 0.7, yaw: a });
  }
  for (const n of [ring[3], ring[8], ring[15]]) {
    const o = n.out!, x = n.x + o.x * 2.4 + o.z * 1.3, z = n.z + o.z * 2.4 - o.x * 1.3;
    deco.push({ kind: 'torchPost', x, y: height(x, z), z, tag: 'light' });
  }
  for (const [x, z] of [[2.2, -16.4], [-2.2, 16.4]] as [number, number][]) deco.push({ kind: 'balloon', x, y: height(x, z), z, c: '#ff7aa8' });
  deco.push({ kind: 'flag', x: -1.2, y: height(-1.2, -0.6) + 3.2, z: -0.6, h: 3.2, s: 1.2, c: '#ffd34d' });

  return {
    mapId: 'atoll', terrain: buildTerrainMesh(height, 76, 64), ground: height, board,
    boxes, cyls, trees, rocks, deco, spawn: { x: ring[17].x * 0.86, z: ring[17].z * 0.86 + 1, r: 1.6 },
  };
}

export const ATOLL_MAP: MapDef = {
  id: 'atoll',
  name: 'Mini-Atoll',
  description: 'Kleines Ringriff mit Lagune – der Flutsteg zur Palmeninsel steht jede dritte Runde unter Wasser.',
  size: 'Klein',
  players: '2–3',
  build,
  env: {
    skyTop: '#1f8ff0', skyHorizon: '#d4f3ff', fog: '#c6ecfa', fogStart: 60, fogEnd: 240,
    sunDir: [-0.3, -1, -0.5], sunColor: '#fff5dd', sunIntensity: 1.6,
    hemiSky: '#d6f2ff', hemiGround: '#8a7a5a', hemiIntensity: 0.64,
    water: { shallow: '#3fe8d6', deep: '#1676b8' },
    clouds: true,
    exposure: 1.25, contrast: 1.1, vignette: '#0d2a40',
    grass: '#9ad65e', grassDark: '#6fae4a', sand: '#f2dfa6',
  },
  onRound(round) {
    return { blocked: round % 3 === 0 ? [ATOLL.gate] : [] };
  },
};
