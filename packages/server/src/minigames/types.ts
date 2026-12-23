import type { InputFrame } from '@party/shared/input.ts';
import type { Vec3 } from '@party/shared/items.ts';
import type { CharState } from '@party/shared/movement.ts';
import type { ArenaDef } from '@party/shared/minigames/types.ts';

/**
 * What a minigame's server logic can do. Everything is authoritative here; clients only
 * see the results through the GameView (scores/out/off/status), `setState` (custom data,
 * sent ~10x per second) and `emit` (one-shot events for effects/sounds).
 */
export interface MinigameContext {
  /** participating player ids */
  readonly players: readonly number[];
  readonly arena: ArenaDef;
  /** seconds since GO */
  readonly time: number;
  /** Client-estimated time of an input frame (untrusted; clamp before using for lag compensation). */
  viewTime(f: InputFrame): number;
  /** deterministic per-game random in [0,1) */
  rnd(): number;

  char(id: number): CharState | undefined;
  isOut(id: number): boolean;
  alive(): number[];

  // --- scoring / results ---
  addScore(id: number, delta: number): void;
  setScore(id: number, value: number): void;
  score(id: number): number;
  /** Eliminate a player: moved to the spectator spot, order is remembered for the ranking. */
  eliminate(id: number): void;
  /** Short status text shown to everyone (e.g. "Runde 3 · Rot!"). */
  setStatus(text: string): void;

  // --- world ---
  /** switch an arena object off/on (collision + visibility) */
  setObject(index: number, on: boolean): void;
  isObjectOn(index: number): boolean;
  teleport(id: number, p: Vec3, yaw?: number): void;
  /** synchronize the physics collider after directly changing a character's position */
  sync(id: number): void;
  /** push a player: adds velocity and takes away control for `stun` seconds */
  knockback(id: number, vx: number, vy: number, vz: number, stun?: number): void;
  /**
   * Put a player into a vehicle (VEH_KART / VEH_TANK / VEH_CYCLE from movement.ts) facing `heading`
   * (default: current yaw), or back on foot with kind 0. Call in start() (players are frozen before).
   */
  vehicle(id: number, kind: number, heading?: number): void;
  /** give a vehicle boost for `seconds` (boost pads, pickups) */
  boost(id: number, seconds: number): void;
  /** hit-scan from o along unit d: first player (not `exclude`) before world geometry */
  raycastPlayers(o: Vec3, d: Vec3, maxDist: number, exclude?: number): { id: number; dist: number } | null;
  /** distance until static/arena geometry blocks the ray */
  blockedDistance(o: Vec3, d: Vec3, maxDist: number): number;

  // --- networking ---
  /** custom public state for the client view (any JSON), sent ~10x per second when it changed */
  setState(state: unknown): void;
  /** one-shot event for the client view (any JSON), delivered as soon as possible */
  emit(event: unknown): void;
  /** a one-shot event for one player only (secret info: roles, private hints); arrives in the view's event() */
  emitTo(id: number, e: unknown): void;
}

export type RankingMode = 'score' | 'survival' | 'custom';

export interface MinigameServer {
  /**
   * How the default ranking works:
   *  - 'score': higher score is better (ties share a place)
   *  - 'survival': still alive at the end beats eliminated; later eliminated beats earlier
   *  - 'custom': implement `ranking()`
   */
  readonly rankingMode: RankingMode;
  /** GO! Players stand on their spawns and can move. */
  start(ctx: MinigameContext): void;
  /** every server tick (60 Hz) while playing */
  tick(ctx: MinigameContext, dt: number): void;
  /** each processed player input (60 Hz per player); `prev` = the input before, for edges */
  input?(ctx: MinigameContext, id: number, f: InputFrame, prev: InputFrame | undefined): void;
  /**
   * a custom message from a player's view (`ctx.send(d)` on the client), e.g. weapon switch on 1/2.
   * Untrusted input: validate everything.
   */
  message?(ctx: MinigameContext, id: number, d: unknown): void;
  /** a player fell below the arena's killY. Default: eliminate. Return a point to respawn there instead. */
  fell?(ctx: MinigameContext, id: number): Vec3 | null;
  /** end early (default: time limit, or for 'survival' when <= 1 player is left) */
  done?(ctx: MinigameContext): boolean;
  /** 'custom' ranking: groups of tied ids, best first */
  ranking?(ctx: MinigameContext): number[][];
}

export type MinigameServerFactory = () => MinigameServer;
