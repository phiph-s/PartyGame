import { BTN_FIRE } from '@party/shared/input.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { MODE_VEHICLE, VEH_KART } from '@party/shared/movement.ts';
import { TT_GRID_D, TT_TRACK } from '@party/shared/minigames/timetrial.ts';
import { locate, newLoc, trackAt, type Loc } from '@party/shared/minigames/timetrial-track.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** seconds of boost from a pad */
const PAD_BOOST = 1.4;
/** off the road this long (or below it) -> back to the last checkpoint */
const OFF_TIME = 0.45;
const RESPAWN_CD = 1.2;

interface Racer {
  loc: Loc;
  /** checkpoints passed */
  cp: number;
  /** finish time (s), -1 = still racing */
  fin: number;
  off: number;
  /** last time we respawned (cooldown for the manual respawn) */
  resp: number;
  /** boost pad index we are on (-1 = none), for the one-shot event */
  pad: number;
  /** checkpoint times (s) */
  splits: number[];
}

/**
 * Turbo-Zeitfahren: one run start -> finish, everyone at once (karts don't collide with each other).
 * Progress is tracked along the track's centerline; checkpoints are respawn points and splits.
 */
export function createTimetrial(): MinigameServer {
  const T = TT_TRACK;
  const racers = new Map<number, Racer>();
  /** best time at each checkpoint (index cps.length = finish) */
  const best: number[] = [];
  let finished = 0;
  let firstName = -1;

  const spot = (cp: number) => {
    const d = cp > 0 ? T.cps[cp - 1] + 2 : TT_GRID_D;
    const p = trackAt(T, d);
    return { p: { x: p.x, y: p.y + 1.1, z: p.z }, h: p.h, i: p.i, d };
  };

  /** back to the last checkpoint, facing down the track, standing still */
  const respawn = (ctx: MinigameContext, id: number, r: Racer): Vec3 => {
    const s = spot(r.cp);
    const c = ctx.char(id);
    if (c) { c.hd = s.h; c.bt = 0; c.jumpBuffer = 0; c.kb = 0; }
    ctx.teleport(id, s.p, s.h);
    r.loc.i = s.i; r.loc.d = s.d;
    r.off = 0; r.pad = -1; r.resp = ctx.time;
    ctx.emit({ k: 'resp', id });
    return s.p;
  };

  const publish = (ctx: MinigameContext) => {
    const p: number[] = [];
    for (const [id, r] of racers) p.push(id, r.cp, r.fin < 0 ? -1 : Math.round(r.fin * 1000), Math.round(r.loc.d));
    ctx.setState({ p });
  };

  const order = (ctx: MinigameContext) => {
    const ids = ctx.players.filter((id) => racers.has(id));
    return ids.sort((a, b) => {
      const A = racers.get(a)!, B = racers.get(b)!;
      if (A.fin >= 0 || B.fin >= 0) return (A.fin < 0 ? 1e9 : A.fin) - (B.fin < 0 ? 1e9 : B.fin);
      return B.loc.d - A.loc.d;
    });
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      const s = spot(0);
      for (const id of ctx.alive()) {
        ctx.vehicle(id, VEH_KART, s.h);
        const loc = newLoc();
        loc.i = s.i; loc.d = TT_GRID_D;
        racers.set(id, { loc, cp: 0, fin: -1, off: 0, resp: -9, pad: -1, splits: [] });
        ctx.setScore(id, 0);
      }
      ctx.setStatus('Los! Ab ins Ziel!');
      publish(ctx);
    },

    tick(ctx, dt) {
      for (const id of ctx.alive()) {
        const r = racers.get(id), c = ctx.char(id);
        if (!r || !c || c.mode !== MODE_VEHICLE) continue;
        const prevD = r.loc.d;
        locate(T, c.px, c.py, c.pz, r.loc.i, r.loc);
        const L = r.loc;
        // off the road (or fell below it): back to the checkpoint after a moment
        if (L.dist > T.w + 2.5 || L.up < -1.6) r.off += dt; else r.off = 0;
        if (r.off > OFF_TIME) { respawn(ctx, id, r); continue; }
        if (r.fin >= 0) continue;
        // boost pads
        let onPad = -1;
        for (let i = 0; i < T.boosts.length; i++) {
          const b = T.boosts[i];
          if (L.d >= b.d - 0.5 && L.d <= b.d + b.len + 0.5 && Math.abs(L.lat - b.lat) < b.hw + 0.4 && L.up < 2.2) { onPad = i; break; }
        }
        if (onPad >= 0) {
          ctx.boost(id, PAD_BOOST);
          if (r.pad !== onPad) ctx.emit({ k: 'boost', id });
        }
        r.pad = onPad;
        // ramps: launch when crossing the lip
        for (const j of T.jumps) {
          if (prevD < j.d && L.d >= j.d && L.d - prevD < 5 && Math.abs(L.lat) < T.w + 0.6 && L.up < 2.5) {
            c.vy = Math.max(c.vy, j.vy);
            c.grounded = false;
            ctx.emit({ k: 'jump', id });
          }
        }
        // checkpoints in order, then the finish
        while (r.cp < T.cps.length && L.d >= T.cps[r.cp] && L.d - T.cps[r.cp] < 40) {
          const t = ctx.time;
          r.splits.push(t);
          const n = r.cp;
          const b = best[n] ?? -1;
          if (b < 0 || t < b) best[n] = t;
          r.cp++;
          ctx.setScore(id, r.cp);
          ctx.emit({ k: 'cp', id, n: r.cp, t: Math.round(t * 1000), best: b < 0 ? -1 : Math.round(b * 1000) });
        }
        if (r.cp === T.cps.length && L.d >= T.finish) {
          const t = ctx.time;
          r.fin = t;
          finished++;
          const n = T.cps.length;
          const b = best[n] ?? -1;
          if (b < 0 || t < b) best[n] = t;
          ctx.setScore(id, r.cp + 1);
          ctx.emit({ k: 'fin', id, t: Math.round(t * 1000), place: finished, best: b < 0 ? -1 : Math.round(b * 1000) });
          if (firstName < 0) { firstName = id; ctx.setStatus('Erster im Ziel – beeil dich!'); }
        }
      }
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      const r = racers.get(id);
      if (!r || r.fin >= 0 || ctx.time - r.resp < RESPAWN_CD) return;
      respawn(ctx, id, r);
    },

    fell(ctx, id) {
      const r = racers.get(id);
      if (!r) return spot(0).p;
      return respawn(ctx, id, r);
    },

    done(ctx) {
      const alive = ctx.alive();
      return alive.length > 0 && alive.every((id) => (racers.get(id)?.fin ?? 0) >= 0);
    },

    ranking(ctx) {
      const ids = order(ctx);
      const out: number[][] = ids.map((id) => [id]);
      for (const id of ctx.players) if (!racers.has(id)) out.push([id]);
      return out;
    },
  };
}
