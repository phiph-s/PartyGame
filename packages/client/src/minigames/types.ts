import type { Mesh, Scene, ShadowGenerator, Vector3 } from '@babylonjs/core';
import type { Vec3 } from '@party/shared/items.ts';
import type { CharState } from '@party/shared/movement.ts';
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
  /** show the hit X around the crosshair (your own hit), red for head/critical hits */
  hitmarker(head?: boolean): void;
  /**
   * Cooldown ring around the crosshair: call every frame from update() with the remaining
   * fraction (1 = just used, 0 = ready). Not called in a frame = no ring.
   */
  cooldown(remaining: number): void;
  /** aim button held right now: right mouse button or gamepad LT (for scopes / ADS) */
  aiming(): boolean;
  /** call every frame while your view shows its own gun in first person: hides the rig's right hand */
  gunInHand(): void;
  /** send a custom message to the minigame's server logic (MinigameServer.message), e.g. a weapon switch */
  send(d: unknown): void;
  /**
   * Show these entries in the normal hotbar (bottom left, keys 1-4 like the board's item slots),
   * `active` highlighted; null = hide it. Cheap to call every frame (only redraws on change).
   */
  hotbar(slots: { icon: string; name: string }[] | null, active?: number): void;
}

/** A camera a minigame wants instead of first person (top-down, chase cam, ...). */
export interface CameraPose {
  pos: Vec3;
  target: Vec3;
  /** horizontal FOV in radians (default: the normal first-person FOV) */
  fov?: number;
  /** keep the crosshair visible (default false) */
  crosshair?: boolean;
}

/** What the camera hook gets about yourself (predicted, this frame). */
export interface CameraInput {
  /** your capsule center */
  pos: Vec3;
  /** mouse / right stick movement this frame (radians, unclamped; already scaled by sensitivity) */
  dYaw: number; dPitch: number;
  state: CharState;
  /** mouse look */
  yaw: number; pitch: number;
  dt: number;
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
   * 'slot': keys 1-4 / D-pad (index in `slot`); 'cycle': mouse wheel / Q / pad B (`slot` = +1 or -1).
   * Neither is in the input stream: tell the server via ctx.send.
   */
  action?(ctx: MgViewContext, a: 'fire' | 'alt' | 'jump' | 'slot' | 'cycle', slot?: number): void;
  /**
   * Camera override, every frame. Return a pose to film from there (your own figure and vehicle
   * are then drawn, the hands are hidden), `null` for plain first person, `undefined` for the
   * default: first person on foot, a chase cam behind karts/cycles, top-down above tanks.
   */
  camera?(ctx: MgViewContext, me: CameraInput): CameraPose | null | undefined;
  /**
   * Override the look yaw sent to the server this frame (e.g. a top-down game aiming at a virtual
   * mouse cursor on the ground). `undefined` = the normal mouse look. Called before input is sampled.
   */
  aimYaw?(ctx: MgViewContext, me: CameraInput): number | undefined;
  /** extra HUD line (e.g. "Du hast die Bombe!"), '' for none */
  hud?(ctx: MgViewContext): string;
  /** remove everything created in mount */
  dispose?(ctx: MgViewContext): void;
}

export type MinigameViewFactory = () => MinigameView;
