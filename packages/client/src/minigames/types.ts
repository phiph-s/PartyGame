import type { AbstractMesh, Camera, Mesh, Scene, ShadowGenerator, TransformNode, Vector3 } from '@babylonjs/core';
import type { AvatarLook } from '@party/shared/avatar.ts';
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
  /** outfit and accessories of a player (for stand-ins like dead bodies) */
  look(id: number): AvatarLook;
  audio: Audio;
  effects: Effects;
  /** show the hit X around the crosshair (your own hit), red for head/critical hits */
  hitmarker(head?: boolean): void;
  /**
   * Controller vibration for this player (0..1 per motor: `strong` = heavy low rumble, `weak` = light buzz).
   * The shared view's ctx rumbles every local player (e.g. an arena-wide quake). No-op on keyboard.
   */
  rumble(strong: number, weak?: number, ms?: number): void;
  /**
   * Cooldown ring around the crosshair: call every frame from update() with the remaining
   * fraction (1 = just used, 0 = ready). Not called in a frame = no ring.
   */
  cooldown(remaining: number): void;
  /** aim button held right now: right mouse button or gamepad LT (for scopes / ADS) */
  aiming(): boolean;
  /** fire button held right now: left mouse button or gamepad RT / RB (full-auto weapons) */
  fireHeld(): boolean;
  /** call every frame while your view shows its own gun in first person: hides the rig's right hand */
  gunInHand(): void;
  /** send a custom message to the minigame's server logic (MinigameServer.message), e.g. a weapon switch */
  send(d: unknown): void;
  /**
   * Show these entries in the normal hotbar (bottom left, keys 1-4 like the board's item slots),
   * `active` highlighted; null = hide it. Cheap to call every frame (only redraws on change).
   */
  hotbar(slots: { icon: string; name: string }[] | null, active?: number): void;
  /**
   * Split-screen: ids of every player on THIS screen (1-4, seat order; [myId] with one player).
   * Shared visuals use it to treat any local player as "me" (no positional sound, no remote figure effects).
   */
  locals(): number[];
  /** is `id` played on this screen (one of the local seats) */
  isLocal(id: number): boolean;
  /**
   * Hide a world mesh (and its child meshes) in the view of the local seat playing `playerId`, e.g. the
   * marker over that player's own head; `hidden = false` shows it again. No-op for remote players.
   * Works by clearing that seat's camera layer bit, so the other seats still see it.
   */
  hideFor(mesh: AbstractMesh | TransformNode, playerId: number, hidden?: boolean): void;
}

/** Local button press in a minigame (see MinigameView.action / SeatView.action). */
export type MgAction = 'fire' | 'alt' | 'jump' | 'slot' | 'cycle' | 'use' | 'reload';

/**
 * Everything one local player's part of a minigame (SeatView) can use. It is a full MgViewContext
 * bound to that player: `myId`, `eye`, `hitmarker`, `cooldown`, `aiming`, `gunInHand`, `send`, `hotbar`
 * act for THIS seat (its camera, its HUD, its connection); scene, effects, audio, meta, ... are shared.
 */
export interface SeatContext extends MgViewContext {
  /** split-screen seat index (0 = primary: keyboard + mouse; 1-3 = extra controllers) */
  seatIndex: number;
  /**
   * This player's HUD container: append DOM here, never to document.body. It is position:fixed over
   * this player's viewport with `container-type: size` (use cqw / cqh instead of vw / vh; px sizes are
   * scaled down automatically in small views). Removed elements: your job in dispose().
   */
  hudRoot: HTMLElement;
  /** this seat's camera (first person, or wherever camera() put it this frame) */
  camera: Camera;
  /** this seat's view: pixel size, aspect, FOV multiplier and viewmodel offset scale of the viewport */
  view(): { w: number; h: number; aspect: number; fovScale: number; vmX: number; vmY: number };
  /**
   * Make `mesh` (and its children) a first-person viewmodel of this seat: parented to this seat's
   * camera, drawn over the world (rendering group 1), visible only in this seat's view.
   * Multiply hip offsets with view().vmX / vmY so it sits in the same screen spot in split views.
   */
  attachViewmodel(mesh: AbstractMesh | TransformNode): void;
  /** world mesh (and its children) visible ONLY in this seat's view (own damage numbers, own aim line, ...) */
  onlyMe(mesh: AbstractMesh | TransformNode): void;
}

/** A camera a minigame wants instead of first person (top-down, chase cam, ...). */
export interface CameraPose {
  pos: Vec3;
  target: Vec3;
  /** horizontal FOV in radians (default: the normal first-person FOV) */
  fov?: number;
  /** keep the crosshair visible (default false) */
  crosshair?: boolean;
  /**
   * Top-down / overview cameras: keep (at least) the vertical extent `fov` has on a 16:9 screen, so
   * very wide split-screen views show more to the sides instead of cutting off top and bottom.
   */
  fitV?: boolean;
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
  /** gun game with reloading: gets 'reload' actions (R / pad X), and pad X doesn't 'fire' */
  reloads?: boolean;
  /**
   * Local button press (edge), for instant feedback like a shot sound or tracer.
   * The server gets the same press through the input stream (BTN_FIRE / BTN_ALT / BTN_JUMP).
   * 'slot': keys 1-4 / D-pad (index in `slot`); 'cycle': mouse wheel / Q / pad B (`slot` = +1 or -1).
   * Neither is in the input stream: tell the server via ctx.send.
   * 'reload': R / pad X, only for views with `reloads` (the server gets BTN_RELOAD).
   */
  action?(ctx: MgViewContext, a: MgAction, slot?: number): void;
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
  /**
   * Split-screen ready views: create the per-player part. The host calls it once per local seat (also for
   * seats that join / leave mid-game) after mount(). When a view has `seat`, the host no longer calls
   * this view's per-player hooks (action, camera, aimYaw, hud) – the SeatViews get them instead, for
   * every seat, and private events go to the seat they were sent to. The SeatView usually closes over the
   * shared view's variables (state, pools) – see MINIGAMES.md "Splitscreen".
   */
  seat?(sctx: SeatContext): SeatView;
}

/** One local player's part of a minigame (own HUD, viewmodel, camera, input). All hooks are optional. */
export interface SeatView {
  /** after the shared view's mount (or when the seat joins mid-game): own HUD into sctx.hudRoot, viewmodels, ... */
  mount?(sctx: SeatContext): void;
  /** custom state from the server, right after the shared view's state() */
  state?(sctx: SeatContext, s: unknown): void;
  /**
   * One-shot events: every public event (after the shared view's event(), `priv` false) plus the private
   * events the server sent to THIS player (ctx.emitTo, `priv` true – they never reach the shared view).
   */
  event?(sctx: SeatContext, e: unknown, priv: boolean): void;
  /** every frame, after the shared view's update */
  update?(sctx: SeatContext, dt: number): void;
  /**
   * this seat's button presses (same meaning as MinigameView.action). 'use' (E / pad X): return true
   * if it did something, otherwise the press also arrives as 'fire'.
   */
  action?(sctx: SeatContext, a: MgAction, slot?: number): boolean | void;
  /** this seat's camera override (same meaning as MinigameView.camera) */
  camera?(sctx: SeatContext, me: CameraInput): CameraPose | null | undefined;
  /** this seat's look-yaw override (same meaning as MinigameView.aimYaw) */
  aimYaw?(sctx: SeatContext, me: CameraInput): number | undefined;
  /** this seat's extra HUD line, '' for none */
  hud?(sctx: SeatContext): string;
  /** remove everything this seat created (also called when the seat leaves mid-game) */
  dispose?(sctx: SeatContext): void;
}

export type MinigameViewFactory = () => MinigameView;
