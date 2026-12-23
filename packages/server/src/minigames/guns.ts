import { INTERP_DELAY_TICKS, TICK_DT } from '@party/shared/constants.ts';
import { BTN_FIRE, BTN_HOLD, BTN_RELOAD, type InputFrame } from '@party/shared/input.ts';
import { coneDir, headLine, rayCharacter, type Vec3 } from '@party/shared/items.ts';
import { eyeHeight, MODE_FREE, MODE_SCRIPTED } from '@party/shared/movement.ts';
import { GUN, falloff, type WeaponDef } from '@party/shared/minigames/guns.ts';
import { W_TURRET } from '@party/shared/minigames/turrets.ts';
import type { MinigameContext } from './types.ts';

/*
 * Shared hitscan gun rules for Teamkampf, Deathmatch and Verräter.
 * - fire = rising edge of BTN_FIRE, cooldown per weapon; weapon switch = view message { w: slot }
 *   (keys 1/2, D-pad), with a short switch delay
 * - magazines (WeaponDef.mag, unlimited reserve): reload = rising edge of BTN_RELOAD, automatically
 *   after the last shot; no shots while reloading, switching weapons cancels it
 * - shots skip the shooter, dead players and whoever `canHit` rejects (teammates), blocked by the
 *   arena; head = hit point higher than capsule center + GUN.headY; per-weapon falloff
 * - bounded lag compensation: shooter at `viewTime(input)`, targets an additional interpolation delay
 *   earlier, all positions interpolated from authoritative history (never beyond GUN.maxRewind)
 * - respawn mode (`respawn` seconds): frozen in place (MODE_SCRIPTED, clients play the death anim),
 *   then teleported to `spawn()` with spawn protection (ends early when you shoot)
 * - no respawn (`respawn: null`): the player stays dead, the game decides (TTT eliminates in onKill)
 * - secret mode (TTT): hit and kill events don't tell everyone who shot; the shooter gets a private
 *   'hm' (hit marker) / 'kc' (kill confirm), the victim a private 'kb' (killed by)
 *
 * Public state fields (merge into the game's setState): hp:{id:hp}, w:{id:weapon}, d:{id:respawnAt},
 * p:{id:protectUntil}, a:{id:[ammo per weapon id, -1 = no magazine]}, rl:{id:reloadDoneAt},
 * and with `stats` k:{id:kills}, x:{id:deaths}
 * Events: { k:'s', id, w, o:[x,y,z], r:[[dx,dy,dz,len],…] } shot (rays for tracers)
 *         { k:'h', by?, v, d, hd, hp, x,y,z } damage (d = 0: blocked by spawn protection)
 *         { k:'k', by?, v, hd, w, p:[x,y,z] } kill · { k:'sp', id } respawn
 *         private: { k:'hm', v, d, hd, x,y,z } · { k:'kc', v, hd } · { k:'kb', by }
 *         private to the one who got hurt: { k:'dmg', d, hd, x,y,z } (x,y,z = where the shot came from)
 */

interface PosState extends Vec3 { sneak: boolean }
interface PastPos extends PosState { t: number }

export interface GunPlayer {
  hp: number;
  max: number;
  weapon: number;
  switchUntil: number;
  lastShot: number;
  /** shots left per weapon id (missing = full magazine) */
  ammo: number[];
  /** reloading the current weapon until this time, 0 = not reloading */
  reloadUntil: number;
  /** respawn mode: dead until this time */
  deadUntil: number;
  /** no-respawn mode: dead for good */
  gone: boolean;
  protectUntil: number;
  kills: number;
  deaths: number;
}

export interface GunRules {
  weapon(w: number): WeaponDef;
  loadout: readonly number[];
  /** seconds until respawn, null = no respawn */
  respawn: number | null;
  /** spawn protection after a respawn */
  protect: number;
  /** play duration (everyone gets unfrozen right before the end) */
  duration: number;
  /** may `by`'s shots hit `v` (default: everyone) */
  canHit?(by: number, v: number): boolean;
  /** may `id` fire right now (default: yes) */
  canFire?(ctx: MinigameContext, id: number): boolean;
  /** respawn point (and yaw) */
  spawn?(ctx: MinigameContext, id: number): { p: Vec3; yaw?: number };
  /** after a kill was counted and announced */
  onKill?(ctx: MinigameContext, victim: number, by: number, head: boolean, w: number, at: Vec3): void;
  /** hide who shot whom (TTT) */
  secret?: boolean;
  /** publish kills/deaths in the state and keep meta scores = kills */
  stats?: boolean;
  /** extra cover: distance at which something movable (turret armor) stops a shot of `by` */
  blocked?(o: Vec3, d: Vec3, max: number, by: number): number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export class Guns {
  readonly ps = new Map<number, GunPlayer>();
  dirty = true;
  private ended = false;
  private fwd: Vec3 = { x: 0, y: 0, z: 0 };
  private cap: Vec3 = { x: 0, y: 0, z: 0 };
  private history = new Map<number, PastPos[]>();

  readonly rules: GunRules;

  constructor(rules: GunRules) {
    this.rules = rules;
  }

  start(ctx: MinigameContext, maxHp: (id: number) => number) {
    this.ps.clear();
    this.ended = false;
    for (const id of ctx.players) {
      const max = maxHp(id);
      this.ps.set(id, {
        hp: max, max, weapon: this.rules.loadout[0], switchUntil: 0, lastShot: -9, ammo: [], reloadUntil: 0, deadUntil: 0, gone: false,
        protectUntil: 0, kills: 0, deaths: 0,
      });
      if (this.rules.stats) ctx.setScore(id, 0);
    }
    this.recordHistory(ctx);
    this.dirty = true;
  }

  private recordHistory(ctx: MinigameContext) {
    for (const id of this.ps.keys()) {
      const c = ctx.char(id);
      if (!c) continue;
      const h = this.history.get(id) ?? [];
      h.push({ t: ctx.time, x: c.px, y: c.py, z: c.pz, sneak: c.sneak });
      while (h.length > 2 && h[0].t < ctx.time - GUN.maxRewind - 0.1) h.shift();
      this.history.set(id, h);
    }
  }

  /** Interpolated authoritative position at a past game time; teleports are not interpolated across. */
  private positionAt(ctx: MinigameContext, id: number, time: number): PosState | null {
    const h = this.history.get(id);
    if (!h?.length) return null;
    if (time <= h[0].t) return h[0];
    for (let i = 1; i < h.length; i++) {
      const b = h[i];
      if (b.t < time) continue;
      const a = h[i - 1];
      const jump = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 4;
      const u = jump || b.t <= a.t ? 1 : Math.max(0, Math.min(1, (time - a.t) / (b.t - a.t)));
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u, sneak: u < 0.5 ? a.sneak : b.sneak };
    }
    return h[h.length - 1];
  }
  /** dead right now (waiting for the respawn, gone for good, or out) */
  isDead(ctx: MinigameContext, id: number): boolean {
    const s = this.ps.get(id);
    return !s || s.gone || s.deadUntil > ctx.time || ctx.isOut(id);
  }

  /** shots left in weapon `w` (-1 = no magazine) */
  ammoOf(s: GunPlayer, w: number): number {
    return s.ammo[w] ?? this.rules.weapon(w).mag ?? -1;
  }

  private refill(s: GunPlayer) {
    s.ammo.length = 0;
    s.reloadUntil = 0;
  }

  /** start reloading the current weapon (not before `from`: the end of a weapon switch) */
  private startReload(s: GunPlayer, from: number) {
    const wd = this.rules.weapon(s.weapon);
    if (!wd.mag || s.reloadUntil > 0 || this.ammoOf(s, s.weapon) >= wd.mag) return;
    s.reloadUntil = Math.max(from, s.switchUntil) + (wd.reload ?? 1.5);
    this.dirty = true;
  }

  private finishReload(s: GunPlayer) {
    delete s.ammo[s.weapon];
    s.reloadUntil = 0;
    this.dirty = true;
  }

  /** public state fields */
  state(ctx: MinigameContext) {
    const hp: Record<number, number> = {}, w: Record<number, number> = {}, d: Record<number, number> = {}, p: Record<number, number> = {};
    const k: Record<number, number> = {}, x: Record<number, number> = {};
    const a: Record<number, number[]> = {}, rl: Record<number, number> = {};
    for (const [id, s] of this.ps) {
      hp[id] = Math.max(0, Math.ceil(s.hp));
      w[id] = s.weapon;
      if (s.deadUntil > ctx.time) d[id] = r3(s.deadUntil);
      if (s.protectUntil > ctx.time) p[id] = r3(s.protectUntil);
      k[id] = s.kills;
      x[id] = s.deaths;
      a[id] = [0, 1, 2].map((n) => (this.rules.loadout.includes(n) ? this.ammoOf(s, n) : -1));
      if (s.reloadUntil > 0) rl[id] = r3(s.reloadUntil);
    }
    return this.rules.stats ? { hp, w, d, p, a, rl, k, x } : { hp, w, d, p, a, rl };
  }

  /** reloads, respawns + protection expiry; call every tick */
  tick(ctx: MinigameContext) {
    const t = ctx.time;
    for (const [id, s] of this.ps) {
      if (s.reloadUntil > 0 && s.reloadUntil <= t) this.finishReload(s);
      if (s.deadUntil > 0 && s.deadUntil <= t && !ctx.isOut(id)) {
        this.refill(s);
        s.deadUntil = 0;
        s.hp = s.max;
        s.protectUntil = t + this.rules.protect;
        const c = ctx.char(id);
        if (c) c.mode = MODE_FREE;
        const sp = this.rules.spawn?.(ctx, id);
        if (sp) ctx.teleport(id, sp.p, sp.yaw);
        ctx.emit({ k: 'sp', id });
        this.dirty = true;
      }
      if (s.protectUntil > 0 && s.protectUntil <= t) { s.protectUntil = 0; this.dirty = true; }
    }
    // last tick: nobody stays frozen
    if (!this.ended && t >= this.rules.duration - 0.05) {
      this.ended = true;
      this.unfreezeAll(ctx);
    }
    this.recordHistory(ctx);
  }

  unfreezeAll(ctx: MinigameContext) {
    for (const [id, s] of this.ps) {
      if (s.deadUntil <= ctx.time) continue;
      const c = ctx.char(id);
      if (c && c.mode === MODE_SCRIPTED) c.mode = MODE_FREE;
    }
  }

  input(ctx: MinigameContext, id: number, f: InputFrame, prev: InputFrame | undefined) {
    const s = this.ps.get(id);
    if (!s || this.isDead(ctx, id)) return;
    const pb = prev?.buttons ?? 0;
    if (f.buttons & BTN_RELOAD && !(pb & BTN_RELOAD)) this.startReload(s, ctx.time);
    const wd = this.rules.weapon(s.weapon);
    // semi-auto: rising edge of the fire pulse; full auto: also every cooldown while held
    const press = !!(f.buttons & BTN_FIRE) && !(pb & BTN_FIRE);
    if (!press && !(wd.auto && f.buttons & (BTN_FIRE | BTN_HOLD))) return;
    const t = ctx.time;
    if (t < s.switchUntil - 0.05) return;
    // the press tolerance covers client/server clock jitter; held auto fire keeps the exact rate
    if (t - s.lastShot < wd.cooldown - (press && !wd.auto ? 0.06 : 0.005)) return;
    if (this.rules.canFire && !this.rules.canFire(ctx, id)) return;
    if (s.reloadUntil > 0) {
      if (s.reloadUntil - t > GUN.reloadSlack) return;
      this.finishReload(s);
    }
    const ammo = this.ammoOf(s, s.weapon);
    if (ammo === 0) { this.startReload(s, t); return; }
    this.fire(ctx, id, s, f);
    if (ammo < 0) return;
    s.ammo[s.weapon] = ammo - 1;
    this.dirty = true;
    if (ammo === 1) this.startReload(s, t);
  }

  /** the weapon is put away (mounting a turret): a running reload is dropped */
  holster(id: number) {
    const s = this.ps.get(id);
    if (!s || s.reloadUntil <= 0) return;
    s.reloadUntil = 0;
    this.dirty = true;
  }

  /** one shot of a mounted gun from the gunner's eyes, with the turret's own stats */
  turretShot(ctx: MinigameContext, id: number, f: InputFrame, wd: WeaponDef) {
    const s = this.ps.get(id);
    if (s && !this.isDead(ctx, id)) this.fire(ctx, id, s, f, wd, W_TURRET);
  }

  /** view message { w: slot }: switch weapons (validated) */
  message(ctx: MinigameContext, id: number, d: unknown): boolean {
    if (!d || typeof d !== 'object') return false;
    const w = (d as { w?: unknown }).w;
    if (typeof w !== 'number' || !Number.isInteger(w)) return false;
    const s = this.ps.get(id);
    if (!s || this.isDead(ctx, id)) return true;
    const lo = this.rules.loadout;
    if (w < 0 || w >= lo.length) return true;
    const weapon = lo[w];
    if (weapon === s.weapon) return true;
    s.weapon = weapon;
    s.switchUntil = ctx.time + GUN.switchTime;
    s.reloadUntil = 0;
    if (this.ammoOf(s, weapon) === 0) this.startReload(s, ctx.time);
    this.dirty = true;
    return true;
  }

  /** kill `victim` (by = killer, or -1 / victim for none) */
  kill(ctx: MinigameContext, victim: number, by: number, head: boolean, w: number) {
    const v = this.ps.get(victim);
    if (!v) return;
    v.hp = 0;
    v.deaths++;
    v.protectUntil = 0;
    v.reloadUntil = 0;
    const c = ctx.char(victim);
    const at = c ? { x: c.px, y: c.py, z: c.pz } : { x: 0, y: 0, z: 0 };
    if (this.rules.respawn !== null) {
      v.deadUntil = ctx.time + this.rules.respawn;
      if (c) { c.mode = MODE_SCRIPTED; c.vx = c.vy = c.vz = 0; }
    } else v.gone = true;
    const k = this.ps.get(by);
    if (k && by !== victim) {
      k.kills++;
      if (this.rules.stats) ctx.setScore(by, k.kills);
    }
    const p = [r3(at.x), r3(at.y), r3(at.z)];
    if (this.rules.secret) {
      ctx.emit({ k: 'k', v: victim, hd: head ? 1 : 0, w, p });
      if (k && by !== victim) {
        ctx.emitTo(by, { k: 'kc', v: victim, hd: head ? 1 : 0 });
        ctx.emitTo(victim, { k: 'kb', by });
      }
    } else ctx.emit({ k: 'k', by, v: victim, hd: head ? 1 : 0, w, p });
    this.dirty = true;
    this.rules.onKill?.(ctx, victim, by, head, w, at);
  }

  /** a player fell off (respawn mode): counts as a death, returns the respawn point */
  fell(ctx: MinigameContext, id: number): Vec3 | null {
    const s = this.ps.get(id);
    if (!s) return ctx.arena.spawns[0];
    if (this.rules.respawn === null) return null;
    if (!this.isDead(ctx, id)) {
      s.deaths++;
      s.hp = s.max;
      this.refill(s);
      s.protectUntil = ctx.time + this.rules.protect;
      this.dirty = true;
    }
    return this.rules.spawn?.(ctx, id).p ?? ctx.arena.spawns[0];
  }

  private fire(ctx: MinigameContext, id: number, s: GunPlayer, f: InputFrame, wd = this.rules.weapon(s.weapon), w = s.weapon) {
    const c = ctx.char(id);
    if (!c) return;
    const { yaw, pitch } = f;
    s.lastShot = ctx.time;
    if (s.protectUntil > ctx.time) { s.protectUntil = 0; this.dirty = true; }
    const cp = Math.cos(pitch), fwd = this.fwd, cap = this.cap;
    fwd.x = Math.sin(yaw) * cp; fwd.y = -Math.sin(pitch); fwd.z = Math.cos(yaw) * cp;
    // Shoot where the shooter was at the input's estimated server tick; targets are rewound by the
    // additional remote interpolation delay. Everything is clamped and comes from server history.
    const rawTime = ctx.viewTime(f);
    const shotTime = Math.max(ctx.time - GUN.maxRewind, Math.min(ctx.time, rawTime));
    const targetTime = Math.max(ctx.time - GUN.maxRewind, shotTime - INTERP_DELAY_TICKS * TICK_DT);
    const sp = this.positionAt(ctx, id, shotTime) ?? { x: c.px, y: c.py, z: c.pz, sneak: c.sneak };
    const o = { x: sp.x, y: sp.y + eyeHeight(sp), z: sp.z };
    const dmg = new Map<number, { d: number; head: boolean; x: number; y: number; z: number }>();
    const rays: number[][] = [];
    for (let i = 0; i < wd.pellets; i++) {
      const d = wd.pellets > 1 || wd.spread > 0 ? coneDir(fwd, wd.spread, ctx.rnd) : fwd;
      let best = Math.min(ctx.blockedDistance(o, d, wd.range), this.rules.blocked?.(o, d, wd.range, id) ?? Infinity), hit = -1;
      for (const vid of this.ps.keys()) {
        if (vid === id || this.isDead(ctx, vid) || (this.rules.canHit && !this.rules.canHit(id, vid))) continue;
        const vc = ctx.char(vid);
        if (!vc) continue;
        const vp = this.positionAt(ctx, vid, targetTime) ?? { x: vc.px, y: vc.py, z: vc.pz, sneak: vc.sneak };
        cap.x = vp.x; cap.y = vp.y; cap.z = vp.z;
        const t = rayCharacter(o, d, cap, vp.sneak);
        if (t >= 0 && t < best) { best = t; hit = vid; }
      }
      rays.push([r3(d.x), r3(d.y), r3(d.z), Math.round(best * 100) / 100]);
      if (hit < 0) continue;
      const vc = ctx.char(hit)!;
      const vp = this.positionAt(ctx, hit, targetTime) ?? { x: vc.px, y: vc.py, z: vc.pz, sneak: vc.sneak };
      const hy = o.y + d.y * best;
      const head = hy > vp.y + headLine(GUN.headY, vp.sneak);
      const amount = (head ? wd.head : wd.body) * falloff(wd, best);
      const e = dmg.get(hit);
      if (e) { e.d += amount; e.head ||= head; }
      else dmg.set(hit, { d: amount, head, x: o.x + d.x * best, y: hy, z: o.z + d.z * best });
    }
    ctx.emit({ k: 's', id, w, o: [r3(o.x), r3(o.y), r3(o.z)], r: rays });
    for (const [vid, e] of dmg) {
      const vs = this.ps.get(vid)!;
      if (this.isDead(ctx, vid)) continue;
      const shielded = vs.protectUntil > ctx.time;
      const d = shielded ? 0 : Math.max(1, Math.min(Math.round(e.d), Math.ceil(vs.hp)));
      if (d > 0) vs.hp -= d;
      const hp = Math.max(0, Math.ceil(vs.hp)), hd = e.head ? 1 : 0, x = r3(e.x), y = r3(e.y), z = r3(e.z);
      if (this.rules.secret) {
        ctx.emit({ k: 'h', v: vid, d, hd, hp, x, y, z });
        ctx.emitTo(id, { k: 'hm', v: vid, d, hd, x, y, z });
      } else ctx.emit({ k: 'h', by: id, v: vid, d, hd, hp, x, y, z });
      // only for the victim: where the shot came from (the spot, not the shooter)
      if (d > 0) ctx.emitTo(vid, { k: 'dmg', d, hd, x: r3(o.x), y: r3(o.y), z: r3(o.z) });
      if (vs.hp <= 0) this.kill(ctx, vid, id, e.head, w);
      this.dirty = true;
    }
  }
}

/** of `opts`, the spawn farthest from the nearest living enemy (`enemy(other)`), with a little jitter */
export function farthestSpawn(ctx: MinigameContext, guns: Guns, opts: readonly Vec3[], enemy: (other: number) => boolean): Vec3 {
  let best = opts[0], bestD = -1;
  for (const o of opts) {
    let dmin = 1e6;
    for (const id of guns.ps.keys()) {
      if (!enemy(id) || guns.isDead(ctx, id)) continue;
      const c = ctx.char(id);
      if (c) dmin = Math.min(dmin, Math.hypot(c.px - o.x, c.py - o.y, c.pz - o.z));
    }
    const score = dmin + ctx.rnd() * 0.5;
    if (score > bestD) { bestD = score; best = o; }
  }
  return best;
}

/** sort by key (higher first) and group ties */
export function groupBy(ids: readonly number[], key: (id: number) => number): number[][] {
  const sorted = [...ids].sort((a, b) => key(b) - key(a));
  const out: number[][] = [];
  for (const id of sorted) {
    const last = out[out.length - 1];
    if (last && key(last[0]) === key(id)) last.push(id); else out.push([id]);
  }
  return out;
}
