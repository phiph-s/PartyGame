import RAPIER from '@dimforge/rapier3d-compat';
import { BTN_JUMP, BTN_SNEAK, BTN_SPRINT, type InputFrame } from './input.ts';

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
  /** MODE_VEHICLE: hull heading (rad, same convention as yaw); yaw stays free for camera/turret */
  hd: number;
  /** MODE_VEHICLE: vehicle class (VEH_KART / VEH_TANK / VEH_CYCLE), 0 = none */
  vc: number;
  /** MODE_VEHICLE: boost seconds left (set by the minigame server: pads, items; kart mini-turbo) */
  bt: number;
  /** crouching: lower eyes and hit capsule, silent steps (others see it) */
  sneak: boolean;
}

export const MODE_FREE = 0;
export const MODE_LEASHED = 1;
export const MODE_SCRIPTED = 2;
/** spectator: invisible to others, no collision, flies freely (late joiners, eliminated players) */
export const MODE_SPECTATE = 3;
const SPECTATE_SPEED = 14;
/**
 * vehicle: steer with moveX (A/D, stick), throttle/brake with moveY (W/S). The mouse only turns
 * the camera (kart/cycle) or the turret (tank, `yaw`). Collision via the same capsule + KCC.
 * Kart: hold jump while steering at speed = drift; release after a while = mini-turbo.
 * (In vehicle mode `jumpBuffer` holds the drift charge in seconds.)
 */
export const MODE_VEHICLE = 4;
export const VEH_KART = 1;
export const VEH_TANK = 2;
export const VEH_CYCLE = 3;

export interface VehicleParams {
  maxSpeed: number; boostSpeed: number; accel: number; boostAccel: number; reverseMax: number; brake: number; coast: number;
  /** rad/s at full lock */
  steer: number; /** speed at which steering reaches full authority (0 = turn in place) */ steerFull: number;
  /** lateral velocity damping per second (high = on rails, low = slides) */
  grip: number; driftGrip: number; driftSteer: number;
  /** constant forward speed (cycle), 0 = throttle controlled */
  cruise: number;
  hop: number;
  /**
   * Speed lost while the velocity slides sideways (per second, times |sin slip angle|). The grip turns the
   * velocity towards the heading instead of throwing the sideways part away, so a clean corner keeps its
   * speed and only a slide (or a drift) scrubs some off.
   */
  scrub: number;
  /** acceleration at top speed as a fraction of `accel` (the curve falls off linearly from standstill) */
  accelTail: number;
  /** how fast a speed above the top speed (after a boost) eases back down, m/s² */
  overSpeed: number;
  /** steering input smoothing: rad of lock per second towards the stick / key (0 = raw input) */
  steerRate: number; /** back to center */ steerReturn: number;
  /** fraction of the steering left at top speed (stability at speed, full lock when slow) */
  steerAtTop: number;
}
export const VEHICLES: Record<number, VehicleParams> = {
  [VEH_KART]: {
    maxSpeed: 27, boostSpeed: 36, accel: 34, boostAccel: 60, reverseMax: 6, brake: 34, coast: 4, steer: 2.55, steerFull: 6, grip: 11, driftGrip: 4.5, driftSteer: 1.3,
    cruise: 0, hop: 4.5, scrub: 0.3, accelTail: 0.16, overSpeed: 6, steerRate: 7, steerReturn: 11, steerAtTop: 0.82,
  },
  [VEH_TANK]: {
    maxSpeed: 5, boostSpeed: 8, accel: 22, boostAccel: 30, reverseMax: 3.5, brake: 40, coast: 25, steer: 2.2, steerFull: 0, grip: 30, driftGrip: 30, driftSteer: 1,
    cruise: 0, hop: 0, scrub: 0, accelTail: 1, overSpeed: 17, steerRate: 0, steerReturn: 0, steerAtTop: 1,
  },
  [VEH_CYCLE]: {
    maxSpeed: 9.5, boostSpeed: 15.5, accel: 30, boostAccel: 40, reverseMax: 0, brake: 0, coast: 0, steer: 3.3, steerFull: 0, grip: 40, driftGrip: 40, driftSteer: 1,
    cruise: 9.5, hop: 0, scrub: 0, accelTail: 1, overSpeed: 17, steerRate: 0, steerReturn: 0, steerAtTop: 1,
  },
};
/** kart mini-turbo: drift at least `min` s -> `short` s of boost, `long` s after `max` */
export const DRIFT = { min: 0.6, max: 1.5, short: 0.6, long: 1.2, minSpeed: 8 } as const;

/** forward speed of a vehicle (along its heading) */
export function vehicleSpeed(s: CharState) { return s.vx * Math.sin(s.hd) + s.vz * Math.cos(s.hd); }
/** true while a kart is drifting */
export function isDrifting(s: CharState) { return s.mode === MODE_VEHICLE && s.vc === VEH_KART && s.jumpBuffer > 0; }

/*
 * Tuning. Goal: snappy, not floaty.
 * - full speed in ~0.09 s, stop in ~0.06 s
 * - higher gravity when falling than when rising
 * - coyote time + jump buffering so jumps "just work"
 */
export const MOVE = {
  maxSpeed: 10.5,
  walkSpeed: 7,
  sprintSpeed: 10.5,
  sneakSpeed: 3.2,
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
/** how far the eyes sink while sneaking */
export const SNEAK_EYE_DROP = 0.42;
export const eyeHeight = (s: { sneak: boolean }) => EYE_OFFSET - (s.sneak ? SNEAK_EYE_DROP : 0);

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
  // Keep it tiny: the nudge also lifts the capsule off the ground, which shows as camera jitter.
  controller.setNormalNudgeFactor(0.001);
  return { collider, controller };
}

export function newCharState(x: number, y: number, z: number, yaw = 0): CharState {
  return {
    px: x, py: y, pz: z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: false, coyote: 0, jumpBuffer: 0, jumpHeld: false,
    mode: MODE_FREE, ax: 0, ay: 0, az: 0, leash: 0, ky: MOVE.killY, kb: 0, hd: yaw, vc: 0, bt: 0, sneak: false,
  };
}

export function copyCharState(dst: CharState, src: CharState): CharState {
  dst.px = src.px; dst.py = src.py; dst.pz = src.pz;
  dst.vx = src.vx; dst.vy = src.vy; dst.vz = src.vz;
  dst.yaw = src.yaw; dst.pitch = src.pitch;
  dst.grounded = src.grounded; dst.coyote = src.coyote;
  dst.jumpBuffer = src.jumpBuffer; dst.jumpHeld = src.jumpHeld;
  dst.mode = src.mode; dst.ax = src.ax; dst.ay = src.ay; dst.az = src.az; dst.leash = src.leash;
  dst.ky = src.ky; dst.kb = src.kb; dst.hd = src.hd; dst.vc = src.vc; dst.bt = src.bt; dst.sneak = src.sneak;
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
  s.sneak = false;
  if (s.mode === MODE_SCRIPTED) return; // position is driven by the server (board hops)
  if (s.mode === MODE_SPECTATE) { flySpectator(body, s, input, dt); return; }
  if (s.mode === MODE_VEHICLE && VEHICLES[s.vc]) { driveVehicle(body, s, input, dt, respawn); return; }

  // --- horizontal intent, camera-relative ---
  let mx = input.moveX, my = input.moveY;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  const sneaking = (input.buttons & BTN_SNEAK) !== 0;
  s.sneak = sneaking;
  const sprinting = !sneaking && (input.buttons & BTN_SPRINT) !== 0 && my > 0.15;
  const speed = sneaking ? MOVE.sneakSpeed : sprinting ? MOVE.sprintSpeed : MOVE.walkSpeed;
  // forward = (sin, cos), right = (cos, -sin)
  const tx = (sin * my + cos * mx) * speed;
  const tz = (cos * my - sin * mx) * speed;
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
  // On the ground no gravity step is pushed into the floor (snap-to-ground follows drops):
  // pushing down and being nudged back up every tick made the height oscillate.
  desired.x = s.vx * dt; desired.y = s.grounded && s.vy <= 0 ? 0 : s.vy * dt; desired.z = s.vz * dt;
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

const vehHit = new RAPIER.CharacterCollision();
/** rad/s the nose turns along a wall it scrapes */
const VEHICLE_WALL_TURN = 4;

/** One tick of a vehicle (see MODE_VEHICLE). Deterministic like stepCharacter. */
function driveVehicle(body: CharacterBody, s: CharState, input: InputFrame, dt: number, respawn: (s: CharState) => void) {
  const P = VEHICLES[s.vc];
  const rawSteer = Math.max(-1, Math.min(1, input.moveX));
  // smoothed steering (in vehicle mode `coyote` holds the current lock): keys ease in instead of
  // snapping to full lock, so small taps make small corrections
  let steerIn = rawSteer;
  if (P.steerRate > 0) {
    const cur = Math.max(-1, Math.min(1, s.coyote));
    const back = rawSteer === 0 || rawSteer * cur < 0 || Math.abs(rawSteer) < Math.abs(cur);
    const rate = (back ? P.steerReturn : P.steerRate) * dt;
    steerIn = cur + Math.sign(rawSteer - cur) * Math.min(Math.abs(rawSteer - cur), rate);
  }
  s.coyote = steerIn;
  const thr = Math.max(-1, Math.min(1, input.moveY));
  const jumpDown = (input.buttons & BTN_JUMP) !== 0;
  let sin = Math.sin(s.hd), cos = Math.cos(s.hd);
  let fwd = s.vx * sin + s.vz * cos;
  let lat = s.vx * cos - s.vz * sin;
  const boosting = s.bt > 0;
  s.bt = Math.max(0, s.bt - dt);
  const top = boosting ? P.boostSpeed : P.maxSpeed;

  if (s.kb > 0) s.kb = Math.max(0, s.kb - dt);
  else if (s.grounded || s.vc !== VEH_KART) {
    // --- throttle ---
    if (P.cruise > 0) {
      const target = boosting ? P.boostSpeed : P.cruise;
      fwd += Math.sign(target - fwd) * Math.min(Math.abs(target - fwd), (boosting ? P.boostAccel : P.accel) * dt);
    } else if (boosting) {
      fwd = Math.min(top, fwd + P.boostAccel * dt);
    } else if (thr > 0.05) {
      if (fwd < 0) fwd = Math.min(0, fwd + P.brake * dt);
      else if (fwd < top * thr) {
        // smooth curve: strong pull from standstill, easing off towards the top speed (never a hard knee)
        const a = P.accel * Math.max(P.accelTail, 1 - fwd / top);
        fwd = Math.min(top * thr, fwd + a * dt);
      }
    } else if (thr < -0.05) {
      if (fwd > 0) fwd = Math.max(0, fwd - P.brake * dt);
      else fwd = Math.max(-P.reverseMax * -thr, fwd - P.accel * dt);
    } else {
      fwd -= Math.sign(fwd) * Math.min(Math.abs(fwd), P.coast * dt);
    }
    if (fwd > top) fwd = Math.max(top, fwd - P.overSpeed * dt); // after a boost: glide back down
  }

  // --- drift (kart) ---
  let drifting = false;
  if (s.vc === VEH_KART) {
    if (jumpDown && !s.jumpHeld && s.grounded) { s.vy = P.hop; s.grounded = false; }
    drifting = jumpDown && fwd > DRIFT.minSpeed && Math.abs(steerIn) > 0.3;
    if (drifting) s.jumpBuffer += dt * Math.min(1, Math.abs(steerIn) / 0.65);
    else if (s.jumpBuffer > 0) {
      if (s.jumpBuffer >= DRIFT.min && fwd > DRIFT.minSpeed) s.bt = Math.max(s.bt, s.jumpBuffer >= DRIFT.max ? DRIFT.long : DRIFT.short);
      s.jumpBuffer = 0;
    }
  } else s.jumpBuffer = 0;
  s.jumpHeld = jumpDown;

  // --- steering ---
  let authority = P.steerFull > 0 ? Math.min(1, Math.abs(fwd) / P.steerFull) * Math.sign(fwd || 1) : 1;
  if (P.steerAtTop < 1 && fwd > P.steerFull) authority *= 1 - (1 - P.steerAtTop) * Math.min(1, (fwd - P.steerFull) / (P.maxSpeed - P.steerFull));
  const turn = steerIn * P.steer * (drifting ? P.driftSteer : 1) * authority;
  const sin0 = sin, cos0 = cos;
  s.hd += turn * dt;
  if (s.hd > Math.PI) s.hd -= Math.PI * 2; else if (s.hd < -Math.PI) s.hd += Math.PI * 2;
  // grip: velocity follows the new heading, the rest slides off
  sin = Math.sin(s.hd); cos = Math.cos(s.hd);
  const g = drifting ? P.driftGrip : (s.grounded || s.vc !== VEH_KART ? P.grip : 0.5);
  if (P.scrub > 0) {
    // kart: the hull turned, the velocity did not yet -> look at it in the new hull frame
    const vx = sin0 * fwd + cos0 * lat, vz = cos0 * fwd - sin0 * lat;
    fwd = vx * sin + vz * cos;
    lat = vx * cos - vz * sin;
  }
  if (P.scrub > 0 && fwd > 1) {
    // grip turns the velocity towards the heading and keeps its size: clean corners hold their speed,
    // only the sideways slide costs a little (more while drifting, paid back by the mini-turbo)
    const spd = Math.hypot(fwd, lat);
    const slip = Math.atan2(lat, fwd);
    const left = slip * Math.exp(-g * dt);
    const sp = spd * (1 - Math.min(0.2, P.scrub * Math.abs(Math.sin(slip)) * dt));
    fwd = sp * Math.cos(left);
    lat = sp * Math.sin(left);
  } else lat *= Math.exp(-g * dt);
  s.vx = sin * fwd + cos * lat;
  s.vz = cos * fwd - sin * lat;

  // --- gravity ---
  s.vy = Math.max(s.vy - MOVE.gravity * (s.vy > 0 ? 1 : MOVE.fallGravityMult) * dt, -MOVE.maxFallSpeed);

  desired.x = s.vx * dt; desired.y = s.grounded && s.vy <= 0 ? 0 : s.vy * dt; desired.z = s.vz * dt;
  body.controller.computeColliderMovement(body.collider, desired, undefined, CHARACTER_GROUPS);
  const m = body.controller.computedMovement();
  const grounded = body.controller.computedGrounded();
  // Vehicles keep their momentum: only the part of the velocity that goes into a wall is lost.
  // (Taking the velocity from the computed movement like on foot would let the controller's
  // occasional zero-movement ticks on flat ground eat a big chunk of a slowly built-up speed.)
  const nc = body.controller.numComputedCollisions();
  for (let i = 0; i < nc; i++) {
    const c = body.controller.computedCollision(i, vehHit);
    if (!c) continue;
    let nx = c.normal1.x, ny = c.normal1.y, nz = c.normal1.z;
    if (Math.abs(ny) > 0.7) continue; // ground / ceiling
    const hl = Math.hypot(nx, nz);
    if (hl < 1e-4) continue;
    nx /= hl; nz /= hl;
    if (nx * desired.x + nz * desired.z > 0) { nx = -nx; nz = -nz; } // point out of the wall
    // only a real block counts: the controller sometimes reports odd normals on flat ground
    const want = -(desired.x * nx + desired.z * nz), got = -(m.x * nx + m.z * nz);
    if (want <= 1e-5 || got > want * 0.5) continue;
    const into = s.vx * nx + s.vz * nz;
    if (into < 0) { s.vx -= into * nx; s.vz -= into * nz; }
    // arcade wall scrape: the nose is steered along the wall instead of grinding into it
    const hs = Math.sin(s.hd), hc = Math.cos(s.hd);
    const side = hs * nz - hc * nx > 0 ? 1 : -1; // tangent closest to the heading
    const target = Math.atan2(side * nz, -side * nx);
    let diff = target - s.hd;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    if (Math.abs(diff) < Math.PI * 0.45) s.hd += Math.sign(diff) * Math.min(Math.abs(diff), VEHICLE_WALL_TURN * dt);
  }
  if (grounded && s.vy < 0) s.vy = 0;
  else if (s.vy > 0 && m.y < desired.y * 0.5) s.vy = 0;
  s.grounded = grounded;
  if (P.steerRate <= 0) s.coyote = 0;
  s.px += m.x; s.py += m.y; s.pz += m.z;
  if (s.py < s.ky) respawn(s);

  s.px = fr(s.px); s.py = fr(s.py); s.pz = fr(s.pz);
  s.vx = fr(s.vx); s.vy = fr(s.vy); s.vz = fr(s.vz);
  if (s.hd > Math.PI) s.hd -= Math.PI * 2; else if (s.hd < -Math.PI) s.hd += Math.PI * 2;
  s.hd = fr(s.hd); s.bt = fr(s.bt); s.kb = fr(s.kb); s.jumpBuffer = fr(s.jumpBuffer); s.coyote = fr(s.coyote);
  syncBody(body, s);
}
