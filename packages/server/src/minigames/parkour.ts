import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import {
  blinkOn, PARKOUR_CPS, PARKOUR_FINISH_Z, PARKOUR_GOAL, PARKOUR_SWEEPERS, sweeperYaw, SWEEPER_THICK,
} from '@party/shared/minigames/parkour.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const { x: OX, y: OY, z: OZ } = ARENA_ORIGIN;
const CAP_HALF = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
const HIT_COOLDOWN = 0.8;

/** Parkour-Rennen: race over the sky course, checkpoints respawn you, finish order wins. */
export function createParkour(): MinigameServer {
  /** highest checkpoint reached (0 = start) */
  const cp = new Map<number, number>();
  /** furthest grounded z along the course */
  const best = new Map<number, number>();
  /** finish order: [id, time] */
  const finished: { id: number; t: number }[] = [];
  const lastHit = new Map<number, number>();
  let blinkTiles: { i: number; g: number }[] = [];

  const isDone = (id: number) => finished.some((f) => f.id === id);

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ cp: Object.fromEntries([...cp]), fin: finished.map((f) => f.id) });
  };

  const status = (ctx: MinigameContext) => {
    if (!finished.length) ctx.setStatus('Ab ins Ziel!');
    else ctx.setStatus(`${finished.length} im Ziel`);
  };

  const zoneHit = (z: { z0: number; z1: number; top: number; hx: number }, px: number, py: number, pz: number) =>
    pz >= OZ + z.z0 && pz <= OZ + z.z1 && Math.abs(px - OX) <= z.hx + 0.3 && py > OY + z.top && py < OY + z.top + 3;

  return {
    rankingMode: 'custom',

    start(ctx) {
      blinkTiles = ctx.arena.objects.flatMap((o, i) => (o.tag?.startsWith('blink:') ? [{ i, g: Number(o.tag.slice(6)) }] : []));
      for (const id of ctx.players) { cp.set(id, 0); best.set(id, ctx.char(id)?.pz ?? OZ + PARKOUR_CPS[0].z0); ctx.setScore(id, 0); }
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      // blinking tiles on a fixed, deterministic timer (the client predicts the warning from the same clock)
      for (const b of blinkTiles) {
        const on = blinkOn(b.g, t);
        if (on !== ctx.isObjectOn(b.i)) ctx.setObject(b.i, on);
      }

      let changed = false;
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c) continue;

        // --- sweeper hits (bars have no collision: check the distance ourselves) ---
        if (t - (lastHit.get(id) ?? -9) > HIT_COOLDOWN) {
          for (const s of PARKOUR_SWEEPERS) {
            const by = OY + s.y;
            // a little forgiving at the feet: grazing the top of the bar doesn't count
            if (c.py - CAP_HALF + 0.1 > by + SWEEPER_THICK || c.py + CAP_HALF < by - SWEEPER_THICK) continue;
            const yaw = sweeperYaw(s, t);
            const ax = Math.cos(yaw), az = -Math.sin(yaw);
            const dx = c.px - (OX + s.cx), dz = c.pz - (OZ + s.cz);
            const along = Math.max(-s.half, Math.min(s.half, dx * ax + dz * az));
            const qx = dx - ax * along, qz = dz - az * along;
            const d = Math.hypot(qx, qz);
            if (d > CAPSULE_RADIUS + SWEEPER_THICK + 0.05) continue;
            // push along the bar's motion (tangent), plus a bit away from the bar
            // the bar point at `along` moves with velocity along*speed*(-sin yaw, -cos yaw)
            const sign = Math.sign(along * s.speed) || 1;
            const tx = -Math.sin(yaw) * sign, tz = -Math.cos(yaw) * sign;
            const push = 9 + Math.abs(along * s.speed) * 0.5;
            ctx.knockback(id, tx * push - c.vx * 0.5, 5.5, tz * push - c.vz * 0.5, 0.6);
            lastHit.set(id, t);
            ctx.emit({ k: 'hit', id, x: c.px, y: c.py, z: c.pz });
            break;
          }
        }

        if (isDone(id) || !c.grounded) continue;
        if (c.pz > (best.get(id) ?? -1e9)) best.set(id, c.pz);
        // --- checkpoints ---
        const cur = cp.get(id) ?? 0;
        for (let k = PARKOUR_CPS.length - 1; k > cur; k--) {
          if (zoneHit(PARKOUR_CPS[k], c.px, c.py, c.pz)) {
            cp.set(id, k);
            ctx.setScore(id, k);
            ctx.emit({ k: 'cp', id, n: k });
            changed = true;
            break;
          }
        }
        // --- finish ---
        if (c.pz >= OZ + PARKOUR_FINISH_Z && zoneHit(PARKOUR_GOAL, c.px, c.py, c.pz)) {
          finished.push({ id, t });
          ctx.setScore(id, PARKOUR_CPS.length);
          ctx.emit({ k: 'fin', id, place: finished.length, time: Math.round(t * 10) / 10 });
          changed = true;
          status(ctx);
        }
      }
      if (changed) publish(ctx);
    },

    fell(ctx, id) {
      if (isDone(id)) return { x: OX, y: OY + PARKOUR_GOAL.top + 1.2, z: OZ + PARKOUR_GOAL.z1 - 1.5 };
      const k = cp.get(id) ?? 0;
      const z = PARKOUR_CPS[k];
      const slot = Math.max(0, ctx.players.indexOf(id));
      ctx.emit({ k: 'respawn', id, n: k });
      return { x: OX + ((slot % 6) - 2.5) * 1.4, y: OY + z.top + 1.2, z: OZ + (z.z0 + z.z1) / 2 };
    },

    done(ctx) {
      const alive = ctx.alive();
      return alive.length > 0 ? alive.every(isDone) : true;
    },

    ranking(ctx) {
      const res: number[][] = [];
      // finishers by time (same tick = tie)
      for (const f of finished) {
        const last = res[res.length - 1];
        if (last && finished.find((g) => g.id === last[0])!.t === f.t) last.push(f.id);
        else res.push([f.id]);
      }
      const rest = ctx.players.filter((id) => !isDone(id));
      const key = (id: number) => (ctx.isOut(id) ? -1e6 : (cp.get(id) ?? 0) * 1000 + (best.get(id) ?? 0));
      rest.sort((a, b) => key(b) - key(a));
      for (const id of rest) {
        const last = res[res.length - 1];
        if (last && !isDone(last[0]) && Math.abs(key(last[0]) - key(id)) < 0.25) last.push(id);
        else res.push([id]);
      }
      return res;
    },
  };
}
