import { BTN_FIRE } from '@party/shared/input.ts';
import { rayCharacter, type Vec3 } from '@party/shared/items.ts';
import { CAPSULE_RADIUS, eyeHeight } from '@party/shared/movement.ts';
import { SNOW, snowPiles, snowPos, snowVelocity, type SnowThrow } from '@party/shared/minigames/snowball.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Schneeballschlacht: ballistic snowballs simulated per tick (segment vs. world + player capsules).
 *
 * Public state: { a: { [id]: ammo } }
 * Events: { k: 't', b, id, o, v, t }  throw (client simulates the arc with snowPos)
 *         { k: 'i', b, id, p, h, f? } impact at p; h = victim id or -1 (world); f: 1 no point, 2 expired
 */
interface Ball { b: number; id: number; th: SnowThrow; prev: Vec3; dead: boolean }

export function createSnowball(): MinigameServer {
  const balls: Ball[] = [];
  const ammo = new Map<number, number>();
  const lastThrow = new Map<number, number>();
  const refillT = new Map<number, number>();
  const regenT = new Map<number, number>();
  const lastHit = new Map<number, number>();
  let piles: { x: number; z: number }[] = [];
  /** snow left per pile (standing in a pile no longer gives endless balls) */
  let stock: number[] = [];
  let regrowT = 0;
  let nextBall = 1;
  let dirty = true;
  let endspurt = false;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const tmp = { x: 0, y: 0, z: 0 };
  const dir = { x: 0, y: 0, z: 0 };

  const publish = (ctx: MinigameContext) => {
    if (!dirty) return;
    dirty = false;
    ctx.setState({ a: Object.fromEntries(ammo), p: stock });
  };

  /** flag: 0 normal, 1 = victim was still in hit grace (no point), 2 = ball expired (no puff) */
  const impact = (ctx: MinigameContext, ball: Ball, p: Vec3, victim: number, flag = 0) => {
    ball.dead = true;
    ctx.emit({ k: 'i', b: ball.b, id: ball.id, p: [r3(p.x), r3(p.y), r3(p.z)], h: victim, ...(flag ? { f: flag } : {}) });
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      piles = snowPiles(ctx.arena);
      stock = piles.map(() => SNOW.pileStock);
      for (const id of ctx.players) {
        ctx.setScore(id, 0);
        ammo.set(id, SNOW.maxAmmo);
        regenT.set(id, 0);
        refillT.set(id, 0);
      }
      ctx.setStatus('Wirf Schneebälle!');
      dirty = true;
      publish(ctx);
    },

    tick(ctx, dt) {
      const t = ctx.time;
      // --- piles regrow slowly ---
      regrowT += dt;
      if (regrowT >= SNOW.pileRegrow) {
        regrowT = 0;
        stock = stock.map((s) => { if (s < SNOW.pileStock) dirty = true; return Math.min(SNOW.pileStock, s + 1); });
      }
      // --- ammo: piles + slow regen ---
      for (const id of ctx.alive()) {
        const a = ammo.get(id) ?? 0;
        if (a >= SNOW.maxAmmo) { regenT.set(id, 0); refillT.set(id, 0); continue; }
        const c = ctx.char(id);
        let gain = false;
        const rg = (regenT.get(id) ?? 0) + dt;
        if (rg >= SNOW.regen) { gain = true; regenT.set(id, 0); } else regenT.set(id, rg);
        if (c && c.py < SNOW.floorTop + 1.6) {
          const pi = piles.findIndex((p, i) => stock[i] > 0 && (c.px - p.x) ** 2 + (c.pz - p.z) ** 2 < SNOW.pileRadius ** 2);
          if (pi >= 0) {
            const rf = (refillT.get(id) ?? 0) + dt;
            if (rf >= SNOW.pileRefill) {
              refillT.set(id, 0);
              if (!gain) { gain = true; stock[pi]--; dirty = true; } // a pile ball uses up snow
            } else refillT.set(id, rf);
          } else refillT.set(id, 0);
        }
        if (gain) {
          ammo.set(id, a + 1);
          dirty = true;
          if (a + 1 === SNOW.maxAmmo) regenT.set(id, 0);
        }
      }

      // --- balls ---
      for (const ball of balls) {
        if (ball.dead) continue;
        const age = t - ball.th.t;
        const p = snowPos(ball.th, Math.min(age, SNOW.life), tmp);
        dir.x = p.x - ball.prev.x; dir.y = p.y - ball.prev.y; dir.z = p.z - ball.prev.z;
        const len = Math.hypot(dir.x, dir.y, dir.z);
        if (len > 1e-6) {
          dir.x /= len; dir.y /= len; dir.z /= len;
          const o = ball.prev;
          let best = ctx.blockedDistance(o, dir, len + SNOW.ballRadius);
          let victim = -1;
          for (const id of ctx.alive()) {
            if (id === ball.id) continue;
            const c = ctx.char(id);
            if (!c) continue;
            const s = rayCharacter(o, dir, { x: c.px, y: c.py, z: c.pz }, c.sneak, CAPSULE_RADIUS + SNOW.ballRadius);
            if (s >= 0 && s <= len && s < best) { best = s; victim = id; }
          }
          if (victim >= 0 || best < len + SNOW.ballRadius) {
            const hp = { x: o.x + dir.x * best, y: o.y + dir.y * best, z: o.z + dir.z * best };
            if (victim >= 0) {
              const graced = t - (lastHit.get(victim) ?? -9) < SNOW.hitGrace;
              if (!graced) {
                lastHit.set(victim, t);
                ctx.addScore(ball.id, 1);
                const hl = Math.hypot(ball.th.v[0], ball.th.v[2]) || 1;
                ctx.knockback(victim, ball.th.v[0] / hl * SNOW.knock, SNOW.knockUp, ball.th.v[2] / hl * SNOW.knock, SNOW.stun);
              }
              impact(ctx, ball, hp, victim, graced ? 1 : 0);
            } else {
              impact(ctx, ball, hp, -1);
            }
            continue;
          }
        }
        ball.prev.x = p.x; ball.prev.y = p.y; ball.prev.z = p.z;
        if (age > SNOW.life || p.y < ctx.arena.killY) impact(ctx, ball, p, -1, 2);
      }
      for (let i = balls.length - 1; i >= 0; i--) if (balls[i].dead) balls.splice(i, 1);

      if (!endspurt && t > 40) { endspurt = true; ctx.setStatus('Endspurt!'); }
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      if (ctx.isOut(id)) return;
      const t = ctx.time;
      if (t - (lastThrow.get(id) ?? -9) < SNOW.cooldown - 0.05) return;
      const a = ammo.get(id) ?? 0;
      if (a <= 0) return;
      const c = ctx.char(id);
      if (!c) return;
      lastThrow.set(id, t);
      ammo.set(id, a - 1);
      regenT.set(id, Math.min(regenT.get(id) ?? 0, SNOW.regen * 0.5));
      dirty = true;
      const v = snowVelocity(f.yaw, f.pitch);
      const cp = Math.cos(f.pitch);
      // start a little in front of the eye (not inside walls we are pressed against)
      const eye = { x: c.px, y: c.py + eyeHeight(c), z: c.pz };
      const fd = { x: Math.sin(f.yaw) * cp, y: -Math.sin(f.pitch), z: Math.cos(f.yaw) * cp };
      const fwd = Math.max(0, Math.min(0.45, ctx.blockedDistance(eye, fd, 0.6) - 0.15));
      const o: [number, number, number] = [r3(eye.x + fd.x * fwd), r3(eye.y - 0.12 + fd.y * fwd), r3(eye.z + fd.z * fwd)];
      const th: SnowThrow = { o, v: [r3(v[0]), r3(v[1]), r3(v[2])], t: r3(t) };
      const ball: Ball = { b: nextBall++, id, th, prev: { x: o[0], y: o[1], z: o[2] }, dead: false };
      balls.push(ball);
      ctx.emit({ k: 't', b: ball.b, id, o: th.o, v: th.v, t: th.t });
    },

    fell(ctx, id) {
      const k = Math.max(0, ctx.players.indexOf(id));
      ctx.emit({ k: 'respawn', id });
      return ctx.arena.spawns[k % ctx.arena.spawns.length];
    },
  };
}
