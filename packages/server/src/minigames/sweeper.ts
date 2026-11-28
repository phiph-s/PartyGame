import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { SWEEP, barDir, highAngle, highSpeed, lowAngle, lowSpeed } from '@party/shared/minigames/sweeper.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Balken-Karussell: hits by the rotating bars are detected here (moving colliders don't push
 * players) and answered with a big knockback that flings the player off the platform.
 * Every bar that sweeps past you without hitting you is +1 point (tie-break among survivors).
 */
export function createSweeper(): MinigameServer {
  const HALF = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
  const HIT_W = SWEEP.barW + CAPSULE_RADIUS - 0.04;
  /** id -> play time until which the player can't be hit again */
  const invuln = new Map<number, number>();
  /** id -> previous signed distance to [low, high] bar */
  const prevSide = new Map<number, [number, number]>();
  let lastStatus = -1;

  const hit = (ctx: MinigameContext, id: number, bar: number, along: number, w: number, dx: number, dz: number, px: number, py: number, pz: number) => {
    invuln.set(id, ctx.time + 1.2);
    const rx = px - ARENA_ORIGIN.x, rz = pz - ARENA_ORIGIN.z;
    const rl = Math.hypot(rx, rz) || 1;
    // the bar point under the player moves along (d.z, -d.x) * along * w
    const s = Math.sign(along * w) || 1;
    const tx = dz * s, tz = -dx * s;
    let kx = (rx / rl) * 0.7 + tx * 0.7, kz = (rz / rl) * 0.7 + tz * 0.7;
    const kl = Math.hypot(kx, kz) || 1;
    kx /= kl; kz /= kl;
    const power = 17 + Math.abs(w) * 2;
    ctx.knockback(id, kx * power, 6.5, kz * power, 1.5);
    ctx.emit({ k: 'hit', id, b: bar, x: px, y: py, z: pz, dx: kx, dz: kz });
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      ctx.setStatus('Spring über den gelben Balken!');
    },

    tick(ctx) {
      const t = ctx.time;
      const fy = SWEEP.floorY;
      const la = lowAngle(t), ld = barDir(la), lw = lowSpeed(t);
      const ha = highAngle(t), hd = barDir(ha), hw = highSpeed(t);
      const highOn = t >= SWEEP.highAt;
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c) continue;
        const rx = c.px - ARENA_ORIGIN.x, rz = c.pz - ARENA_ORIGIN.z;
        const bottom = c.py - HALF, top = c.py + HALF;
        const safe = (invuln.get(id) ?? -1) > t;
        const prev = prevSide.get(id) ?? [NaN, NaN];
        // low bar: full diameter line through the center
        const lAlong = rx * ld.x + rz * ld.z, lSide = ld.x * rz - ld.z * rx;
        const lIn = Math.abs(lAlong) < SWEEP.lowLen + 0.2;
        const lowTop = fy + SWEEP.lowY + SWEEP.lowH;
        if (!safe && lIn && Math.abs(lSide) < HIT_W && bottom < lowTop - 0.08 && c.py > fy - 2) {
          hit(ctx, id, 0, lAlong, lw, ld.x, ld.z, c.px, c.py, c.pz);
        } else if (!safe && lIn && Math.sign(lSide) !== Math.sign(prev[0]) && !Number.isNaN(prev[0])) {
          ctx.addScore(id, 1);
        }
        // high bar: one arm, only once it is down
        const hAlong = rx * hd.x + rz * hd.z, hSide = hd.x * rz - hd.z * rx;
        const hIn = hAlong > SWEEP.highIn - 0.3 && hAlong < SWEEP.highOut + 0.2;
        if (highOn) {
          const hb = fy + SWEEP.highBottom;
          if ((invuln.get(id) ?? -1) <= t && hIn && Math.abs(hSide) < HIT_W && top > hb + 0.03 && bottom < hb + SWEEP.highH * 2) {
            hit(ctx, id, 1, hAlong, hw, hd.x, hd.z, c.px, c.py, c.pz);
          } else if (!safe && hIn && Math.sign(hSide) !== Math.sign(prev[1]) && !Number.isNaN(prev[1])) {
            ctx.addScore(id, 1);
          }
        }
        prev[0] = lSide; prev[1] = highOn ? hSide : NaN;
        prevSide.set(id, prev);
      }
      // status line
      const sec = Math.floor(t);
      if (sec !== lastStatus) {
        lastStatus = sec;
        const tempo = Math.max(1, lw / 0.95).toFixed(1).replace('.', ',');
        if (t < SWEEP.highAt - 3) ctx.setStatus('Spring über den gelben Balken!');
        else if (t < SWEEP.highAt) ctx.setStatus('Achtung: Der rote Balken kommt – unter ihm nicht springen!');
        else ctx.setStatus(`Gelb: springen · Rot: unten bleiben · Tempo ×${tempo}`);
      }
    },
  };
}
