import { BTN_ALT, BTN_FIRE } from '@party/shared/input.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { MODE_VEHICLE, VEH_KART } from '@party/shared/movement.ts';
import { IT_OIL, IT_ROCKET, IT_TURBO, KART_LAPS, KART_TRACK } from '@party/shared/minigames/kart.ts';
import { locate, newLoc, trackAt, type Loc } from '@party/shared/minigames/timetrial-track.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const PAD_BOOST = 1.1;
const TURBO_BOOST = 1.7;
const OFF_TIME = 0.6;
const RESPAWN_CD = 1.5;
const BOX_RESPAWN = 2.5;
const BOX_R = 1.9;
const OIL_R = 1.5;
const OIL_LIFE = 25;
const MAX_OIL = 12;
const ROCKET_SPEED = 42;
const ROCKET_TURN = 3.2;
const ROCKET_LIFE = 4;
const ROCKET_R = 1.6;
const KART_CONTACT_R = 1.35;
/** after a hit: can't be hit again for this long */
const SAFE_TIME = 1.6;
/** after the winner: the rest has this long */
const FINISH_GRACE = 20;

interface Racer {
  loc: Loc;
  /** continuous progress: laps * length + distance (starts slightly negative on the grid) */
  T: number;
  /** progress of the last checkpoint / lap line passed (respawn point) */
  cpT: number;
  fin: number;
  item: number;
  off: number;
  resp: number;
  safe: number;
  pad: number;
}
interface Oil { i: number; x: number; y: number; z: number; owner: number; born: number }
interface Rocket { i: number; x: number; y: number; z: number; dx: number; dz: number; owner: number; target: number; born: number }

/**
 * Kart-Chaos: 3 laps, positions from continuous track progress, item boxes with a light rubber
 * band (the further back, the better the items), oil slicks and homing rockets.
 */
export function createKart(): MinigameServer {
  const K = KART_TRACK;
  const L = K.length;
  const racers = new Map<number, Racer>();
  const boxes: { x: number; y: number; z: number; back: number }[] = [];
  for (const row of K.items) for (const lat of row.lats) {
    const p = trackAt(K, row.d, lat);
    boxes.push({ x: p.x, y: p.y + 1.1, z: p.z, back: 0 });
  }
  const oils: Oil[] = [];
  const rockets: Rocket[] = [];
  let nextId = 1;
  let finished = 0;
  let firstFin = -1;
  let order: number[] = [];
  let lastState = '';
  const bumpAfter = new Map<string, number>();
  /** all checkpoints of a lap incl. the lap line (0) */
  const cpList = [0, ...K.cps];

  const r1 = (v: number) => Math.round(v * 10) / 10;

  const respawn = (ctx: MinigameContext, id: number, r: Racer): Vec3 => {
    const d = r.cpT + 1;
    const p = trackAt(K, d);
    const c = ctx.char(id);
    if (c) { c.hd = p.h; c.bt = 0; c.jumpBuffer = 0; c.kb = 0; }
    const at = { x: p.x, y: p.y + 1.1, z: p.z };
    ctx.teleport(id, at, p.h);
    r.loc.i = p.i; r.loc.d = ((d % L) + L) % L; r.T = d;
    r.off = 0; r.resp = ctx.time; r.pad = -1;
    ctx.emit({ k: 'resp', id });
    return at;
  };

  const placeOf = (id: number) => Math.max(0, order.indexOf(id));

  const rollItem = (ctx: MinigameContext, id: number) => {
    const n = order.length;
    const f = n > 1 ? placeOf(id) / (n - 1) : 0.5; // 0 = leading, 1 = last
    const w = [0.3 + 0.35 * f, 0.55 - 0.45 * f, 0.15 + 0.35 * f];
    let x = ctx.rnd() * (w[0] + w[1] + w[2]);
    if ((x -= w[0]) < 0) return IT_TURBO;
    if ((x -= w[1]) < 0) return IT_OIL;
    return IT_ROCKET;
  };

  /** spin out / get blasted: lose most of the speed, hop, no control for a moment */
  const hit = (ctx: MinigameContext, id: number, keep: number, vy: number, stun: number) => {
    const c = ctx.char(id), r = racers.get(id);
    if (!c || !r) return;
    c.vx *= keep; c.vz *= keep; c.bt = 0; c.jumpBuffer = 0;
    ctx.knockback(id, 0, vy, 0, stun);
    r.safe = ctx.time + SAFE_TIME;
  };

  const useItem = (ctx: MinigameContext, id: number, r: Racer) => {
    const c = ctx.char(id);
    if (!c) return;
    const it = r.item;
    r.item = 0;
    const sx = Math.sin(c.hd), cz = Math.cos(c.hd);
    if (it === IT_TURBO) {
      ctx.boost(id, TURBO_BOOST);
      ctx.emit({ k: 'use', id, it });
    } else if (it === IT_OIL) {
      const o: Oil = { i: nextId++, x: c.px - sx * 2.4, y: c.py - 0.9, z: c.pz - cz * 2.4, owner: id, born: ctx.time };
      oils.push(o);
      if (oils.length > MAX_OIL) { const g = oils.shift()!; ctx.emit({ k: 'oilGone', i: g.i }); }
      ctx.emit({ k: 'oil', i: o.i, x: r1(o.x), y: r1(o.y), z: r1(o.z), id });
    } else if (it === IT_ROCKET) {
      // homing on the kart directly ahead in the race (none if we lead: flies straight)
      const p = placeOf(id);
      let target = -1;
      for (let k = p - 1; k >= 0; k--) { const t = order[k]; if ((racers.get(t)?.fin ?? 0) < 0 && !ctx.isOut(t)) { target = t; break; } }
      const rk: Rocket = { i: nextId++, x: c.px + sx * 1.6, y: c.py + 0.2, z: c.pz + cz * 1.6, dx: sx, dz: cz, owner: id, target, born: ctx.time };
      rockets.push(rk);
      ctx.emit({ k: 'rk', i: rk.i, id, x: r1(rk.x), y: r1(rk.y), z: r1(rk.z), dx: r1(sx * 100) / 100, dz: r1(cz * 100) / 100, tg: target });
    }
  };

  const stepRockets = (ctx: MinigameContext, dt: number) => {
    for (let k = rockets.length - 1; k >= 0; k--) {
      const rk = rockets[k];
      const tc = rk.target >= 0 ? ctx.char(rk.target) : undefined;
      if (tc && (racers.get(rk.target)?.fin ?? 0) < 0) {
        const want = Math.atan2(tc.px - rk.x, tc.pz - rk.z);
        const cur = Math.atan2(rk.dx, rk.dz);
        let diff = want - cur;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        const a = cur + Math.sign(diff) * Math.min(Math.abs(diff), ROCKET_TURN * dt);
        rk.dx = Math.sin(a); rk.dz = Math.cos(a);
        rk.y += (tc.py + 0.2 - rk.y) * Math.min(1, dt * 4);
      }
      rk.x += rk.dx * ROCKET_SPEED * dt; rk.z += rk.dz * ROCKET_SPEED * dt;
      let gone = ctx.time - rk.born > ROCKET_LIFE;
      if (!gone) {
        for (const id of ctx.alive()) {
          if (id === rk.owner) continue;
          const c = ctx.char(id), r = racers.get(id);
          if (!c || !r || r.fin >= 0) continue;
          if (Math.hypot(c.px - rk.x, c.pz - rk.z) < ROCKET_R && Math.abs(c.py - rk.y) < 2) {
            if (r.safe <= ctx.time) hit(ctx, id, 0.12, 7.5, 1.3);
            ctx.emit({ k: 'rkHit', i: rk.i, id, by: rk.owner, x: r1(rk.x), y: r1(rk.y), z: r1(rk.z) });
            rockets.splice(k, 1);
            gone = false;
            break;
          }
        }
        if (rockets[k] !== rk) continue;
      }
      if (gone) { rockets.splice(k, 1); ctx.emit({ k: 'rkGone', i: rk.i, x: r1(rk.x), y: r1(rk.y), z: r1(rk.z) }); }
    }
  };

  const stepContacts = (ctx: MinigameContext) => {
    const ids = ctx.alive();
    for (let i = 0; i < ids.length; i++) {
      const a = ctx.char(ids[i]), ra = racers.get(ids[i]);
      if (!a || !ra || ra.fin >= 0 || a.mode !== MODE_VEHICLE) continue;
      for (let j = i + 1; j < ids.length; j++) {
        const b = ctx.char(ids[j]), rb = racers.get(ids[j]);
        if (!b || !rb || rb.fin >= 0 || b.mode !== MODE_VEHICLE || Math.abs(a.py - b.py) > 1.8) continue;
        let dx = b.px - a.px, dz = b.pz - a.pz;
        let dist = Math.hypot(dx, dz);
        if (dist >= KART_CONTACT_R) continue;
        if (dist < 1e-5) { dx = ids[j] > ids[i] ? 1 : -1; dz = 0; dist = 1; }
        const nx = dx / dist, nz = dz / dist;
        const overlap = KART_CONTACT_R - Math.min(dist, KART_CONTACT_R);
        a.px -= nx * overlap * 0.5; a.pz -= nz * overlap * 0.5;
        b.px += nx * overlap * 0.5; b.pz += nz * overlap * 0.5;
        const closing = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
        let impulse = 0;
        if (closing < 0) {
          impulse = Math.min(10, -closing * 0.625);
          a.vx -= impulse * nx; a.vz -= impulse * nz;
          b.vx += impulse * nx; b.vz += impulse * nz;
        }
        ctx.sync(ids[i]); ctx.sync(ids[j]);
        const key = `${ids[i]}:${ids[j]}`;
        if ((bumpAfter.get(key) ?? 0) <= ctx.time) {
          bumpAfter.set(key, ctx.time + 0.25);
          ctx.emit({ k: 'bump', a: ids[i], b: ids[j], x: r1((a.px + b.px) / 2), y: r1((a.py + b.py) / 2), z: r1((a.pz + b.pz) / 2), p: r1(impulse) });
        }
      }
    }
  };

  const publish = (ctx: MinigameContext) => {
    const p: number[] = [];
    for (const id of order) {
      const r = racers.get(id)!;
      p.push(id, Math.max(0, Math.min(KART_LAPS, Math.floor(r.T / L))), r.item, r.fin < 0 ? -1 : Math.round(r.fin * 10) / 10);
    }
    let b = 0;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].back > ctx.time) b |= 1 << i;
    const o: number[] = [];
    for (const oil of oils) o.push(oil.i, r1(oil.x), r1(oil.y), r1(oil.z));
    const rk: number[] = [];
    for (const r of rockets) rk.push(r.i, r1(r.x), r1(r.y), r1(r.z), Math.round(r.dx * 100) / 100, Math.round(r.dz * 100) / 100);
    const s = { p, b, o, r: rk };
    const key = JSON.stringify(s);
    if (key === lastState) return;
    lastState = key;
    ctx.setState(s);
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c) continue;
        const loc = newLoc();
        loc.i = locate(K, c.px, c.py, c.pz, 0, loc, K.pts.length, 0).i;
        locate(K, c.px, c.py, c.pz, loc.i, loc);
        ctx.vehicle(id, VEH_KART, trackAt(K, loc.d).h);
        const T = loc.d > L / 2 ? loc.d - L : loc.d;
        racers.set(id, { loc, T, cpT: T - 1, fin: -1, item: 0, off: 0, resp: -9, safe: 0, pad: -1 });
        ctx.setScore(id, 0);
      }
      order = [...racers.keys()];
      ctx.setStatus(`Runde 1/${KART_LAPS}`);
      publish(ctx);
    },

    tick(ctx, dt) {
      const now = ctx.time;
      for (const id of ctx.alive()) {
        const r = racers.get(id), c = ctx.char(id);
        if (!r || !c || c.mode !== MODE_VEHICLE) continue;
        const prevD = r.loc.d;
        locate(K, c.px, c.py, c.pz, r.loc.i, r.loc);
        const lc = r.loc;
        let delta = lc.d - prevD;
        if (delta < -L / 2) delta += L; else if (delta > L / 2) delta -= L;
        const prevT = r.T;
        r.T += delta;
        if (lc.dist > K.w + 2.5 || lc.up < -1.6) r.off += dt; else r.off = 0;
        if (r.off > OFF_TIME) { respawn(ctx, id, r); continue; }
        // checkpoints / lap line
        const lap = Math.floor(r.T / L);
        for (const cd of cpList) {
          const at = lap * L + cd;
          if (prevT < at && r.T >= at && at > r.cpT) r.cpT = at;
        }
        if (r.fin < 0) {
          const prevLap = Math.floor(prevT / L);
          if (lap > prevLap && lap >= 1) {
            ctx.setScore(id, Math.min(KART_LAPS, lap));
            if (lap >= KART_LAPS) {
              r.fin = now;
              finished++;
              if (firstFin < 0) firstFin = now;
              ctx.emit({ k: 'fin', id, place: finished, t: Math.round(now * 1000) });
            } else ctx.emit({ k: 'lap', id, n: lap + 1 });
          }
        }
        // boost pads
        let onPad = -1;
        for (let i = 0; i < K.boosts.length; i++) {
          const b = K.boosts[i];
          if (lc.d >= b.d - 0.5 && lc.d <= b.d + b.len + 0.5 && Math.abs(lc.lat - b.lat) < b.hw + 0.4 && lc.up < 2.2) { onPad = i; break; }
        }
        if (onPad >= 0) { ctx.boost(id, PAD_BOOST); if (r.pad !== onPad) ctx.emit({ k: 'boost', id }); }
        r.pad = onPad;
        // kicker ramps
        for (const j of K.jumps) {
          if (prevD < j.d && lc.d >= j.d && lc.d - prevD < 5 && Math.abs(lc.lat) < K.w + 0.6 && lc.up < 2.5) {
            c.vy = Math.max(c.vy, j.vy); c.grounded = false;
            ctx.emit({ k: 'jump', id });
          }
        }
        if (r.fin >= 0) continue;
        // item boxes
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (b.back > now) continue;
          if (Math.abs(c.px - b.x) < BOX_R && Math.abs(c.pz - b.z) < BOX_R && Math.abs(c.py - b.y) < 2 && Math.hypot(c.px - b.x, c.pz - b.z) < BOX_R) {
            b.back = now + BOX_RESPAWN;
            const got = r.item === 0 ? rollItem(ctx, id) : 0;
            if (got) r.item = got;
            ctx.emit({ k: 'box', i, id, it: got });
          }
        }
        // oil slicks
        if (r.safe <= now) {
          for (let k = 0; k < oils.length; k++) {
            const o = oils[k];
            if (o.owner === id && now - o.born < 1.2) continue;
            if (Math.hypot(c.px - o.x, c.pz - o.z) < OIL_R && Math.abs(c.py - 0.9 - o.y) < 1.5) {
              hit(ctx, id, 0.3, 4, 0.9);
              oils.splice(k, 1);
              ctx.emit({ k: 'oilHit', i: o.i, id, by: o.owner });
              break;
            }
          }
        }
      }
      stepContacts(ctx);
      for (let k = oils.length - 1; k >= 0; k--) if (now - oils[k].born > OIL_LIFE) { ctx.emit({ k: 'oilGone', i: oils[k].i }); oils.splice(k, 1); }
      stepRockets(ctx, dt);
      // race order: finished by time, then progress
      order = [...racers.keys()].sort((a, b) => {
        const A = racers.get(a)!, B = racers.get(b)!;
        if (A.fin >= 0 || B.fin >= 0) return (A.fin < 0 ? 1e9 : A.fin) - (B.fin < 0 ? 1e9 : B.fin);
        if (ctx.isOut(a) !== ctx.isOut(b)) return ctx.isOut(a) ? 1 : -1;
        return B.T - A.T;
      });
      const lead = racers.get(order[0]);
      if (firstFin >= 0) ctx.setStatus(`Noch ${Math.max(0, Math.ceil(firstFin + FINISH_GRACE - now - 0.01))} s bis Rennende!`);
      else if (lead) ctx.setStatus(`Spitze in Runde ${Math.min(KART_LAPS, Math.max(1, Math.floor(lead.T / L) + 1))}/${KART_LAPS}`);
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      const r = racers.get(id);
      if (!r) return;
      const edge = (b: number) => (f.buttons & b) !== 0 && !(prev && prev.buttons & b);
      if (edge(BTN_FIRE) && r.item && r.fin < 0) useItem(ctx, id, r);
      if (edge(BTN_ALT) && ctx.time - r.resp > RESPAWN_CD) respawn(ctx, id, r);
    },

    fell(ctx, id) {
      const r = racers.get(id);
      if (!r) return null;
      return respawn(ctx, id, r);
    },

    done(ctx) {
      const alive = ctx.alive();
      if (alive.length && alive.every((id) => (racers.get(id)?.fin ?? 0) >= 0)) return true;
      return firstFin >= 0 && ctx.time > firstFin + FINISH_GRACE;
    },

    ranking(ctx) {
      const out = order.map((id) => [id]);
      for (const id of ctx.players) if (!racers.has(id)) out.push([id]);
      return out;
    },
  };
}
