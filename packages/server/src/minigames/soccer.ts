import { BTN_FIRE } from '@party/shared/input.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { GOAL_NAMES, SOCCER, goalOf, stepBall, type Ball } from '@party/shared/minigames/soccer.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const { x: OX, y: OY, z: OZ } = ARENA_ORIGIN;
const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Ballkönig: one ball, four goals, everybody for themselves. A goal counts for the player
 * who touched the ball last (no own goals in free-for-all: every goal is "yours").
 * Ball physics: shared `stepBall` (clients run the same code for extrapolation).
 */
export function createSoccer(): MinigameServer {
  const ball: Ball = { x: 0, y: SOCCER.dropHeight, z: 0, vx: 0, vy: 0, vz: 0 };
  let lastTouch = -1;
  /** time at which the ball respawns after a goal (-1 = in play) */
  let resetAt = -1;
  let statusUntil = 0;
  let lastState = '';
  const kickCd = new Map<number, number>();
  const bumpCd = new Map<number, number>();
  /** last time a touch event was sent (throttles touch events while dribbling) */
  let lastTouchEv = -1;

  const snap = () => [r2(ball.x), r2(ball.y), r2(ball.z), r2(ball.vx), r2(ball.vy), r2(ball.vz)];
  const sendBall = (ctx: MinigameContext, k: string, extra: Record<string, unknown> = {}) =>
    ctx.emit({ k, s: snap(), t: ctx.time, ...extra });

  const idleStatus = (ctx: MinigameContext) => ctx.setStatus('Schieß den Ball in irgendein Tor!');

  const resetBall = (ctx: MinigameContext) => {
    ball.x = 0; ball.y = SOCCER.dropHeight; ball.z = 0;
    // a tiny nudge so it doesn't land on a dead spot forever (deterministic)
    ball.vx = (ctx.rnd() - 0.5) * 0.6; ball.vy = 0; ball.vz = (ctx.rnd() - 0.5) * 0.6;
    lastTouch = -1;
    resetAt = -1;
    sendBall(ctx, 'reset');
  };

  const publish = (ctx: MinigameContext) => {
    const s = { b: snap(), t: Math.round(ctx.time * 1000) / 1000, lt: lastTouch };
    const key = JSON.stringify([s.b, s.lt]);
    if (key === lastState) return;
    lastState = key;
    ctx.setState(s);
  };

  /** players vs ball: the capsule acts like a moving wall, players bump off a bit */
  const touchPlayers = (ctx: MinigameContext) => {
    const R = SOCCER.ballR;
    const bx = OX + ball.x, by = OY + ball.y, bz = OZ + ball.z;
    for (const id of ctx.alive()) {
      const c = ctx.char(id);
      if (!c) continue;
      const qy = Math.max(c.py - CAPSULE_HALF_HEIGHT, Math.min(c.py + CAPSULE_HALF_HEIGHT, by));
      let nx = bx - c.px, ny = by - qy, nz = bz - c.pz;
      const d = Math.hypot(nx, ny, nz);
      const min = R + CAPSULE_RADIUS;
      if (d >= min) continue;
      if (d < 1e-4) { nx = Math.sin(c.yaw); ny = 0; nz = Math.cos(c.yaw); } else { nx /= d; ny /= d; nz /= d; }
      let stomp = false;
      if (ny < -0.45) {
        // player landed on top of the ball: push the ball sideways, bounce the player up
        const h = Math.hypot(nx, nz);
        if (h > 0.05) { nx /= h; nz /= h; } else { nx = Math.sin(c.yaw); nz = Math.cos(c.yaw); }
        ny = 0;
        stomp = true;
      }
      const pen = min - Math.max(d, 0);
      // separate (ball only: the player's position is owned by its own movement)
      ball.x += nx * pen; ball.y = Math.max(R, ball.y + ny * pen); ball.z += nz * pen;
      const rvx = ball.vx - c.vx, rvy = ball.vy - c.vy, rvz = ball.vz - c.vz;
      const vn = rvx * nx + rvy * ny + rvz * nz;
      if (vn < 0) {
        const j = -(1 + SOCCER.playerBounce) * vn;
        ball.vx += nx * j; ball.vy += ny * j; ball.vz += nz * j;
        // a little lift when bumped at speed
        if (ball.y < R + 0.05 && j > 6) ball.vy += Math.min(3, (j - 6) * 0.4);
        if (ctx.time - lastTouchEv > 0.08 && j > 1.2) { lastTouchEv = ctx.time; sendBall(ctx, 'touch', { id }); }
      }
      if (lastTouch !== id && resetAt < 0) lastTouch = id;
      // bump the player back so nobody walks through the ball
      if ((bumpCd.get(id) ?? -1) <= ctx.time) {
        bumpCd.set(id, ctx.time + 0.25);
        const into = c.vx * nx + c.vz * nz;
        if (into > 0) { c.vx -= into * nx * 0.8; c.vz -= into * nz * 0.8; }
        if (stomp) ctx.knockback(id, -nx * 1.5, 7, -nz * 1.5, 0.15);
        else ctx.knockback(id, -nx * 2.2, 0, -nz * 2.2, 0.1);
      }
    }
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      for (const id of ctx.players) ctx.setScore(id, 0);
      resetBall(ctx);
      idleStatus(ctx);
      publish(ctx);
    },

    tick(ctx, dt) {
      if (resetAt >= 0 && ctx.time >= resetAt) resetBall(ctx);
      const imp = stepBall(ball, dt);
      touchPlayers(ctx);
      if (imp > 3) sendBall(ctx, 'bounce', { v: r2(imp) });
      if (resetAt < 0) {
        const g = goalOf(ball);
        if (g >= 0) {
          resetAt = ctx.time + SOCCER.resetDelay;
          if (lastTouch >= 0 && !ctx.isOut(lastTouch)) {
            ctx.addScore(lastTouch, 1);
            ctx.setStatus(`TOR im ${GOAL_NAMES[g]}!`);
          } else ctx.setStatus('Tor – aber niemand hat geschossen!');
          statusUntil = ctx.time + 2.5;
          sendBall(ctx, 'goal', { g, id: lastTouch, n: lastTouch >= 0 ? ctx.score(lastTouch) : 0 });
        }
      }
      if (statusUntil && ctx.time > statusUntil) { statusUntil = 0; idleStatus(ctx); }
      // safety net: ball somehow escaped
      if (!Number.isFinite(ball.x + ball.y + ball.z) || Math.abs(ball.x) > 30 || Math.abs(ball.z) > 30 || ball.y < -5) resetBall(ctx);
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      if ((kickCd.get(id) ?? -1) > ctx.time) return;
      const c = ctx.char(id);
      if (!c) return;
      kickCd.set(id, ctx.time + SOCCER.kickCooldown);
      const bx = OX + ball.x, by = OY + ball.y, bz = OZ + ball.z;
      const dx = bx - c.px, dz = bz - c.pz, dy = by - c.py;
      const dist = Math.hypot(dx, dz);
      const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
      let hit = dist <= SOCCER.kickRange + SOCCER.ballR && Math.abs(dy) < 2.2;
      if (hit && dist > SOCCER.ballR + 0.2) hit = (dx * fx + dz * fz) / dist >= Math.cos(SOCCER.kickCone);
      if (!hit) { ctx.emit({ k: 'miss', id }); return; }
      // kick along the look direction (horizontal), lift grows when looking up
      const up = Math.max(0, -Math.sin(f.pitch));
      const sp = SOCCER.kickSpeed;
      ball.vx = fx * sp + ball.vx * 0.15 + c.vx * 0.3;
      ball.vz = fz * sp + ball.vz * 0.15 + c.vz * 0.3;
      ball.vy = Math.max(ball.vy, 0) * 0.3 + SOCCER.kickLift + up * 9;
      if (ball.y < SOCCER.ballR + 0.05) ball.y = SOCCER.ballR + 0.06;
      if (resetAt < 0) lastTouch = id;
      sendBall(ctx, 'kick', { id });
    },

    fell(ctx, id) {
      const i = Math.max(0, ctx.players.indexOf(id));
      const s = ctx.arena.spawns[i % ctx.arena.spawns.length];
      return { x: s.x, y: s.y, z: s.z };
    },
  };
}
