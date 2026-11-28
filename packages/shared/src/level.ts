import RAPIER from '@dimforge/rapier3d-compat';
import { MAX_PLAYERS } from './constants.ts';
import { buildTestBoard, STALL, stallPose, TILE_RADIUS, type BoardDef } from './board.ts';
import { MODE_FREE, newCharState, type CharState } from './movement.ts';
import { buildTerrainMesh, hash2, terrainHeight, type TerrainMesh } from './terrain.ts';

export { terrainHeight, WORLD_SIZE, GRID } from './terrain.ts';
export type { TerrainMesh } from './terrain.ts';

/*
 * Test island. Generated deterministically from code so client (render) and
 * server (collision) agree without an asset pipeline yet. Real maps will come
 * from Blender glTF + board.json; this keeps the same shape: one terrain
 * trimesh + a list of static props.
 */

export type BoxKind = 'wood' | 'stone' | 'crate';
export interface BoxProp { x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw: number; kind: BoxKind }
export interface TreeProp { x: number; y: number; z: number; scale: number; yaw: number; kind: 'pine' | 'round' }
export interface RockProp { x: number; y: number; z: number; scale: number; yaw: number }

export interface Level {
  terrain: TerrainMesh;
  board: BoardDef;
  boxes: BoxProp[];
  trees: TreeProp[];
  rocks: RockProp[];
}

export const TREE_TRUNK_RADIUS = 0.28;
export const TREE_TRUNK_HEIGHT = 1.6;

export function buildLevel(): Level {
  const board = buildTestBoard();
  const stalls = board.nodes.filter((n) => n.type === 'shop').map(stallPose);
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

  return { terrain: buildTerrainMesh(), board, boxes, trees, rocks };
}

let rapierReady: Promise<void> | null = null;
export function initPhysics(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

/** Static world colliders. Same on client and server. */
export function createLevelWorld(level: Level): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // gravity handled by the controller
  world.createCollider(RAPIER.ColliderDesc.trimesh(level.terrain.positions, level.terrain.indices));
  for (const b of level.boxes) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.hx, b.hy, b.hz)
        .setTranslation(b.x, b.y, b.z)
        .setRotation({ x: 0, y: Math.sin(b.yaw / 2), z: 0, w: Math.cos(b.yaw / 2) }),
    );
  }
  for (const t of level.trees) {
    const hh = (TREE_TRUNK_HEIGHT * t.scale) / 2;
    world.createCollider(RAPIER.ColliderDesc.cylinder(hh + 0.5, TREE_TRUNK_RADIUS * t.scale).setTranslation(t.x, t.y + hh - 0.5, t.z));
  }
  for (const n of level.board.nodes) {
    const hh = (n.y - n.baseY) / 2;
    world.createCollider(RAPIER.ColliderDesc.cylinder(hh, TILE_RADIUS).setTranslation(n.x, n.baseY + hh, n.z));
  }
  // market stall counters next to shop tiles (players can't walk through them)
  for (const n of level.board.nodes) {
    if (n.type !== 'shop') continue;
    const st = stallPose(n);
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(STALL.hx, STALL.hy, STALL.hz)
        .setTranslation(st.x, st.y + STALL.hy, st.z)
        .setRotation({ x: 0, y: Math.sin(st.yaw / 2), z: 0, w: Math.cos(st.yaw / 2) }),
    );
  }
  world.step(); // populate the broad phase so scene queries see the statics
  return world;
}

export function spawnPoint(id: number): CharState {
  const a = (id / MAX_PLAYERS) * Math.PI * 2;
  const x = Math.cos(a) * 3, z = Math.sin(a) * 3;
  // face the center
  return newCharState(x, terrainHeight(x, z) + 1.4, z, Math.atan2(-x, -z));
}

export function respawnInto(id: number) {
  return (s: CharState) => {
    if (s.mode !== MODE_FREE) {
      // on the board: back onto your tile
      s.px = s.ax; s.py = s.ay + 1.2; s.pz = s.az;
    } else {
      const p = spawnPoint(id);
      s.px = p.px; s.py = p.py; s.pz = p.pz;
    }
    s.vx = s.vy = s.vz = 0;
    s.grounded = false; s.coyote = 0; s.jumpBuffer = 0;
  };
}
