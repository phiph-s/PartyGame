import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { LAVA, lavaHeight } from '@party/shared/minigames/lava.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const OY = ARENA_ORIGIN.y;
const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;

interface Ledge { i: number; x: number; z: number; top: number; bottom: number; r: number; delay: number; back: number }

/**
 * Lava steigt: lava rises (shared lavaHeight), touching it eliminates. Cracking ledges drop
 * `crackDelay` s after the first touch and come back after `respawn` s if still above the lava.
 * Survival ranking; score = best height reached (tie-break among survivors).
 *
 * Public state: { s: indices of ledges that are cracking right now }
 */
export function createLava(): MinigameServer {
  let ledges: Ledge[] = [];
  /** ledge index -> time of the first touch */
  const touched = new Map<number, number>();
  /** ledge index -> time it dropped */
  const dropped = new Map<number, number>();
  const best = new Map<number, number>();
  let lastStatus = -99;
  /** play time when a player went out (lava or fall); same tick = shared place */
  const outAt = new Map<number, number>();

  const publish = (ctx: MinigameContext) => ctx.setState({ s: [...touched.keys()] });

  return {
    rankingMode: 'custom',

    start(ctx) {
      ledges = [];
      ctx.arena.objects.forEach((o, i) => {
        const crack = o.tag?.startsWith('crack:'), summit = o.tag === 'summit';
        if (!crack && !summit) return;
        ledges.push({ i, x: o.x, z: o.z, top: o.y + o.hy, bottom: o.y - o.hy, r: o.hx, delay: summit ? LAVA.summitDelay : LAVA.crackDelay, back: summit ? LAVA.summitRespawn : LAVA.respawn });
      });
      for (const id of ctx.players) { best.set(id, 0); ctx.setScore(id, 0); }
      ctx.setStatus('Klettern! Die Lava kommt…');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      const lavaRel = lavaHeight(t);
      const lavaY = OY + lavaRel;
      let changed = false;

      for (const id of ctx.players) if (ctx.isOut(id) && !outAt.has(id)) outAt.set(id, t);
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c) continue;
        const feet = c.py - FOOT;
        // --- lava touch ---
        if (feet < lavaY) {
          ctx.emit({ k: 'burn', id, x: c.px, y: lavaY, z: c.pz });
          ctx.eliminate(id);
          outAt.set(id, t);
          continue;
        }
        if (!c.grounded) continue;
        // --- best height ---
        const h = Math.max(0, Math.floor(feet - OY + 0.05));
        if (h > (best.get(id) ?? 0)) { best.set(id, h); ctx.setScore(id, h); }
        // --- stepping on a cracking ledge ---
        for (const L of ledges) {
          if (touched.has(L.i) || !ctx.isObjectOn(L.i)) continue;
          if (Math.abs(feet - L.top) > 0.3) continue;
          if (Math.hypot(c.px - L.x, c.pz - L.z) > L.r + 0.1) continue;
          touched.set(L.i, t);
          changed = true;
        }
      }

      // --- cracking -> drop ---
      for (const L of ledges) {
        const tt = touched.get(L.i);
        if (tt !== undefined && t - tt >= L.delay) {
          touched.delete(L.i);
          ctx.setObject(L.i, false);
          dropped.set(L.i, t);
          ctx.emit({ k: 'drop', i: L.i });
          changed = true;
        }
      }
      // --- dropped ledges come back while the lava is still below them (and nobody is in the way) ---
      for (const [i, td] of dropped) {
        const L = ledges.find((l) => l.i === i)!;
        if (t - td < L.back) continue;
        if (L.bottom < lavaY + 0.6) { dropped.delete(i); continue; } // swallowed: stays gone
        let blocked = false;
        for (const id of ctx.alive()) {
          const c = ctx.char(id);
          if (!c) continue;
          if (Math.hypot(c.px - L.x, c.pz - L.z) < L.r + 0.5 && c.py + FOOT > L.bottom - 0.2 && c.py - FOOT < L.top + 0.2) { blocked = true; break; }
        }
        if (blocked) continue;
        dropped.delete(i);
        ctx.setObject(i, true);
        ctx.emit({ k: 'back', i });
      }

      // --- status: lava level (in whole meters) ---
      const lv = Math.floor(lavaRel);
      if (lv !== lastStatus) {
        lastStatus = lv;
        if (lavaRel >= LAVA.cap) ctx.setStatus('Die Lava steht – halte durch!');
        else if (lavaRel < 0) ctx.setStatus('Klettern! Die Lava kommt…');
        else ctx.setStatus(`Lava auf ${lv} m`);
      }
      if (changed) publish(ctx);
    },

    done(ctx) {
      return ctx.alive().length <= (ctx.players.length > 1 ? 1 : 0);
    },

    /** survivors first (by best height), then by time of elimination (same moment = tie), height breaks ties */
    ranking(ctx) {
      const key = (id: number) => (ctx.isOut(id) ? Math.round((outAt.get(id) ?? 0) * 60) * 100 : 1e12) + ctx.score(id);
      const sorted = [...ctx.players].sort((a, b) => key(b) - key(a));
      const res: number[][] = [];
      for (const id of sorted) {
        const last = res[res.length - 1];
        if (last && key(last[0]) === key(id)) last.push(id); else res.push([id]);
      }
      return res;
    },
  };
}
