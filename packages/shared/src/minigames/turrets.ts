import type { Vec3 } from '../items.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, EYE_OFFSET } from '../movement.ts';
import type { WeaponDef } from './guns.ts';
import type { TurretSpot } from './types.ts';

/*
 * Mounted guns (ArenaDef.turrets): walk up, use (E / pad X), aim and fire while standing behind it,
 * use again or jump to leave. Heat instead of ammo. Server: server/src/minigames/turrets.ts ·
 * client: client/src/minigames/turrets.ts
 */

/** weapon id of turret shots in the gun events ('s' and 'k') */
export const W_TURRET = 3;

export const TURRET = {
  /** reach of "use", horizontal / vertical distance of the player from the gunner spot */
  useDist: 2.6,
  useHeight: 1.3,
  /** capsule center of the gunner above the floor */
  standY: CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS,
  /** heat per shot (1 = overheated); cooling per second after `coolDelay` without firing */
  heatPerShot: 0.034,
  coolDelay: 0.35,
  cool: 0.45,
  /** an overheated gun fires again once it cooled down to this */
  resume: 0.25,
  /** pitch limits (positive = down) */
  pitchMin: -1.0,
  pitchMax: 0.9,
  /** after leaving, this long until the same player can mount again */
  remount: 0.4,
} as const;

export const TURRET_WEAPON: WeaponDef = {
  cooldown: 0.083, range: 140, pellets: 1, spread: 0.013, body: 11, head: 16, falloffStart: 40, falloffMin: 0.6, auto: true,
};

/** the armor plate in front of the gunner, in the turret's frame (x = right, y = above floor, z = forward) */
export const SHIELD = { z: 0.95, halfW: 0.64, y0: 0.55, y1: 1.28, slotW: 0.15, slotY: 0.93 } as const;
/** looking down slides the plate down so it never covers the aim */
export const shieldDrop = (pitch: number) => Math.min(0.5, Math.max(0, pitch) * 0.9);

export const MUZZLE_Z = 1.3;
export const clampPitch = (p: number) => Math.max(TURRET.pitchMin, Math.min(TURRET.pitchMax, p));

/**
 * Barrel pivot above the floor (y) and ahead of the gunner (z). It swings around the gunner's eyes,
 * so the gun looks the same in first person wherever it points.
 */
export function gunPivot(pitch: number): { y: number; z: number } {
  const s = Math.sin(pitch), c = Math.cos(pitch);
  return { y: TURRET.standY + EYE_OFFSET - 0.36 * c - 0.85 * s, z: 0.85 * c - 0.36 * s };
}

/** horizontal distance if a player with capsule center p can use the turret, else Infinity */
export function turretReach(t: TurretSpot, p: Vec3): number {
  if (Math.abs(p.y - (t.y + TURRET.standY)) > TURRET.useHeight) return Infinity;
  const d = Math.hypot(p.x - t.x, p.z - t.z);
  return d <= TURRET.useDist ? d : Infinity;
}

/** world position of the muzzle for an aim direction (for tracers and flashes) */
export function turretMuzzle(t: TurretSpot, yaw: number, pitch: number): Vec3 {
  const p = clampPitch(pitch), pivot = gunPivot(p), z = pivot.z + MUZZLE_Z * Math.cos(p);
  return { x: t.x + Math.sin(yaw) * z, y: t.y + pivot.y - MUZZLE_Z * Math.sin(p), z: t.z + Math.cos(yaw) * z };
}

/** distance at which the ray o + d*t hits the turret's armor plate (turned to yaw / pitch), or Infinity */
export function shieldHit(t: TurretSpot, yaw: number, pitch: number, o: Vec3, d: Vec3, max: number): number {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const dz = d.x * s + d.z * c;
  if (Math.abs(dz) < 1e-6) return Infinity;
  const rx = o.x - t.x, rz = o.z - t.z;
  const u = (SHIELD.z - (rx * s + rz * c)) / dz;
  if (u <= 0 || u >= max) return Infinity;
  const x = rx * c - rz * s + u * (d.x * c - d.z * s);
  const drop = shieldDrop(pitch), y = o.y + d.y * u - t.y + drop;
  if (Math.abs(x) > SHIELD.halfW || y < SHIELD.y0 || y > SHIELD.y1) return Infinity;
  if (Math.abs(x) < SHIELD.slotW && y > SHIELD.slotY) return Infinity;
  return u;
}
