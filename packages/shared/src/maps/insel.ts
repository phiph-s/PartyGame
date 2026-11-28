import { buildTestBoard, stallPose } from '../board.ts';
import type { BoxProp, Level, RockProp, TreeProp } from '../level.ts';
import { buildTerrainMesh, hash2, terrainHeight } from '../terrain.ts';
import type { MapDef } from './types.ts';

/** The original test island: loop around a plaza, risky shortcut, jump tower, pier. */
function build(): Level {
  const board = buildTestBoard();
  const stalls = board.nodes.filter((n) => n.type === 'shop').map((n) => stallPose(n));
  const nearBoard = (x: number, z: number, r: number) => {
    for (const st of stalls) if (Math.hypot(st.x - x, st.z - z) < r * 0.8) return true;
    for (const n of board.nodes) {
      if (Math.hypot(n.x - x, n.z - z) < r) return true;
      for (const m of n.next) {
        const o = board.nodes[m];
        if (Math.hypot((n.x + o.x) / 2 - x, (n.z + o.z) / 2 - z) < r * 0.8) return true;
      }
    }
    return false;
  };
  const boxes: BoxProp[] = [];
  const ground = (x: number, z: number) => terrainHeight(x, z);

  // Spiral jump tower next to the plaza: tests jump height, coyote time, landing.
  const cx = 11, cz = 4;
  const base = ground(cx, cz);
  for (let i = 0; i < 9; i++) {
    const a = i * 0.85;
    const r = 3.2;
    boxes.push({
      x: cx + Math.cos(a) * r, y: base + 0.6 + i * 1.05, z: cz + Math.sin(a) * r,
      hx: 0.9, hy: 0.2, hz: 0.9, yaw: -a, kind: i % 2 ? 'wood' : 'stone',
    });
  }
  boxes.push({ x: cx, y: base + 5, z: cz, hx: 0.6, hy: 5, hz: 0.6, yaw: 0, kind: 'stone' }); // pillar
  boxes.push({ x: cx, y: base + 10.2, z: cz, hx: 1.6, hy: 0.2, hz: 1.6, yaw: 0.4, kind: 'wood' }); // top

  // Crates around the plaza (autostep / jumping onto low obstacles).
  const crates: [number, number, number][] = [[-4, 3, 0.4], [-5, 4.6, 0.2], [-3.2, 5.5, 0.9], [3, -6, 0.6], [-8, -3, 0.1]];
  for (const [x, z, yaw] of crates) {
    boxes.push({ x, y: ground(x, z) + 0.45, z, hx: 0.45, hy: 0.45, hz: 0.45, yaw, kind: 'crate' });
  }
  // A low step (autostep height test) and a wall.
  boxes.push({ x: 0, y: ground(0, -5) + 0.15, z: -5, hx: 2, hy: 0.3, hz: 0.6, yaw: 0, kind: 'stone' });
  boxes.push({ x: -7, y: ground(-7, 6) + 1.2, z: 6, hx: 3, hy: 1.5, hz: 0.4, yaw: 0.7, kind: 'stone' });

  // A pier out over the water.
  for (let i = 0; i < 6; i++) {
    const x = 0, z = -30 - i * 2.2;
    boxes.push({ x, y: 0.55, z, hx: 1.2, hy: 0.12, hz: 1.1, yaw: (hash2(i, 99) - 0.5) * 0.06, kind: 'wood' });
  }

  // Scatter trees and rocks deterministically on grassy land.
  const trees: TreeProp[] = [];
  const rocks: RockProp[] = [];
  for (let i = 0; i < 400 && trees.length < 55; i++) {
    const x = (hash2(i, 1) - 0.5) * 90, z = (hash2(i, 2) - 0.5) * 90;
    const h = ground(x, z);
    if (h < 1.1 || h > 6.5 || Math.hypot(x, z) < 10) continue;
    if (Math.hypot(x - cx, z - cz) < 6) continue;
    if (Math.abs(x) < 3 && z < -18) continue; // keep pier path clear
    if (nearBoard(x, z, 3.2)) continue;
    trees.push({ x, y: h, z, scale: 0.8 + hash2(i, 3) * 0.7, yaw: hash2(i, 4) * 6.28, kind: hash2(i, 5) > 0.45 ? 'pine' : 'round' });
  }
  for (let i = 0; i < 200 && rocks.length < 30; i++) {
    const x = (hash2(i, 11) - 0.5) * 95, z = (hash2(i, 12) - 0.5) * 95;
    const h = ground(x, z);
    if (h < 0.2 || Math.hypot(x, z) < 8 || nearBoard(x, z, 2.5)) continue;
    rocks.push({ x, y: h, z, scale: 0.3 + hash2(i, 13) * 0.9, yaw: hash2(i, 14) * 6.28 });
  }

  return {
    mapId: 'insel', terrain: buildTerrainMesh(), ground, board, boxes, cyls: [], trees, rocks, deco: [],
    spawn: { x: 0, z: 0, r: 3 },
  };
}

export const INSEL: MapDef = {
  id: 'insel',
  name: 'Testinsel',
  description: 'Sonnige Insel mit Rundweg, riskanter Abkürzung über den Platz und Sprungturm.',
  size: 'Mittel',
  players: '2–6',
  build,
  env: {
    skyTop: '#3d8fe8', skyHorizon: '#cfeaff', fog: '#bfe0f7', fogStart: 70, fogEnd: 260,
    sunDir: [-0.45, -1, -0.32], sunColor: '#fff0d2', sunIntensity: 1.55,
    hemiSky: '#d6ecff', hemiGround: '#6e6250', hemiIntensity: 0.62,
    water: { shallow: '#3fd6c8', deep: '#1d5fa8' },
    clouds: true,
    exposure: 1.25, contrast: 1.12, vignette: '#0d1a33',
  },
};
