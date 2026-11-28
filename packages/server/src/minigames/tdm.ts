import { BTN_ALT, BTN_FIRE } from '@party/shared/input.ts';
import { coneDir, rayCapsule, type Vec3 } from '@party/shared/items.ts';
import { EYE_OFFSET, MODE_FREE, MODE_SCRIPTED } from '@party/shared/movement.ts';
import {
  TDM, TDM_MODE_NAME, TEAM_NAME, tdm, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmTeamSpawns, tdmWeapon,
  type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Teamkampf: hitscan team deathmatch.
 * - teams by participant index (tdmTeamOf), smaller team gets more HP (tdmMaxHp)
 * - fire = rising edge of BTN_FIRE, cooldown per weapon; BTN_ALT edge switches weapons (normal mode)
 * - shots pass through teammates and dead players, blocked by the arena (own ray loop, like
 *   ctx.raycastPlayers but with filters); head = hit point higher than capsule center + 0.2
 * - death: frozen in place (MODE_SCRIPTED, figure plays its death anim on clients) for 2 s, then
 *   respawn on the own base at the spot farthest from enemies, with 1.6 s spawn protection
 *   (ends early when you shoot)
 * - first team to tdmTarget kills wins, otherwise most kills after the time
 *
 * Public state: { s:[red,blue], hp:{id:hp}, w:{id:weapon}, d:{id:respawnAt}, p:{id:protectUntil}, k:{id:kills}, x:{id:deaths} }
 * Events: { k:'s', id, w, o:[x,y,z], r:[[dx,dy,dz,len],…] } shot (rays for tracers)
 *         { k:'h', by, v, d, hd, hp, x,y,z } damage (d = 0: blocked by spawn protection)
 *         { k:'k', by, v, hd, w } kill · { k:'sp', id } respawn
 */
interface P {
  team: number;
  hp: number;
  max: number;
  weapon: number;
  switchUntil: number;
  lastShot: number;
  deadUntil: number;
  protectUntil: number;
  kills: number;
  deaths: number;
}

export function createTdm(): MinigameServer {
  const ps = new Map<number, P>();
  const teamScore = [0, 0];
  let mode: TdmMode = 'normal';
  let target = 10;
  let dirty = true;
  let ended = false;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const fwd: Vec3 = { x: 0, y: 0, z: 0 };
  const cap: Vec3 = { x: 0, y: 0, z: 0 };

  const publish = (ctx: MinigameContext) => {
    if (!dirty) return;
    dirty = false;
    const hp: Record<number, number> = {}, w: Record<number, number> = {}, d: Record<number, number> = {}, p: Record<number, number> = {};
    const k: Record<number, number> = {}, x: Record<number, number> = {};
    for (const [id, s] of ps) {
      hp[id] = Math.max(0, Math.ceil(s.hp));
      w[id] = s.weapon;
      if (s.deadUntil > ctx.time) d[id] = r3(s.deadUntil);
      if (s.protectUntil > ctx.time) p[id] = r3(s.protectUntil);
      k[id] = s.kills;
      x[id] = s.deaths;
    }
    ctx.setState({ s: teamScore, hp, w, d, p, k, x });
  };

  const status = (ctx: MinigameContext) => {
    ctx.setStatus(`${TDM_MODE_NAME[mode]} · ${TEAM_NAME[0]} ${teamScore[0]} : ${teamScore[1]} ${TEAM_NAME[1]} · Ziel ${target}`);
  };

  const isDead = (ctx: MinigameContext, s: P) => s.deadUntil > ctx.time;

  /** spawn point of a team farthest away from living enemies */
  const pickSpawn = (ctx: MinigameContext, team: number) => {
    const opts = tdmTeamSpawns(team);
    let best = opts[0], bestD = -1;
    for (const o of opts) {
      let dmin = Infinity;
      for (const [id, s] of ps) {
        if (s.team === team || ctx.isOut(id) || isDead(ctx, s)) continue;
        const c = ctx.char(id);
        if (c) dmin = Math.min(dmin, Math.hypot(c.px - o.x, c.pz - o.z));
      }
      const score = dmin + ctx.rnd() * 0.5;
      if (score > bestD) { bestD = score; best = o; }
    }
    return best;
  };

  const kill = (ctx: MinigameContext, victim: number, by: number, head: boolean, w: number) => {
    const v = ps.get(victim)!;
    v.hp = 0;
    v.deaths++;
    v.deadUntil = ctx.time + TDM.respawn;
    v.protectUntil = 0;
    const c = ctx.char(victim);
    if (c) { c.mode = MODE_SCRIPTED; c.vx = c.vy = c.vz = 0; }
    const k = ps.get(by);
    if (k && by !== victim) {
      k.kills++;
      teamScore[k.team]++;
      ctx.setScore(by, k.kills);
    }
    ctx.emit({ k: 'k', by, v: victim, hd: head ? 1 : 0, w });
    status(ctx);
    dirty = true;
  };

  const fire = (ctx: MinigameContext, id: number, s: P, yaw: number, pitch: number) => {
    const c = ctx.char(id);
    if (!c) return;
    const wd = tdmWeapon(mode, s.weapon);
    s.lastShot = ctx.time;
    if (s.protectUntil > ctx.time) { s.protectUntil = 0; dirty = true; }
    const cp = Math.cos(pitch);
    fwd.x = Math.sin(yaw) * cp; fwd.y = -Math.sin(pitch); fwd.z = Math.cos(yaw) * cp;
    const o = { x: c.px, y: c.py + EYE_OFFSET, z: c.pz };
    const dmg = new Map<number, { d: number; head: boolean; x: number; y: number; z: number }>();
    const rays: number[][] = [];
    for (let i = 0; i < wd.pellets; i++) {
      const d = wd.pellets > 1 ? coneDir(fwd, wd.spread, ctx.rnd) : fwd;
      let best = ctx.blockedDistance(o, d, wd.range), hit = -1;
      for (const [vid, vs] of ps) {
        if (vid === id || vs.team === s.team || ctx.isOut(vid) || isDead(ctx, vs)) continue;
        const vc = ctx.char(vid);
        if (!vc) continue;
        cap.x = vc.px; cap.y = vc.py; cap.z = vc.pz;
        const t = rayCapsule(o, d, cap);
        if (t >= 0 && t < best) { best = t; hit = vid; }
      }
      rays.push([r3(d.x), r3(d.y), r3(d.z), Math.round(best * 100) / 100]);
      if (hit < 0) continue;
      const vc = ctx.char(hit)!;
      const hy = o.y + d.y * best;
      const head = hy > vc.py + TDM.headY;
      const fall = best <= wd.falloffStart ? 1
        : Math.max(wd.falloffMin, 1 - (1 - wd.falloffMin) * (best - wd.falloffStart) / Math.max(1, wd.range - wd.falloffStart));
      const amount = (head ? wd.head : wd.body) * fall;
      const e = dmg.get(hit);
      if (e) { e.d += amount; e.head ||= head; }
      else dmg.set(hit, { d: amount, head, x: o.x + d.x * best, y: hy, z: o.z + d.z * best });
    }
    ctx.emit({ k: 's', id, w: s.weapon, o: [r3(o.x), r3(o.y), r3(o.z)], r: rays });
    for (const [vid, e] of dmg) {
      const vs = ps.get(vid)!;
      const shielded = vs.protectUntil > ctx.time;
      const d = shielded ? 0 : Math.max(1, Math.min(Math.round(e.d), Math.ceil(vs.hp)));
      if (d > 0) vs.hp -= d;
      ctx.emit({ k: 'h', by: id, v: vid, d, hd: e.head ? 1 : 0, hp: Math.max(0, Math.ceil(vs.hp)), x: r3(e.x), y: r3(e.y), z: r3(e.z) });
      if (vs.hp <= 0) kill(ctx, vid, id, e.head, s.weapon);
      dirty = true;
    }
  };

  const reviveAll = (ctx: MinigameContext) => {
    for (const [id, s] of ps) {
      if (!isDead(ctx, s)) continue;
      const c = ctx.char(id);
      if (c && c.mode === MODE_SCRIPTED) c.mode = MODE_FREE;
    }
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      mode = tdmModeOf(ctx.arena);
      target = tdmTarget(ctx.players);
      teamScore[0] = teamScore[1] = 0;
      ps.clear();
      ended = false;
      const loadout = tdmLoadout(mode);
      for (const id of ctx.players) {
        const team = tdmTeamOf(ctx.players, id);
        const max = tdmMaxHp(ctx.players, team);
        ps.set(id, { team, hp: max, max, weapon: loadout[0], switchUntil: 0, lastShot: -9, deadUntil: 0, protectUntil: 0, kills: 0, deaths: 0 });
        ctx.setScore(id, 0);
      }
      dirty = true;
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      for (const [id, s] of ps) {
        if (s.deadUntil > 0 && s.deadUntil <= t && !ctx.isOut(id)) {
          s.deadUntil = 0;
          s.hp = s.max;
          s.protectUntil = t + TDM.protect;
          const c = ctx.char(id);
          if (c) c.mode = MODE_FREE;
          const sp = pickSpawn(ctx, s.team);
          ctx.teleport(id, sp, s.team === 0 ? Math.PI / 2 : -Math.PI / 2);
          ctx.emit({ k: 'sp', id });
          dirty = true;
        }
        if (s.protectUntil > 0 && s.protectUntil <= t) { s.protectUntil = 0; dirty = true; }
      }
      // last tick: nobody stays frozen
      if (!ended && t >= tdm.info.duration - 0.05) { ended = true; reviveAll(ctx); }
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      const s = ps.get(id);
      if (!s || ctx.isOut(id) || isDead(ctx, s)) return;
      const t = ctx.time;
      const pb = prev?.buttons ?? 0;
      if (f.buttons & BTN_ALT && !(pb & BTN_ALT)) {
        const lo = tdmLoadout(mode);
        if (lo.length > 1) {
          s.weapon = lo[(lo.indexOf(s.weapon) + 1) % lo.length];
          s.switchUntil = t + TDM.switchTime;
          dirty = true;
        }
      }
      if (f.buttons & BTN_FIRE && !(pb & BTN_FIRE)) {
        if (t < s.switchUntil - 0.05) return;
        const cd = tdmWeapon(mode, s.weapon).cooldown;
        if (t - s.lastShot < cd - 0.06) return;
        fire(ctx, id, s, f.yaw, f.pitch);
      }
    },

    fell(ctx, id) {
      // should not happen (walls), but just in case: back to the own base, counts as a death
      const s = ps.get(id);
      if (!s) return ctx.arena.spawns[0];
      if (!isDead(ctx, s)) {
        s.deaths++;
        s.hp = s.max;
        s.protectUntil = ctx.time + TDM.protect;
        dirty = true;
      }
      return pickSpawn(ctx, s.team);
    },

    done() {
      return teamScore[0] >= target || teamScore[1] >= target;
    },

    ranking(ctx) {
      const red = ctx.players.filter((id) => ps.get(id)?.team === 0);
      const blue = ctx.players.filter((id) => ps.get(id)?.team === 1);
      if (teamScore[0] !== teamScore[1]) {
        const [win, lose] = teamScore[0] > teamScore[1] ? [red, blue] : [blue, red];
        return [win, lose].filter((g) => g.length);
      }
      // draw: by individual kills (fewer deaths break ties)
      const key = (id: number) => (ps.get(id)?.kills ?? 0) * 100 - (ps.get(id)?.deaths ?? 0);
      const sorted = [...ctx.players].sort((a, b) => key(b) - key(a));
      const out: number[][] = [];
      for (const id of sorted) {
        const last = out[out.length - 1];
        if (last && key(last[0]) === key(id)) last.push(id); else out.push([id]);
      }
      return out;
    },
  };
}

