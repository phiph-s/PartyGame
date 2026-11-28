import { BoardBuilder, type BoardNode, type TileType } from '../board.ts';
import type { BoxProp, CylProp, DecoProp, Level, TreeProp } from '../level.ts';
import { hash2 } from '../terrain.ts';
import { floatingIsland, nearBoard, surfaceOf, walkway } from './kit.ts';
import type { MapDef } from './types.ts';

/*
 * "Wolkeninseln": floating islands high above a sea of clouds, connected by wooden walkways.
 *  - ring of four islands (loop) + a hub island in the middle (shortcut)
 *  - the WACKELSTEG (hub -> north island) collapses now and then for a round (gate 'steg')
 *  - wind gusts push everyone one tile forward (server, MapDef.onRound)
 *  - waterfall off the north island, drifting rocks and clouds, a windmill on the hub
 */

export const WOLKEN = { gate: 'steg' } as const;

interface Isle { x: number; z: number; y: number; r: number }
const I: Record<'A' | 'B' | 'C' | 'D' | 'M' | 'G', Isle> = {
  A: { x: 0, z: -24, y: 12, r: 9.6 },
  B: { x: 24, z: 0, y: 12.8, r: 9.6 },
  C: { x: 0, z: 24, y: 13.6, r: 10.2 },
  D: { x: -24, z: 0, y: 12.6, r: 9.6 },
  M: { x: 0, z: 0, y: 12.9, r: 8.8 },
  G: { x: -19, z: -19, y: 11, r: 4.9 },
};
const APO = 0.93; // prism apothem factor (9 corners)

/** walkway between two islands, overlapping both rims a little */
function bridge(boxes: BoxProp[], p: Isle, q: Isle, opts: Parameters<typeof walkway>[3] = {}) {
  const dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l;
  const e1 = p.r * APO - 0.9, e2 = l - q.r * APO + 0.9;
  walkway(boxes, { x: p.x + ux * e1, z: p.z + uz * e1, y: p.y + 0.05 }, { x: p.x + ux * e2, z: p.z + uz * e2, y: q.y + 0.05 }, opts);
}

const LEG_TYPES: TileType[][] = [
  ['coins', 'item', 'bad', 'coins', 'heal'], // A -> B
  ['damage', 'coins', 'item', 'coins', 'bad'], // B -> C
  ['coins', 'heal', 'special', 'coins', 'damage'], // C -> D
  ['item', 'coins', 'bad', 'coins', 'start'], // D -> A
];

function build(): Level {
  const boxes: BoxProp[] = [];
  const cyls: CylProp[] = [];
  const deco: DecoProp[] = [];

  for (const [k, s] of Object.entries(I)) floatingIsland(cyls, s.x, s.z, s.y, s.r, k === 'G' ? 7 : 9, hash2(s.x, s.z) * 2, k === 'G' ? '#8fbf78' : '#86d65e');
  // north island: a little hill with the spring of the waterfall
  cyls.push({ x: 4.6, y: I.C.y + 0.35, z: 30, r: 2.6, hh: 0.4, tess: 8, kind: 'grass', color: '#7cc957' });
  cyls.push({ x: 4.9, y: I.C.y + 1.05, z: 30.4, r: 1.5, hh: 0.35, tess: 7, kind: 'rock', color: '#a3a1aa' });

  bridge(boxes, I.A, I.B);
  bridge(boxes, I.B, I.C);
  bridge(boxes, I.C, I.D);
  bridge(boxes, I.D, I.A);
  bridge(boxes, I.A, I.M);
  bridge(boxes, I.M, I.B);
  bridge(boxes, I.M, I.C, { width: 2.8, gate: WOLKEN.gate, tag: 'wobbly', color: '#c99a62', railColor: '#e0b878' });
  bridge(boxes, I.G, I.A, { width: 2.4, color: '#9c8a78' });

  const ground = (x: number, z: number) => surfaceOf(boxes, cyls, x, z);
  const b = new BoardBuilder(ground);
  const at = (p: Isle, q: Isle, d: number): [number, number] => {
    const dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz);
    return [p.x + (dx / l) * d, p.z + (dz / l) * d];
  };
  const ring: Isle[] = [I.A, I.B, I.C, I.D];
  const centers = ring.map((s, i) => b.add(s.x, s.z, i === 1 || i === 3 ? 'shop' : 'coins'));
  const legs: BoardNode[][] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % 4];
    const l = Math.hypot(q.x - p.x, q.z - p.z);
    const e1 = p.r * APO, e2 = l - q.r * APO;
    const ds = [5, e1 + 1.8, (e1 + e2) / 2, e2 - 1.8, l - 5];
    legs.push(ds.map((d, k) => b.add(...at(p, q, d), LEG_TYPES[i][k])));
  });
  const loop: BoardNode[] = [];
  for (let i = 0; i < 4; i++) loop.push(centers[i], ...legs[i]);
  b.chain(loop, true);
  legs[2][2].special = 'thief';
  const start = legs[3][4];

  // shortcut over the hub island
  const An = b.add(0, -19, 'item');
  const AMb = b.add(...at(I.A, I.M, (I.A.r * APO + 24 - I.M.r * APO) / 2), 'damage');
  const Ms = b.add(0, -4.4, 'coins');
  const Mn = b.add(0, 5, 'bad');
  const Me = b.add(4.6, 0.2, 'heal');
  const MBb = b.add((I.M.r * APO + 24 - I.B.r * APO) / 2, 0, 'coins');
  const Bw = b.add(18.8, 0, 'item');
  const Cs = b.add(0, 18.8, 'special', { special: 'trophyWarp' });
  b.link(centers[0], An); b.link(An, AMb); b.link(AMb, Ms);
  b.link(Ms, Mn); b.link(Ms, Me);
  b.link(Mn, Cs); b.link(Mn, Me);
  b.link(Cs, centers[2]);
  b.link(Me, MBb); b.link(MBb, Bw); b.link(Bw, centers[1]);
  for (const n of [An, AMb, Ms, Mn, Me, MBb, Bw, Cs]) n.out = { x: 1, z: 0 };
  Mn.out = { x: -1, z: 0 };

  // graveyard island (south-west), back to the start tile on A
  const grave = b.add(I.G.x, I.G.z, 'graveyard');
  b.link(grave, start);

  const trophies = [...loop, Ms, MBb].filter((n) => n.type === 'coins' && n !== centers[0]);
  const board = b.build(start, grave, trophies, [{ id: WOLKEN.gate, from: Mn.id, to: Cs.id, name: 'Wackelsteg' }]);

  // ---- decoration ----
  // windmill on the hub (sails animate on the client)
  const wx = -4.6, wz = 1.2;
  cyls.push({ x: wx, y: I.M.y + 2.2, z: wz, r: 1.55, rTop: 1.05, hh: 2.2, tess: 8, kind: 'stone', color: '#f1e3c6' });
  cyls.push({ x: wx, y: I.M.y + 5.0, z: wz, r: 1.45, rTop: 0, hh: 0.75, tess: 8, kind: 'roof', color: '#c8553d', collide: false });
  deco.push({ kind: 'windmill', x: wx + 1.25, y: I.M.y + 4.1, z: wz - 0.6, yaw: Math.atan2(1, -0.5), s: 1 });
  // waterfall off the north island, fed by a stream from the hill
  deco.push({ kind: 'stream', x: 4.2, y: I.C.y + 0.03, z: 31, yaw: 0.15, h: 3.4, s: 1.6 });
  deco.push({ kind: 'waterfall', x: 4.6, y: I.C.y + 0.05, z: I.C.z + I.C.r * APO - 0.1, yaw: 0, h: I.C.y + 2, s: 2.2 });
  // drifting rocks (no collision) and lanterns on the walkways
  for (let i = 0; i < 16; i++) {
    const a = hash2(i, 71) * Math.PI * 2, d = 38 + hash2(i, 72) * 34;
    deco.push({ kind: 'floatRock', x: Math.cos(a) * d, y: 4 + hash2(i, 73) * 22, z: Math.sin(a) * d, s: 0.8 + hash2(i, 74) * 2.4, yaw: a });
  }
  for (const [x, z] of [[-3, 8], [6.5, -6], [3.8, -15], [-6, -28.5], [20, 6.5], [27.5, -6], [-5, 21], [-21, 6], [-27, -5.5]] as [number, number][]) {
    deco.push({ kind: 'balloon', x, y: ground(x, z), z, c: hash2(x, z) > 0.5 ? '#ff7aa8' : '#ffd34d' });
  }

  // trees on the islands, off the board
  const trees: TreeProp[] = [];
  for (let i = 0; i < 600 && trees.length < 34; i++) {
    const isl = Object.values(I)[i % 6];
    const a = hash2(i, 81) * Math.PI * 2, d = Math.sqrt(hash2(i, 82)) * isl.r * 0.78;
    const x = isl.x + Math.cos(a) * d, z = isl.z + Math.sin(a) * d;
    if (nearBoard(board, x, z, 2.9) || Math.hypot(x - wx, z - wz) < 3 || Math.hypot(x - 4.6, z - 30) < 3.2) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2.4)) continue;
    const y = ground(x, z);
    if (y < 5) continue;
    trees.push({ x, y, z, scale: 0.7 + hash2(i, 83) * 0.6, yaw: hash2(i, 84) * 6.28, kind: hash2(i, 85) > 0.5 ? 'round' : 'pine' });
  }
  // gravestones get placed by the board view; a lonely dead tree on the graveyard island
  trees.push({ x: I.G.x - 2.6, y: I.G.y, z: I.G.z - 1.4, scale: 0.7, yaw: 1, kind: 'pine' });

  return {
    mapId: 'wolken', terrain: null, ground, board, boxes, cyls, trees, rocks: [], deco,
    spawn: { x: 0, z: -28.6, r: 2 },
  };
}

export const WOLKEN_MAP: MapDef = {
  id: 'wolken',
  name: 'Wolkeninseln',
  description: 'Schwebende Inseln über dem Wolkenmeer – Windböen schieben euch weiter, und der Wackelsteg hält nicht immer.',
  size: 'Mittel',
  players: '2–6',
  build,
  env: {
    skyTop: '#2f8ef0', skyHorizon: '#e4f4ff', fog: '#eaf5ff', fogStart: 80, fogEnd: 300,
    sunDir: [-0.35, -1, 0.4], sunColor: '#fff4dc', sunIntensity: 1.5,
    hemiSky: '#e0f0ff', hemiGround: '#b8c4d6', hemiIntensity: 0.7,
    water: null,
    clouds: false,
    exposure: 1.22, contrast: 1.1, vignette: '#20305a', bloomWeight: 0.3,
  },
  onRound(round, prev, rnd) {
    // the wobbly walkway breaks for one round now and then (never twice in a row)
    const blocked = round > 1 && !prev.includes(WOLKEN.gate) && rnd() < 0.45 ? [WOLKEN.gate] : [];
    return { blocked, wind: round > 1 && rnd() < 0.35 };
  },
};
