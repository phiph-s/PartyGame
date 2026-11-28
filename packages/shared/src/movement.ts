import RAPIER from '@dimforge/rapier3d-compat';
import { BTN_JUMP, type InputFrame } from './input.ts';

/**
 * Full simulation state of one character. Everything that influences the next
 * step lives here, so the client can reset to a server snapshot and replay
 * its pending inputs to arrive at exactly the same result.
 */
export interface CharState {
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  grounded: boolean;
  coyote: number;
  jumpBuffer: number;
  jumpHeld: boolean;
  /** MODE_FREE: roam; MODE_LEASHED: stay within `leash` of the anchor (board); MODE_SCRIPTED: server moves us */
  mode: number;
  ax: number; ay: number; az: number;
  leash: number;
  /** fall below this height -> respawn callback (water on the island, the void below minigame arenas) */
  ky: number;
  /** knockback/stun seconds left: while > 0 the player barely controls their velocity */
  kb: number;
}

export const MODE_FREE = 0;
export const MODE_LEASHED = 1;
export const MODE_SCRIPTED = 2;
/** spectator: invisible to others, no collision, flies freely (late joiners, eliminated players) */
export const MODE_SPECTATE = 3;
const SPECTATE_SPEED = 14;

/*
 * Tuning. Goal: snappy, not floaty.
 * - full speed in ~0.09 s, stop in ~0.06 s
 * - higher gravity when falling than when rising
 * - coyote time + jump buffering so jumps "just work"
 */
export const MOVE = {
  maxSpeed: 7.5,
  groundAccel: 85,
  groundDecel: 120,
  turnBoost: 1.6, // accel multiplier when reversing direction
  airAccel: 32,
  airDecel: 6,
  gravity: 32,
  fallGravityMult: 1.65,
  maxFallSpeed: 40,
  jumpHeight: 1.5,
  jumpCut: 0.45, // vy multiplier when releasing jump early
  coyoteTime: 0.1,
  jumpBufferTime: 0.12,
  killY: -0.6, // capsule center below this = in deep water -> respawn
  knockControl: 5, // accel while knocked back (so a punch actually sends you flying)
} as const;

export const CAPSULE_RADIUS = 0.4;
export const CAPSULE_HALF_HEIGHT = 0.5;
/** Camera height above the capsule center. */
export const EYE_OFFSET = 0.62;

const JUMP_VELOCITY = Math.sqrt(2 * MOVE.gravity * MOVE.jumpHeight);

/** Characters: membership group 2, collide only with group 1 (world). */
export const CHARACTER_GROUPS = (0x0002 << 16) | 0x0001;

export interface CharacterBody {
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
}

export function createCharacterBody(world: RAPIER.World, s: CharState): CharacterBody {
  const collider = world.createCollider(
    RAPIER.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS)
      .setTranslation(s.px, s.py, s.pz)
      .setCollisionGroups(CHARACTER_GROUPS),
  );
  const controller = world.createCharacterController(0.02);
  controller.setUp({ x: 0, y: 1, z: 0 });
  controller.setSlideEnabled(true);
  controller.enableAutostep(0.4, 0.2, false);
  controller.enableSnapToGround(0.3);
  controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
  controller.setMinSlopeSlideAngle((55 * Math.PI) / 180);
  controller.setApplyImpulsesToDynamicBodies(false);
  // Without a small normal nudge the controller sometimes reports zero horizontal movement
  // for a tick while walking on flat ground (speed collapses, then re-accelerates: a stutter).
  // 0.01 removes nearly all of it (measured with scripts/flatbox-check.ts).
  controller.setNormalNudgeFactor(0.01);
  return { collider, controller };
}

export function newCharState(x: number, y: number, z: number, yaw = 0): CharState {
  return {
    px: x, py: y, pz: z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: false, coyote: 0, jumpBuffer: 0, jumpHeld: false,
    mode: MODE_FREE, ax: 0, ay: 0, az: 0, leash: 0, ky: MOVE.killY, kb: 0,
  };
}

export function copyCharState(dst: CharState, src: CharState): CharState {
  dst.px = src.px; dst.py = src.py; dst.pz = src.pz;
  dst.vx = src.vx; dst.vy = src.vy; dst.vz = src.vz;
  dst.yaw = src.yaw; dst.pitch = src.pitch;
  dst.grounded = src.grounded; dst.coyote = src.coyote;
  dst.jumpBuffer = src.jumpBuffer; dst.jumpHeld = src.jumpHeld;
  dst.mode = src.mode; dst.ax = src.ax; dst.ay = src.ay; dst.az = src.az; dst.leash = src.leash;
  dst.ky = src.ky; dst.kb = src.kb;
  return dst;
}

/** Place the collider where the state says (after a reset/reconcile). */
export function syncBody(body: CharacterBody, s: CharState) {
  body.collider.setTranslation({ x: s.px, y: s.py, z: s.pz });
}

const desired = { x: 0, y: 0, z: 0 };
const fr = Math.fround;

/** Free-fly camera for spectators: along the look direction, Space rises, no collision. */
function flySpectator(body: CharacterBody, s: CharState, input: InputFrame, dt: number) {
  let mx = input.moveX, my = input.moveY;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  const cp = Math.cos(s.pitch), sy = Math.sin(s.yaw), cy = Math.cos(s.yaw);
  const up = (input.buttons & BTN_JUMP) !== 0 ? 1 : 0;
  // target velocity, eased in for a smooth camera
  const tx = (sy * cp * my + cy * mx) * SPECTATE_SPEED;
  const ty = (-Math.sin(s.pitch) * my + up) * SPECTATE_SPEED;
  const tz = (cy * cp * my - sy * mx) * SPECTATE_SPEED;
  const k = Math.min(1, dt * 8);
  s.vx += (tx - s.vx) * k; s.vy += (ty - s.vy) * k; s.vz += (tz - s.vz) * k;
  s.px = fr(Math.max(-220, Math.min(220, s.px + s.vx * dt)));
  s.py = fr(Math.max(-5, Math.min(160, s.py + s.vy * dt)));
  s.pz = fr(Math.max(-220, Math.min(220, s.pz + s.vz * dt)));
  s.vx = fr(s.vx); s.vy = fr(s.vy); s.vz = fr(s.vz);
  s.grounded = false; s.coyote = 0; s.jumpBuffer = 0; s.kb = 0;
  s.jumpHeld = (input.buttons & BTN_JUMP) !== 0;
  syncBody(body, s);
}

/** Keep the next position within the leash circle (never pushes outward if already outside). */
function clampToLeash(s: CharState) {
  const nx = s.px + desired.x - s.ax, nz = s.pz + desired.z - s.az;
  const d = Math.hypot(nx, nz);
  if (d <= s.leash) return;
  const allowed = Math.max(s.leash, Math.hypot(s.px - s.ax, s.pz - s.az));
  if (d <= allowed) return;
  const k = allowed / d;
  desired.x = s.ax + nx * k - s.px;
  desired.z = s.az + nz * k - s.pz;
}

/**
 * Advance one character by one fixed tick. Pure function of (state, input,
 * static world): identical on client and server. Mutates `s` in place
 * (no allocations in the hot loop).
 */
export function stepCharacter(
  body: CharacterBody,
  s: CharState,
  input: InputFrame,
  dt: number,
  respawn: (s: CharState) => void,
) {
  s.yaw = input.yaw;
  s.pitch = input.pitch;
  if (s.mode === MODE_SCRIPTED) return; // position is driven by the server (board hops)
  if (s.mode === MODE_SPECTATE) { flySpectator(body, s, input, dt); return; }

  // --- horizontal intent, camera-relative ---
  let mx = input.moveX, my = input.moveY;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  // forward = (sin, cos), right = (cos, -sin)
  const tx = (sin * my + cos * mx) * MOVE.maxSpeed;
  const tz = (cos * my - sin * mx) * MOVE.maxSpeed;
  const hasInput = ml > 0.01;

  let accel: number;
  if (s.kb > 0) { accel = MOVE.knockControl; s.kb = Math.max(0, s.kb - dt); }
  else if (s.grounded) accel = hasInput ? MOVE.groundAccel : MOVE.groundDecel;
  else accel = hasInput ? MOVE.airAccel : MOVE.airDecel;
  if (hasInput && tx * s.vx + tz * s.vz < 0 && s.kb <= 0) accel *= MOVE.turnBoost;

  const dvx = tx - s.vx, dvz = tz - s.vz;
  const dl = Math.hypot(dvx, dvz);
  const maxDelta = accel * dt;
  if (dl <= maxDelta) { s.vx = tx; s.vz = tz; }
  else { s.vx += (dvx / dl) * maxDelta; s.vz += (dvz / dl) * maxDelta; }

  // --- jumping: coyote time + buffer + variable height ---
  const jumpDown = (input.buttons & BTN_JUMP) !== 0;
  s.coyote = s.grounded ? MOVE.coyoteTime : Math.max(0, s.coyote - dt);
  if (jumpDown && !s.jumpHeld) s.jumpBuffer = MOVE.jumpBufferTime;
  else s.jumpBuffer = Math.max(0, s.jumpBuffer - dt);

  if (s.jumpBuffer > 0 && s.coyote > 0) {
    s.vy = JUMP_VELOCITY;
    s.jumpBuffer = 0;
    s.coyote = 0;
    s.grounded = false;
  }
  if (s.jumpHeld && !jumpDown && s.vy > 0) s.vy *= MOVE.jumpCut;
  s.jumpHeld = jumpDown;

  // --- gravity ---
  const g = s.vy > 0 ? MOVE.gravity : MOVE.gravity * MOVE.fallGravityMult;
  s.vy = Math.max(s.vy - g * dt, -MOVE.maxFallSpeed);

  // --- collide & slide ---
  desired.x = s.vx * dt; desired.y = s.vy * dt; desired.z = s.vz * dt;
  if (s.mode === MODE_LEASHED) clampToLeash(s);
  body.controller.computeColliderMovement(body.collider, desired, undefined, CHARACTER_GROUPS);
  const m = body.controller.computedMovement();
  const grounded = body.controller.computedGrounded();

  // Velocity follows what actually happened: no sticking to walls/ceilings.
  s.vx = m.x / dt;
  s.vz = m.z / dt;
  if (grounded && s.vy < 0) s.vy = 0;
  else if (s.vy > 0 && m.y < desired.y * 0.5) s.vy = 0; // bonked head
  s.grounded = grounded;

  s.px += m.x; s.py += m.y; s.pz += m.z;

  if (s.py < s.ky) respawn(s);

  // Canonicalize to f32 so the state round-trips through the wire bit-exactly.
  s.px = fr(s.px); s.py = fr(s.py); s.pz = fr(s.pz);
  s.vx = fr(s.vx); s.vy = fr(s.vy); s.vz = fr(s.vz);
  s.coyote = fr(s.coyote); s.jumpBuffer = fr(s.jumpBuffer); s.kb = fr(s.kb);
  syncBody(body, s);
}
