import RAPIER from '@dimforge/rapier3d-compat';
import { MAX_PLAYERS } from './constants.ts';
import { STALL, stallPose, TILE_RADIUS, type BoardDef } from './board.ts';
import { MODE_FREE, newCharState, type CharState } from './movement.ts';
import type { TerrainMesh } from './terrain.ts';
import { getMap } from './maps/index.ts';

export { terrainHeight, WORLD_SIZE, GRID } from './terrain.ts';
export type { TerrainMesh } from './terrain.ts';

/*
 * A level = the static world of one map (see maps/). Generated deterministically from code so
 * client (render) and server (collision) agree without an asset pipeline: an optional terrain
 * trimesh + static boxes/cylinders/trees/rocks + the board graph. Purely visual extras that a
 * map's client view animates live in `deco`.
 */

export type BoxKind = 'wood' | 'stone' | 'crate' | 'brick' | 'plank' | 'roof' | 'grass' | 'dark' | 'cloth' | 'metal' | 'sand' | 'rock';
export interface BoxProp {
  x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw: number; kind: BoxKind;
  /** hex color override */
  color?: string;
  /** default true */
  collide?: boolean;
  /** default true (false = invisible wall) */
  visible?: boolean;
  /** collider only active while this gate is open (see BoardDef.gates) */
  gate?: string;
  /** tagged props are not merged: the map's client view animates them */
  tag?: string;
}
/** Vertical cylinder / prism / frustum (rTop: 0 = cone). */
export interface CylProp {
  x: number; y: number; z: number;
  r: number; rTop?: number; hh: number; tess?: number; yaw?: number; kind: BoxKind;
  color?: string; collide?: boolean; visible?: boolean; gate?: string; tag?: string;
}
export interface TreeProp { x: number; y: number; z: number; scale: number; yaw: number; kind: 'pine' | 'round' | 'palm' }
export interface RockProp { x: number; y: number; z: number; scale: number; yaw: number }
/** Visual-only map decoration, interpreted by the map's client view (torches, banners, ...). */
export interface DecoProp { kind: string; x: number; y: number; z: number; yaw?: number; s?: number; h?: number; c?: string; tag?: string }

export interface Level {
  mapId: string;
  /** optional ground mesh (collides) */
  terrain: TerrainMesh | null;
  /** analytic height of the terrain (very low where there is none) */
  ground: (x: number, z: number) => number;
  board: BoardDef;
  boxes: BoxProp[];
  cyls: CylProp[];
  trees: TreeProp[];
  rocks: RockProp[];
  deco: DecoProp[];
  /** lobby spawn circle */
  spawn: { x: number; z: number; r: number };
}

export const TREE_TRUNK_RADIUS = 0.28;
export const TREE_TRUNK_HEIGHT = 1.6;
export const NO_GROUND = -50;

/** Build a map's level (default: the test island). Deterministic. */
export function buildLevel(mapId = 'insel'): Level {
  return getMap(mapId).build();
}

/** Highest walkable surface at (x, z) at or below `below` (terrain, box and cylinder tops). */
export function levelSurface(level: Level, x: number, z: number, below = Infinity): number {
  let best = level.terrain ? level.ground(x, z) : NO_GROUND;
  if (best > below) best = NO_GROUND;
  for (const b of level.boxes) {
    if (b.collide === false) continue;
    const top = b.y + b.hy;
    if (top > below || top <= best) continue;
    const dx = x - b.x, dz = z - b.z, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    if (Math.abs(lx) <= b.hx && Math.abs(lz) <= b.hz) best = top;
  }
  for (const cy of level.cyls) {
    if (cy.collide === false) continue;
    const top = cy.y + cy.hh;
    if (top > below || top <= best) continue;
    if (Math.hypot(x - cy.x, z - cy.z) <= (cy.rTop ?? cy.r) * 0.92) best = top;
  }
  return best;
}

let rapierReady: Promise<void> | null = null;
export function initPhysics(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

function yawQuat(yaw: number) { return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }; }

/** Convex frustum with `n` corners, matching Babylon's CreateCylinder(tessellation n). */
function frustumHull(r: number, rTop: number, hh: number, n: number): RAPIER.ColliderDesc {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a), s = -Math.sin(a);
    pts.push(c * r, -hh, s * r);
    if (rTop > 0.01) pts.push(c * rTop, hh, s * rTop);
  }
  if (rTop <= 0.01) pts.push(0, hh, 0);
  return RAPIER.ColliderDesc.convexHull(new Float32Array(pts)) ?? RAPIER.ColliderDesc.cylinder(hh, r);
}

/**
 * The static colliders of a level inside a Rapier world (server room world, client prediction
 * world, dice world). Switching maps = dispose + add the new level's colliders into the same
 * world, so characters/arenas living in that world stay valid.
 */
export class LevelColliders {
  private world: RAPIER.World;
  private all: RAPIER.Collider[] = [];
  private gated: { gate: string; c: RAPIER.Collider }[] = [];
  private blockedKey = '';

  constructor(world: RAPIER.World, level: Level) {
    this.world = world;
    const add = (desc: RAPIER.ColliderDesc, gate?: string) => {
      const c = world.createCollider(desc);
      this.all.push(c);
      if (gate) this.gated.push({ gate, c });
    };
    if (level.terrain) add(RAPIER.ColliderDesc.trimesh(level.terrain.positions, level.terrain.indices));
    for (const b of level.boxes) {
      if (b.collide === false) continue;
      add(RAPIER.ColliderDesc.cuboid(b.hx, b.hy, b.hz).setTranslation(b.x, b.y, b.z).setRotation(yawQuat(b.yaw)), b.gate);
    }
    for (const c of level.cyls) {
      if (c.collide === false) continue;
      add(frustumHull(c.r, c.rTop ?? c.r, c.hh, c.tess ?? 12).setTranslation(c.x, c.y, c.z).setRotation(yawQuat(c.yaw ?? 0)), c.gate);
    }
    for (const t of level.trees) {
      const hh = (TREE_TRUNK_HEIGHT * t.scale) / 2;
      add(RAPIER.ColliderDesc.cylinder(hh + 0.5, TREE_TRUNK_RADIUS * t.scale).setTranslation(t.x, t.y + hh - 0.5, t.z));
    }
    for (const n of level.board.nodes) {
      const hh = (n.y - n.baseY) / 2;
      add(RAPIER.ColliderDesc.cylinder(hh, TILE_RADIUS).setTranslation(n.x, n.baseY + hh, n.z));
    }
    // market stall counters next to shop tiles (players can't walk through them)
    for (const n of level.board.nodes) {
      if (n.type !== 'shop') continue;
      const st = stallPose(n);
      add(RAPIER.ColliderDesc.cuboid(STALL.hx, STALL.hy, STALL.hz).setTranslation(st.x, st.y + STALL.hy, st.z).setRotation(yawQuat(st.yaw)));
    }
    world.step(); // populate the broad phase so scene queries see the statics
  }

  /** Disable colliders whose gate is closed (idempotent). */
  setGates(blocked: readonly string[]) {
    const key = [...blocked].sort().join(',');
    if (key === this.blockedKey) return;
    this.blockedKey = key;
    for (const g of this.gated) g.c.setEnabled(!blocked.includes(g.gate));
    this.world.step();
  }

  dispose() {
    for (const c of this.all) this.world.removeCollider(c, false);
    this.all = [];
    this.gated = [];
    this.world.step();
  }
}

export function addLevelColliders(world: RAPIER.World, level: Level): LevelColliders {
  return new LevelColliders(world, level);
}

/** Static world colliders. Same on client and server. */
export function createLevelWorld(level: Level): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // gravity handled by the controller
  new LevelColliders(world, level);
  return world;
}

/** Lobby spawn of a player slot on this level (capsule center, facing the spawn center). */
export function levelSpawn(level: Level, id: number): CharState {
  const a = (id / MAX_PLAYERS) * Math.PI * 2;
  const { x: cx, z: cz, r } = level.spawn;
  const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
  return newCharState(x, levelSurface(level, x, z, 200) + 1.4, z, Math.atan2(cx - x, cz - z));
}

let defaultLevel: Level | null = null;
/** Spawn on the default map (test island). Prefer `levelSpawn`. */
export function spawnPoint(id: number): CharState {
  defaultLevel ??= buildLevel();
  return levelSpawn(defaultLevel, id);
}

export function respawnInto(id: number, spawn: (id: number) => CharState = spawnPoint) {
  return (s: CharState) => {
    if (s.mode !== MODE_FREE) {
      // on the board: back onto your tile
      s.px = s.ax; s.py = s.ay + 1.2; s.pz = s.az;
    } else {
      const p = spawn(id);
      s.px = p.px; s.py = p.py; s.pz = p.pz;
    }
    s.vx = s.vy = s.vz = 0;
    s.grounded = false; s.coyote = 0; s.jumpBuffer = 0;
  };
}
