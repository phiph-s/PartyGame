import type { Mesh, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { Vec3 } from '@party/shared/items.ts';
import type { ArenaDef, MinigameDef, MinigameMeta } from '@party/shared/minigames/types.ts';
import type { Audio } from '../audio.ts';
import type { Figure } from '../figure.ts';
import type { Effects } from '../world/effects.ts';

/** Everything a minigame view can use. The host already builds the arena meshes. */
export interface MgViewContext {
  scene: Scene;
  shadow: ShadowGenerator;
  def: MinigameDef;
  arena: ArenaDef;
  /** one mesh per arena object (same index), null if invisible */
  meshes: (Mesh | null)[];
  myId: number;
  /** current public meta (scores, out, off, status, stage) */
  meta(): MinigameMeta;
  /** seconds since GO, in sync with the server (negative during the intro) */
  playTime(): number;
  /** render position of a player (interpolated / predicted), undefined if unknown */
  posOf(id: number): Vec3 | undefined;
  /** another player's figure (not yours: you are the camera) */
  figure(id: number): Figure | undefined;
  /** first-person camera position and look direction */
  eye(): { pos: Vector3; dir: Vec3 };
  name(id: number): string;
  color(id: number): string;
  audio: Audio;
  effects: Effects;
}

/** Optional client-side behaviour of a minigame. All hooks are optional. */
export interface MinigameView {
  /** create extra meshes (targets, coins, ...) */
  mount?(ctx: MgViewContext): void;
  /** custom state from the server (whatever the server passed to ctx.setState) */
  state?(ctx: MgViewContext, s: unknown): void;
  /** one-shot event from the server (whatever the server passed to ctx.emit) */
  event?(ctx: MgViewContext, e: unknown): void;
  /** every frame */
  update?(ctx: MgViewContext, dt: number): void;
  /**
   * Local button press (edge), for instant feedback like a shot sound or tracer.
   * The server gets the same press through the input stream (BTN_FIRE / BTN_ALT / BTN_JUMP).
   */
  action?(ctx: MgViewContext, a: 'fire' | 'alt' | 'jump'): void;
  /** extra HUD line (e.g. "Du hast die Bombe!"), '' for none */
  hud?(ctx: MgViewContext): string;
  /** remove everything created in mount */
  dispose?(ctx: MgViewContext): void;
}

export type MinigameViewFactory = () => MinigameView;
