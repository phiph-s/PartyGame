import { BoardBuilder, type BoardNode, type TileType } from '../board.ts';
import type { BoxProp, CylProp, DecoProp, Level, RockProp, TreeProp } from '../level.ts';
import { buildTerrainMesh, fbm, hash2, smoothstep } from '../terrain.ts';
import { cottage, nearBoard } from './kit.ts';
import type { MapDef } from './types.ts';

/*
 * "Burg": a castle on a hill inside a moat, on a big island at dusk.
 *  - outer loop on the meadow around the moat (long way)
 *  - shortcut: over the DRAWBRIDGE (south gate) through the courtyard and out over the
 *    north bridge. The drawbridge is raised every other two rounds (gate 'zugbruecke').
 *  - CANNON tile on the east side: fires you over the walls into the courtyard.
 */

export const BURG = {
  plateau: 3.2,
  bank: 3.0,
  wallR: 16,
  moatR: 21,
  deckTop: 3.36,
  /** drawbridge: hinge at the gate (z = hingeZ), deck reaches out to z = tipZ */
  hingeZ: -16.7,
  tipZ: -24.6,
  bridgeHalfW: 1.9,
  /** cannon tile position and where it fires to */
  gate: 'zugbruecke',
} as const;

const SIZE = 172, GRID = 100;

function height(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const ang = Math.atan2(z, x);
  const coast = 62 * (1 + 0.07 * Math.sin(ang * 3 + 0.5) + 0.05 * Math.sin(ang * 5 + 2));
  const d = r / coast;
  const land = 1 - smoothstep(0.82, 1.02, d);
  const hills = fbm(x * 0.04 + 3, z * 0.04 + 7);
  const meadow = 1.3 + Math.pow(hills, 1.5) * 5.5 * (1 - d * 0.55);
  const inner = BURG.plateau + 3.4 * smoothstep(7.5, 3, r);
  const outer = BURG.bank + (meadow - BURG.bank) * smoothstep(24.5, 33, r);
  let h = r < BURG.moatR ? inner : outer;
  // moat: deep core 19.4..22.6, sloped banks
  const m = 1 - smoothstep(0, 1.5, Math.abs(r - BURG.moatR) - 1.6);
  h = h + (-2.6 - h) * m;
  return h * land - 4 * (1 - land);
}

const LOOP_TYPES: TileType[] = ['coins', 'item', 'coins', 'bad', 'heal', 'coins', 'damage', 'coins', 'item', 'bad', 'coins', 'damage'];

function buildBoard() {
  const b = new BoardBuilder(height);
  // outer loop, counter-clockwise from the south fork
  const N = 36, rx = 33, rz = 31;
  const loop: BoardNode[] = [];
  for (let i = 0; i < N; i++) {
    const a = -Math.PI / 2 + (i / N) * Math.PI * 2;
    loop.push(b.add(Math.cos(a) * rx, Math.sin(a) * rz, LOOP_TYPES[i % LOOP_TYPES.length]));
  }
  b.chain(loop, true);
  const start = loop[34];
  start.type = 'start';
  loop[0].type = 'coins'; // the fork in front of the drawbridge
  loop[24].type = 'shop';
  loop[14].type = 'special'; loop[14].special = 'meteor';
  const cannon = loop[9];

  // shortcut: bank -> (drawbridge) -> courtyard -> north bridge -> bank
  const bankS = b.add(0, -26.6, 'bad');
  const court = b.path([[0, -13.4], [-8, -9.2], [-11.4, 0], [-8, 9.2], [0, 13.4]], 8,
    ['coins', 'damage', 'shop', 'item', 'coins', 'heal', 'special', 'coins']);
  court[6].special = 'swapper';
  const bankN = b.add(0, 26.6, 'item');
  b.link(loop[0], bankS);
  b.link(bankS, court[0]);
  b.link(bankS, loop[1]); // drawbridge up: back onto the loop
  b.chain(court);
  b.link(court[7], bankN);
  b.link(bankN, loop[18]);
  // cannon: fires over the walls onto the west side of the courtyard
  cannon.type = 'cannon';
  cannon.cannon = court[3].id;
  cannon.out = { x: 1, z: 0 };

  // graveyard by the old chapel (south-west), back onto the loop
  const grave = b.add(-31, -25.5, 'graveyard');
  b.link(grave, b.nearest(-31, -25.5, loop));

  // trophy only on the outer loop: with the drawbridge up the courtyard is reachable by cannon only
  const trophies = loop.filter((n) => n.type === 'coins' && n !== loop[0]);
  return b.build(start, grave, trophies, [{ id: BURG.gate, from: bankS.id, to: court[0].id, name: 'Zugbrücke' }]);
}

function build(): Level {
  const board = buildBoard();
  const boxes: BoxProp[] = [];
  const cyls: CylProp[] = [];
  const deco: DecoProp[] = [];
  const P = BURG.plateau;
  const wallC = '#b7b0a3', wallD = '#9a9387', roof = '#c8453c', roofB = '#3f5fa8';

  // ---- curtain wall: octagon with gaps for the south gate and the north postern ----
  const apo = BURG.wallR, side = 2 * apo * Math.tan(Math.PI / 8);
  const wallBottom = 1.6, wallTop = P + 4.4;
  for (let k = 0; k < 8; k++) {
    const th = -Math.PI / 2 + k * (Math.PI / 4);
    const cx = Math.cos(th) * apo, cz = Math.sin(th) * apo;
    const yaw = -th - Math.PI / 2;
    const tx = -Math.sin(th), tz = Math.cos(th); // tangent
    const pieces: [number, number][] = k === 0 || k === 4 ? [[-side / 2, -2.4], [2.4, side / 2]] : [[-side / 2, side / 2]];
    for (const [s0, s1] of pieces) {
      const mid = (s0 + s1) / 2, hx = (s1 - s0) / 2;
      const x = cx + tx * mid, z = cz + tz * mid;
      boxes.push({ x, y: (wallBottom + wallTop) / 2, z, hx, hy: (wallTop - wallBottom) / 2, hz: 0.6, yaw, kind: 'stone', color: wallC });
      // wall walk + merlons
      boxes.push({ x, y: wallTop + 0.06, z, hx: hx + 0.05, hy: 0.08, hz: 0.75, yaw, kind: 'stone', color: wallD, collide: false });
      const nm = Math.max(1, Math.floor(hx * 2 / 1.3));
      for (let i = 0; i < nm; i++) {
        const s = s0 + (i + 0.5) * ((s1 - s0) / nm);
        for (const off of [-0.5, 0.5]) {
          const ox = Math.cos(th) * off, oz = Math.sin(th) * off;
          boxes.push({ x: cx + tx * s + ox, y: wallTop + 0.45, z: cz + tz * s + oz, hx: 0.32, hy: 0.36, hz: 0.14, yaw, kind: 'stone', color: wallC, collide: false });
        }
      }
      // banners on the outer face
      if (hx > 3) deco.push({ kind: 'banner', x: x + Math.cos(th) * 0.66, y: wallTop - 0.2, z: z + Math.sin(th) * 0.66, yaw: Math.atan2(Math.cos(th), Math.sin(th)), h: 3.2, s: 1.3, c: k % 2 ? '#d63a4a' : '#3f5fa8' });
    }
    // corner towers
    const va = th + Math.PI / 8, vr = apo / Math.cos(Math.PI / 8);
    const vx = Math.cos(va) * vr, vz = Math.sin(va) * vr;
    const tTop = P + 7.2 + (k % 2) * 1.2;
    cyls.push({ x: vx, y: (tTop - 1) / 2, z: vz, r: 2.1, hh: (tTop + 1) / 2, tess: 10, kind: 'stone', color: wallC });
    cyls.push({ x: vx, y: tTop + 0.25, z: vz, r: 2.35, hh: 0.25, tess: 10, kind: 'stone', color: wallD, collide: false });
    cyls.push({ x: vx, y: tTop + 1.9, z: vz, r: 2.5, rTop: 0, hh: 1.4, tess: 10, kind: 'roof', color: k % 2 ? roofB : roof, collide: false });
    deco.push({ kind: 'flag', x: vx, y: tTop + 3.3, z: vz, h: 1.6, s: 1.1, c: k % 2 ? '#ffd34d' : '#d63a4a' });
  }

  // ---- gatehouse (south) ----
  for (const sx of [-1, 1]) {
    cyls.push({ x: sx * 3.7, y: 5.2, z: -16.4, r: 1.65, hh: 5.4, tess: 8, kind: 'stone', color: wallD });
    cyls.push({ x: sx * 3.7, y: 12.1, z: -16.4, r: 1.9, rTop: 0, hh: 1.5, tess: 8, kind: 'roof', color: roof, collide: false });
    deco.push({ kind: 'torch', x: sx * 2.35, y: P + 2.6, z: -17.35, yaw: Math.PI, tag: 'light' });
    deco.push({ kind: 'banner', x: sx * 3.7, y: 9.6, z: -18.1, yaw: Math.PI, h: 4, s: 1.2, c: '#d63a4a' });
  }
  boxes.push({ x: 0, y: P + 4.15, z: -16.4, hx: 2.5, hy: 0.45, hz: 0.9, yaw: 0, kind: 'stone', color: wallC }); // lintel above the passage
  for (let i = -2; i <= 2; i++) boxes.push({ x: i * 1.0, y: P + 4.95, z: -16.95, hx: 0.3, hy: 0.35, hz: 0.14, yaw: 0, kind: 'stone', color: wallC, collide: false });
  boxes.push({ x: 0, y: P + 4.25, z: -17.25, hx: 2.2, hy: 0.12, hz: 0.12, yaw: 0, kind: 'metal', collide: false }); // portcullis bar
  for (let i = -3; i <= 3; i++) boxes.push({ x: i * 0.6, y: P + 4.6, z: -17.3, hx: 0.05, hy: 0.42, hz: 0.05, yaw: 0, kind: 'metal', collide: false });
  // drawbridge deck (animated on the client; its collider is off while raised)
  const deckLen = BURG.hingeZ - BURG.tipZ;
  boxes.push({
    x: 0, y: BURG.deckTop - 0.14, z: (BURG.hingeZ + BURG.tipZ) / 2, hx: BURG.bridgeHalfW, hy: 0.14, hz: deckLen / 2, yaw: 0,
    kind: 'plank', gate: BURG.gate, tag: 'drawbridge',
  });
  // abutment on the outer bank
  boxes.push({ x: 0, y: BURG.bank - 0.4, z: BURG.tipZ - 0.9, hx: 2.3, hy: 0.5, hz: 1.2, yaw: 0, kind: 'stone', color: wallD });
  for (const sx of [-1, 1]) {
    cyls.push({ x: sx * 2.6, y: BURG.bank + 0.6, z: BURG.tipZ - 0.9, r: 0.35, hh: 1.1, tess: 6, kind: 'stone', color: wallD });
    deco.push({ kind: 'torch', x: sx * 2.6, y: BURG.bank + 1.9, z: BURG.tipZ - 0.9, tag: 'light' });
  }

  // ---- postern (north): fixed stone bridge ----
  boxes.push({ x: 0, y: P + 4.15, z: 16.4, hx: 2.5, hy: 0.45, hz: 0.9, yaw: 0, kind: 'stone', color: wallC });
  for (const sx of [-1, 1]) {
    cyls.push({ x: sx * 3.4, y: 5.0, z: 16.4, r: 1.4, hh: 5.2, tess: 8, kind: 'stone', color: wallD });
    cyls.push({ x: sx * 3.4, y: 11.5, z: 16.4, r: 1.65, rTop: 0, hh: 1.3, tess: 8, kind: 'roof', color: roofB, collide: false });
  }
  boxes.push({ x: 0, y: BURG.deckTop - 0.25, z: 20.6, hx: 1.7, hy: 0.25, hz: 4.1, yaw: 0, kind: 'stone', color: '#a39c90' });
  for (const sx of [-1, 1]) boxes.push({ x: sx * 1.78, y: BURG.deckTop + 0.35, z: 20.6, hx: 0.16, hy: 0.38, hz: 4.1, yaw: 0, kind: 'stone', color: wallD });
  for (const z of [17.8, 23.4]) cyls.push({ x: 0, y: -1.2, z, r: 0.9, hh: 4.3, tess: 6, kind: 'stone', color: wallD }); // piers
  deco.push({ kind: 'torch', x: 2.1, y: P + 2.6, z: 17.3, tag: 'light' });

  // ---- keep on the hill ----
  const kb = 4.8;
  boxes.push({ x: 0, y: kb + 4.2, z: 0, hx: 3.1, hy: 4.6, hz: 3.1, yaw: 0, kind: 'stone', color: '#c4bdb0' });
  boxes.push({ x: 0, y: kb + 8.9, z: 0, hx: 3.35, hy: 0.15, hz: 3.35, yaw: 0, kind: 'stone', color: wallD, collide: false });
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    if (i > 0 && i < 3 && j > 0 && j < 3) continue;
    boxes.push({ x: -2.7 + i * 1.8, y: kb + 9.45, z: -2.7 + j * 1.8, hx: 0.34, hy: 0.4, hz: 0.34, yaw: 0, kind: 'stone', color: '#c4bdb0', collide: false });
  }
  cyls.push({ x: 1.4, y: kb + 11.2, z: 1.4, r: 1.5, hh: 2.6, tess: 8, kind: 'stone', color: '#c4bdb0', collide: false });
  cyls.push({ x: 1.4, y: kb + 15.2, z: 1.4, r: 1.85, rTop: 0, hh: 1.5, tess: 8, kind: 'roof', color: roof, collide: false });
  deco.push({ kind: 'flag', x: 1.4, y: kb + 17.2, z: 1.4, h: 2, s: 1.4, c: '#ffd34d' });
  boxes.push({ x: 0, y: kb + 1.2, z: -3.15, hx: 0.9, hy: 1.3, hz: 0.06, yaw: 0, kind: 'wood', color: '#6b4426', collide: false }); // door
  for (const sx of [-1, 1]) deco.push({ kind: 'torch', x: sx * 1.4, y: kb + 2.6, z: -3.3, yaw: Math.PI, tag: sx > 0 ? 'light' : undefined });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    deco.push({ kind: 'banner', x: Math.cos(a) * 3.2, y: kb + 8.4, z: Math.sin(a) * 3.2, yaw: Math.atan2(Math.cos(a), Math.sin(a)), h: 4.2, s: 1.4, c: i % 2 ? '#3f5fa8' : '#d63a4a' });
  }

  // ---- courtyard props (east half, the board runs through the west half) ----
  cyls.push({ x: 8.5, y: P + 0.35, z: 6.5, r: 1.1, hh: 0.55, tess: 8, kind: 'stone', color: '#9a9387' }); // well
  cyls.push({ x: 8.5, y: P + 0.5, z: 6.5, r: 0.85, hh: 0.45, tess: 8, kind: 'dark', collide: false });
  for (const sx of [-1, 1]) boxes.push({ x: 8.5 + sx * 0.95, y: P + 1.5, z: 6.5, hx: 0.08, hy: 0.7, hz: 0.08, yaw: 0, kind: 'wood', collide: false });
  boxes.push({ x: 8.5, y: P + 2.25, z: 6.5, hx: 1.25, hy: 0.06, hz: 0.9, yaw: 0, kind: 'roof', color: roof, collide: false });
  const crates: [number, number, number][] = [[10.5, -5.5, 0.3], [11.3, -4.4, 0.9], [10.4, -4.2, 0.1], [6.2, -9.8, 0.5]];
  for (const [x, z, yaw] of crates) boxes.push({ x, y: P + 0.45, z, hx: 0.45, hy: 0.45, hz: 0.45, yaw, kind: 'crate' });
  // hay bales and a weapon rack
  for (const [x, z] of [[11.8, 1.5], [12.3, 3.1]]) cyls.push({ x, y: P + 0.45, z, r: 0.6, hh: 0.45, tess: 8, kind: 'sand', color: '#e3c26a' });

  // torches along the courtyard path
  for (const [x, z] of [[-13.6, -5], [-13.6, 5], [-4, -13.8], [-4, 13.8]]) deco.push({ kind: 'torchPost', x, y: P, z });
  deco.push({ kind: 'torchPost', x: 13, y: P, z: -1.5, tag: 'light' });

  // ---- outside: cannon, chapel, cottages, torch posts ----
  const cannonTile = board.nodes.find((n) => n.type === 'cannon')!;
  const target = board.nodes[cannonTile.cannon!];
  deco.push({ kind: 'cannon', x: cannonTile.x + 2.3, y: height(cannonTile.x + 2.3, cannonTile.z), z: cannonTile.z, yaw: Math.atan2(target.x - cannonTile.x, target.z - cannonTile.z) });
  const grave = board.nodes[board.graveyard];
  // chapel next to the graveyard
  const chx = grave.x - 3.6, chz = grave.z - 3.2, chy = height(chx, chz);
  boxes.push({ x: chx, y: chy + 1.6, z: chz, hx: 1.6, hy: 2, hz: 2.4, yaw: 0.6, kind: 'stone', color: '#a8a39a' });
  cyls.push({ x: chx, y: chy + 4.5, z: chz, r: 2.6, rTop: 0, hh: 0.95, tess: 4, yaw: 0.6 + Math.PI / 4, kind: 'roof', color: '#5b4a6e', collide: false });
  boxes.push({ x: chx, y: chy + 6.2, z: chz, hx: 0.08, hy: 0.6, hz: 0.08, yaw: 0.6, kind: 'wood', collide: false });
  boxes.push({ x: chx, y: chy + 6.4, z: chz, hx: 0.35, hy: 0.08, hz: 0.08, yaw: 0.6, kind: 'wood', collide: false });
  const huts: [number, number, number][] = [[44, -14, 2.2], [47, 2, 1.7], [42, 16, 1.2], [-46, 8, -1.4], [-41, 24, -0.8], [18, 44, 3.1], [-14, -45, 0.2]];
  for (const [x, z, yaw] of huts) cottage(boxes, cyls, x, height(x, z), z, yaw, 1, '#f1e3c6', hash2(x, z) > 0.5 ? '#c8553d' : '#5d7fb8');
  for (let i = 0; i < board.nodes.length; i++) {
    const n = board.nodes[i];
    if (Math.hypot(n.x, n.z) < 29 || i % 4 !== 1 || n.type === 'cannon') continue;
    const o = n.out ?? { x: 0, z: 1 };
    const x = n.x + o.x * 2.1 + o.z * 1.2, z = n.z + o.z * 2.1 - o.x * 1.2;
    deco.push({ kind: 'torchPost', x, y: height(x, z), z, tag: i === 13 || i === 29 ? 'light' : undefined });
  }

  // ---- trees and rocks on the meadow ----
  const trees: TreeProp[] = [];
  const rocks: RockProp[] = [];
  const clear = (x: number, z: number, r: number) => {
    if (nearBoard(board, x, z, r)) return false;
    for (const [hx, hz] of huts) if (Math.hypot(hx - x, hz - z) < 4.5) return false;
    if (Math.hypot(x - chx, z - chz) < 4.5) return false;
    return true;
  };
  for (let i = 0; i < 900 && trees.length < 80; i++) {
    const x = (hash2(i, 21) - 0.5) * 120, z = (hash2(i, 22) - 0.5) * 120;
    const h = height(x, z), r = Math.hypot(x, z);
    if (h < 1.1 || r < 27 || !clear(x, z, 3.4)) continue;
    trees.push({ x, y: h, z, scale: 0.8 + hash2(i, 23) * 0.8, yaw: hash2(i, 24) * 6.28, kind: hash2(i, 25) > 0.35 ? 'pine' : 'round' });
  }
  for (let i = 0; i < 300 && rocks.length < 30; i++) {
    const x = (hash2(i, 31) - 0.5) * 125, z = (hash2(i, 32) - 0.5) * 125;
    const h = height(x, z), r = Math.hypot(x, z);
    if (h < 0.2 || r < 25 || !clear(x, z, 2.6)) continue;
    rocks.push({ x, y: h, z, scale: 0.3 + hash2(i, 33) * 1.0, yaw: hash2(i, 34) * 6.28 });
  }
  // a few reeds/rocks in the moat
  for (let i = 0; i < 10; i++) {
    const a = hash2(i, 41) * Math.PI * 2, r = BURG.moatR + (hash2(i, 42) - 0.5) * 3;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 4) continue;
    rocks.push({ x, y: height(x, z), z, scale: 0.4 + hash2(i, 43) * 0.5, yaw: a });
  }

  return {
    mapId: 'burg', terrain: buildTerrainMesh(height, SIZE, GRID), ground: height, board,
    boxes, cyls, trees, rocks, deco, spawn: { x: 9.5, z: -1, r: 2.2 },
  };
}

export const BURG_MAP: MapDef = {
  id: 'burg',
  name: 'Burg',
  description: 'Eine Burg im Abendrot: Zugbrücke als Abkürzung durch den Burghof und eine Kanone, die dich über die Mauern schießt.',
  size: 'Groß',
  players: '4–8',
  build,
  env: {
    skyTop: '#2c3a78', skyHorizon: '#f6a46a', fog: '#c98d7a', fogStart: 70, fogEnd: 250,
    sunDir: [0.78, -0.38, 0.42], sunColor: '#ffb27a', sunIntensity: 1.3,
    hemiSky: '#9aa6de', hemiGround: '#5a4a40', hemiIntensity: 0.52,
    water: { shallow: '#4fb3a8', deep: '#22457a' },
    clouds: true,
    exposure: 1.18, contrast: 1.14, vignette: '#1a0f2e', bloomWeight: 0.36,
    grass: '#86b852', grassDark: '#557f3e',
  },
  paint(x, z, h) {
    const r = Math.hypot(x, z);
    if (r < 8 && h > BURG.plateau + 0.3) return hash2(Math.floor(x * 3), Math.floor(z * 3)) > 0.5 ? '#6f9a45' : '#64903f';
    if (r < 16.2 && r > 7.2 && h > BURG.plateau - 0.3 && h < BURG.plateau + 0.4) return hash2(Math.floor(x * 2), Math.floor(z * 2)) > 0.5 ? '#cdb68b' : '#c4ab7f';
    return undefined;
  },
  onRound(round) {
    // open for two rounds, raised for two rounds, ...
    return { blocked: Math.floor((round - 1) / 2) % 2 === 1 ? [BURG.gate] : [] };
  },
};
