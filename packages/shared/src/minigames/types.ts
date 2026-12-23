import type { Vec3 } from '../items.ts';

/*
 * Minigame building blocks shared by server (rules, collision) and client (visuals).
 *
 * A minigame consists of three modules with the same id:
 *   shared/src/minigames/<id>.ts  -> MinigameDef: info + deterministic arena (+ optional animation)
 *   server/src/minigames/<id>.ts  -> MinigameServer: the rules (authoritative)
 *   client/src/minigames/<id>.ts  -> MinigameView: extra visuals/sounds/HUD on top of the arena
 * See MINIGAMES.md for the full guide.
 */

export interface MinigameInfo {
  id: string;
  name: string;
  icon: string;
  /** one or two sentences: what's the goal? */
  description: string;
  /** controls line, e.g. "WASD laufen · Leertaste springen · Klick schubsen" */
  controls: string;
  /** play time limit in seconds (the game may end earlier) */
  duration: number;
  /** minimum connected players required for the game to be offered (default 1) */
  minPlayers?: number;
}

/**
 * One arena object: a box or a vertical cylinder. Its index in `ArenaDef.objects` is its id
 * (used to toggle it at runtime, e.g. crumbling floor tiles, and to animate it).
 */
export interface ArenaObject {
  kind: 'box' | 'cyl';
  x: number; y: number; z: number;
  /** box: half extents. cyl: hx = radius, hy = half height (hz ignored) */
  hx: number; hy: number; hz: number;
  /** rotation around Y (radians) */
  yaw?: number;
  /**
   * tilt around the object's own X axis (radians), applied before the yaw: ramps, slopes,
   * banked curves. Positive = the +Z end goes down. Same as Babylon's rotation (x = pitch, y = yaw).
   */
  pitch?: number;
  /** hex color like '#ff5a5f' */
  color: string;
  /** default true: players stand on / bump into it */
  collide?: boolean;
  /** default true */
  visible?: boolean;
  /** cylinder tessellation (low poly look), default 12 */
  tess?: number;
  /** free-form tag for the minigame's own lookup (e.g. 'tile', 'pad:3') */
  tag?: string;
  /** moved every tick by `MinigameDef.animate` (kinematic, e.g. rotating bars) */
  kinematic?: boolean;
}

export interface ArenaDef {
  objects: ArenaObject[];
  /** spawn points, one per player slot order (cycled if fewer) */
  spawns: Vec3[];
  /** where eliminated players wait (should be a platform in `objects`) */
  spectator: Vec3;
  /** players whose capsule center drops below this fell off */
  killY: number;
  /** yaw players face at spawn, default: towards the arena center */
  spawnYaw?: number;
  /** mounted guns (see turrets.ts) */
  turrets?: TurretSpot[];
  /** client draws all static objects as a few merged meshes (big arenas; `setObject` stays unsupported) */
  merge?: boolean;
}

/** A mounted gun: the gunner stands at (x, z) on the floor height y, the gun turns around them. */
export interface TurretSpot {
  x: number; y: number; z: number;
  /** direction the gun points while nobody uses it */
  yaw: number;
}

export interface MinigameDef {
  info: MinigameInfo;
  /** Deterministic: same seed -> same arena on server and every client. */
  buildArena(seed: number): ArenaDef;
  /**
   * Optional: pose of kinematic objects at play time `t` (seconds since GO).
   * Called on the server every tick and on clients every frame with the same t.
   */
  animate?(arena: ArenaDef, t: number, set: (index: number, x: number, y: number, z: number, yaw: number) => void): void;
}

/** Arenas float high above the island: the void below is the "fall off" zone. */
export const ARENA_ORIGIN = { x: 0, y: 70, z: 0 } as const;

/** Deterministic PRNG (mulberry32) for arenas and anything else that must match across machines. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Public, generic minigame status inside the GameView (scores, eliminations, stage). */
export interface MinigameMeta {
  id: string;
  seed: number;
  stage: 'intro' | 'play' | 'results';
  /** server tick when 'play' started (clients derive play time from it) */
  playTick: number;
  /** ms left in the current stage */
  timeLeftMs: number;
  participants: number[];
  scores: Record<number, number>;
  /** eliminated players in order of elimination */
  out: number[];
  /** arena objects currently switched off (no collision, hidden) */
  off: number[];
  /** results stage: groups of tied player ids, best first */
  ranking: number[][];
  /** short status line set by the minigame (e.g. "Runde 3 · Rot!") */
  status: string;
}
