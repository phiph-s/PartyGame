import type { Mesh, Scene, ShadowGenerator, StandardMaterial } from '@babylonjs/core';
import type { GameEvent } from '@party/shared/game.ts';
import type { Level } from '@party/shared/level.ts';
import type { MapDef } from '@party/shared/maps/index.ts';
import { createDeco } from './deco.ts';
import { createBurgView } from './burg.ts';
import { createWolkenView } from './wolken.ts';
import { createAtollView } from './atoll.ts';

/*
 * Client side of a map's specials: animated visuals on top of the static level meshes
 * (torches, banners, drawbridge, wobbly walkway, waterfall, ...). One view per loaded map;
 * the environment disposes it when the map changes.
 */

export interface MapViewCtx {
  scene: Scene;
  level: Level;
  def: MapDef;
  shadow: ShadowGenerator;
  /** vertex-colored static material of this map (frozen after the view is created) */
  staticMat: StandardMaterial;
  /** props with a `tag`, merged per tag (not frozen: animate them) */
  tagged: Map<string, Mesh>;
  /** terrain + merged props (map point lights should include these) */
  statics: Mesh[];
}

export interface MapView {
  update(dt: number, t: number): void;
  /** closed gates (GameView.blocked); the first call after creation should snap, later ones animate */
  setBlocked(blocked: readonly string[]): void;
  onEvent?(e: GameEvent): void;
  dispose(): void;
}

type Factory = (ctx: MapViewCtx) => Partial<MapView>;
const SPECIFIC: Record<string, Factory> = {
  burg: createBurgView,
  wolken: createWolkenView,
  atoll: createAtollView,
};

/** Generic decorations of the level + the map's own extras. */
export function createMapView(ctx: MapViewCtx): MapView {
  const parts: Partial<MapView>[] = [createDeco(ctx)];
  const f = SPECIFIC[ctx.level.mapId];
  if (f) parts.push(f(ctx));
  return {
    update(dt, t) { for (const p of parts) p.update?.(dt, t); },
    setBlocked(b) { for (const p of parts) p.setBlocked?.(b); },
    onEvent(e) { for (const p of parts) p.onEvent?.(e); },
    dispose() { for (const p of parts) p.dispose?.(); },
  };
}
