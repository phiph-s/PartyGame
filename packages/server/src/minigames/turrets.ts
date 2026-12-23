import { TICK_DT } from '@party/shared/constants.ts';
import { BTN_FIRE, BTN_HOLD, BTN_JUMP, type InputFrame } from '@party/shared/input.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { MODE_FREE, MODE_SCRIPTED } from '@party/shared/movement.ts';
import { clampPitch, shieldHit, TURRET, TURRET_WEAPON, turretReach } from '@party/shared/minigames/turrets.ts';
import type { TurretSpot } from '@party/shared/minigames/types.ts';
import type { Guns } from './guns.ts';
import type { MinigameContext } from './types.ts';

/*
 * Rules of the mounted guns. A player near a free turret sends { use: 1 } to take it: they are moved
 * to the gunner spot and held there (MODE_SCRIPTED), their own weapons are off (the game's canFire
 * asks `mounted`), held fire shoots the turret through the shared gun rules until it overheats.
 * { use: 1 } again or a jump leaves; dying or disconnecting frees the turret.
 *
 * State: one [user (-1 = free), yaw, pitch, heat 0..1, overheated 0/1] per turret
 * Events: { k:'tm', i, id } mounted (id -1 = left)
 */

export interface TurretRt {
  readonly spot: TurretSpot;
  user: number;
  yaw: number;
  pitch: number;
  heat: number;
  hot: boolean;
  lastShot: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export class Turrets {
  readonly list: TurretRt[];
  dirty = true;
  private guns: Guns;
  private freeAt = new Map<number, number>();

  constructor(spots: readonly TurretSpot[], guns: Guns) {
    this.guns = guns;
    this.list = spots.map((spot) => ({ spot, user: -1, yaw: spot.yaw, pitch: 0, heat: 0, hot: false, lastShot: -9 }));
  }

  mounted(id: number): number {
    return this.list.findIndex((t) => t.user === id);
  }

  message(ctx: MinigameContext, id: number, d: unknown): boolean {
    if (!d || typeof d !== 'object' || (d as { use?: unknown }).use !== 1) return false;
    const i = this.mounted(id);
    if (i >= 0) this.leave(ctx, i);
    else this.mount(ctx, id);
    return true;
  }

  private mount(ctx: MinigameContext, id: number) {
    const c = ctx.char(id);
    if (!c || c.mode !== MODE_FREE || this.guns.isDead(ctx, id) || (this.freeAt.get(id) ?? 0) > ctx.time) return;
    let best = -1, bestD = Infinity;
    this.list.forEach((t, i) => {
      if (t.user >= 0) return;
      const dist = turretReach(t.spot, { x: c.px, y: c.py, z: c.pz });
      if (dist < bestD) { best = i; bestD = dist; }
    });
    if (best < 0) return;
    const t = this.list[best];
    t.user = id;
    this.guns.holster(id);
    t.yaw = c.yaw;
    t.pitch = clampPitch(c.pitch);
    ctx.teleport(id, { x: t.spot.x, y: t.spot.y + TURRET.standY, z: t.spot.z });
    c.mode = MODE_SCRIPTED;
    c.grounded = true;
    ctx.emit({ k: 'tm', i: best, id });
    this.dirty = true;
  }

  private leave(ctx: MinigameContext, i: number) {
    const t = this.list[i], id = t.user;
    if (id < 0) return;
    t.user = -1;
    this.freeAt.set(id, ctx.time + TURRET.remount);
    const c = ctx.char(id);
    // a dead gunner stays frozen until the respawn; a living one steps back, out of the model
    if (c && c.mode === MODE_SCRIPTED && !this.guns.isDead(ctx, id)) {
      if (Math.hypot(c.px - t.spot.x, c.pz - t.spot.z) <= 0.3) {
        ctx.teleport(id, { x: t.spot.x - Math.sin(t.yaw) * 1.2, y: t.spot.y + TURRET.standY, z: t.spot.z - Math.cos(t.yaw) * 1.2 });
        c.grounded = true;
      }
      c.mode = MODE_FREE;
    }
    ctx.emit({ k: 'tm', i, id: -1 });
    this.dirty = true;
  }

  input(ctx: MinigameContext, id: number, f: InputFrame, prev: InputFrame | undefined) {
    const i = this.mounted(id);
    if (i < 0 || this.guns.isDead(ctx, id)) return;
    if (f.buttons & BTN_JUMP && !((prev?.buttons ?? 0) & BTN_JUMP)) { this.leave(ctx, i); return; }
    const t = this.list[i];
    const pitch = clampPitch(f.pitch);
    if (t.yaw !== f.yaw || t.pitch !== pitch) { t.yaw = f.yaw; t.pitch = pitch; this.dirty = true; }
    if (!(f.buttons & (BTN_FIRE | BTN_HOLD)) || t.hot || ctx.time - t.lastShot < TURRET_WEAPON.cooldown - 0.005) return;
    t.lastShot = ctx.time;
    this.guns.turretShot(ctx, id, pitch === f.pitch ? f : { ...f, pitch }, TURRET_WEAPON);
    t.heat = Math.min(1, t.heat + TURRET.heatPerShot);
    if (t.heat >= 1) t.hot = true;
    this.dirty = true;
  }

  tick(ctx: MinigameContext, duration: number) {
    const over = ctx.time >= duration - 0.05;
    this.list.forEach((t, i) => {
      if (t.user >= 0) {
        const c = ctx.char(t.user);
        // dead, gone, or moved away by the server (respawn teleport)
        if (over || !c || this.guns.isDead(ctx, t.user) || Math.hypot(c.px - t.spot.x, c.pz - t.spot.z) > 0.3) this.leave(ctx, i);
      }
      if (t.heat > 0 && (t.hot || ctx.time - t.lastShot > TURRET.coolDelay)) {
        t.heat = Math.max(0, t.heat - TURRET.cool * TICK_DT);
        if (t.hot && t.heat <= TURRET.resume) t.hot = false;
        this.dirty = true;
      }
    });
  }

  /** distance to the nearest turret armor plate on a shot's way (not the shooter's own turret) */
  shield(o: Vec3, d: Vec3, max: number, by: number): number {
    let best = Infinity;
    for (const t of this.list) if (t.user !== by) best = Math.min(best, shieldHit(t.spot, t.yaw, t.pitch, o, d, max));
    return best;
  }

  state(): number[][] {
    return this.list.map((t) => [t.user, r2(t.yaw), r2(t.pitch), r2(t.heat), t.hot ? 1 : 0]);
  }
}
