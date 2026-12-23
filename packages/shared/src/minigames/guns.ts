import type { ArenaObject } from './types.ts';

/*
 * Shared gun building blocks for the shooter minigames (Teamkampf, Deathmatch, Verräter):
 * weapon stats, head detection, damage falloff, and a ramp helper for arenas.
 * Server rules: server/src/minigames/guns.ts · client visuals: client/src/minigames/guns.ts
 */

/** weapon ids: 0 = rifle, 1 = shotgun, 2 = machine gun (also the slot index: keys 1 / 2 / 3) */
export const W_RIFLE = 0, W_SHOTGUN = 1, W_MG = 2;

export interface WeaponDef {
  /** seconds between shots */
  cooldown: number;
  range: number;
  pellets: number;
  spread: number;
  body: number;
  head: number;
  /** shotgun: damage multiplier at max range (linear falloff from `falloffStart`) */
  falloffStart: number;
  falloffMin: number;
  /** full auto: keeps firing while the button is held (BTN_HOLD) */
  auto?: boolean;
  /** shots per magazine (reserve ammo is unlimited); without it the weapon never runs dry */
  mag?: number;
  /** seconds to reload a magazine */
  reload?: number;
}

export const GUN = {
  /** time to switch weapons */
  switchTime: 0.28,
  /** hit point higher than capsule center + headY = headshot */
  headY: 0.2,
  /** lag compensation never rewinds further than this (seconds) */
  maxRewind: 0.25,
  /** a shot this close to the end of a reload is allowed (input jitter) */
  reloadSlack: 0.09,
} as const;

export const RIFLE: WeaponDef = { cooldown: 0.42, range: 120, pellets: 1, spread: 0, body: 26, head: 45, falloffStart: 999, falloffMin: 1, mag: 8, reload: 1.6 };
export const SHOTGUN: WeaponDef = { cooldown: 0.85, range: 22, pellets: 8, spread: 0.085, body: 12, head: 16, falloffStart: 6, falloffMin: 0.3, mag: 5, reload: 2.0 };

/** full-auto machine gun: 10 shots/s (every 6 ticks), light damage, a bit of spread, falls off at range */
export const MG: WeaponDef = { cooldown: 0.1, range: 70, pellets: 1, spread: 0.028, body: 9, head: 14, falloffStart: 22, falloffMin: 0.5, auto: true, mag: 30, reload: 2.2 };

/** standard loadout: rifle + shotgun + machine gun */
export const stdWeapon = (w: number): WeaponDef => (w === W_SHOTGUN ? SHOTGUN : w === W_MG ? MG : RIFLE);
export const STD_LOADOUT = [W_RIFLE, W_SHOTGUN, W_MG] as const;

/** damage multiplier at distance `dist` */
export function falloff(wd: WeaponDef, dist: number): number {
  if (dist <= wd.falloffStart) return 1;
  return Math.max(wd.falloffMin, 1 - (1 - wd.falloffMin) * (dist - wd.falloffStart) / Math.max(1, wd.range - wd.falloffStart));
}

export const WEAPON_LABEL = ['Gewehr', 'Schrotflinte', 'MG'] as const;

/** controls hint for all gun games */
export const GUN_CONTROLS = 'WASD laufen · Leertaste springen · Klick schießen · Rechtsklick zielen · {R|X} nachladen · 1/2/3 oder Mausrad Waffe wechseln (MG: Klick halten)';

/**
 * Ramp box from bottom (x0,z0 at height y0) to top (x1,z1 at height y1); the top surface lies exactly
 * on that line, the low end reaches a bit into the floor.
 */
export function rampBox(x0: number, z0: number, y0: number, x1: number, z1: number, y1: number, w: number, color: string): ArenaObject {
  const L = Math.hypot(x1 - x0, z1 - z0), h = y1 - y0, a = Math.atan2(h, L);
  const t = 0.3, ext = 0.6;
  const len = Math.hypot(L, h) + ext;
  // horizontal unit from top to bottom
  const ux = (x0 - x1) / L, uz = (z0 - z1) / L;
  const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2;
  // shift center down the slope by ext/2 and below the surface by t/2
  const sh = ext / 2;
  const cx = mx + ux * (Math.cos(a) * sh - Math.sin(a) * t / 2);
  const cz = mz + uz * (Math.cos(a) * sh - Math.sin(a) * t / 2);
  const cy = my - Math.sin(a) * sh - Math.cos(a) * t / 2;
  return { kind: 'box', x: cx, y: cy, z: cz, hx: w / 2, hy: t / 2, hz: len / 2, yaw: Math.atan2(ux, uz), pitch: a, color };
}
