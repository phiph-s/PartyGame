import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { LAVA, lavaHeight } from '@party/shared/minigames/lava.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const OY = ARENA_ORIGIN.y;
const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;

interface Ledge { i: number; x: number; z: number; top: number; bottom: number; r: number; delay: number; back: number }

/**
 * Lava steigt: lava rises (shared lavaHeight), touching it eliminates. Cracking ledges drop
 * after `crackDelay` (crumbling ones after `crumbleDelay`) s after the first touch and come back
 * later if still above the lava.
 * Goal: the summit. Standing on it for `LAVA.hold` s = arrived (finish order = ranking), the player
 * is moved to the winners' podium. The lava finally rises above the summit, so the game always ends.
 * Ranking: finish order, then climbers still alive by height, then eliminated (later = better).
 * Score = best height reached (summit = 30).
 *
 * Public state: { s: indices of ledges cracking right now, f: finished ids in order }
 * Events: { k:'drop'|'back', i } · { k:'burn', id, x, y, z } · { k:'finish', id, place }
 */
export function createLava(): MinigameServer {
  let ledges: Ledge[] = [];
  /** ledge index -> time of the first touch */
  const touched = new Map<number, number>();
  /** ledge index -> time it dropped */
  const dropped = new Map<number, number>();
  const best = new Map<number, number>();
  let lastStatus = '';
  /** play time when a player went out (lava or fall); same tick = shared place */
  const outAt = new Map<number, number>();
  /** finished players in order */
  let finished: number[] = [];
  /** player -> tick they arrived (same tick = shared place) */
  const finishTick = new Map<number, number>();
  /** player -> time they started standing on the summit */
  const onTop = new Map<number, number>();
  let summitTop = OY + LAVA.summit;

  const publish = (ctx: MinigameContext) => ctx.setState({ s: [...touched.keys()], f: finished });
  const isFinished = (id: number) => finished.includes(id);
  const climbers = (ctx: MinigameContext) => ctx.alive().filter((id) => !isFinished(id));

  return {
    rankingMode: 'custom',

    start(ctx) {
      ledges = [];
      touched.clear(); dropped.clear(); best.clear(); outAt.clear(); onTop.clear();
      finished = []; finishTick.clear();
      lastStatus = '';
      ctx.arena.objects.forEach((o, i) => {
        if (o.tag === 'summit') summitTop = o.y + o.hy;
        const crack = o.tag?.startsWith('crack:'), crumble = o.tag?.startsWith('crumble:');
        if (!crack && !crumble) return;
        ledges.push({
          i, x: o.x, z: o.z, top: o.y + o.hy, bottom: o.y - o.hy, r: o.hx,
          delay: crumble ? LAVA.crumbleDelay : LAVA.crackDelay, back: crumble ? LAVA.crumbleRespawn : LAVA.respawn,
        });
      });
      for (const id of ctx.players) { best.set(id, 0); ctx.setScore(id, 0); }
      ctx.setStatus('Auf den Gipfel! Die Lava kommt…');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      const lavaRel = lavaHeight(t);
      const lavaY = OY + lavaRel;
      let changed = false;

      for (const id of ctx.players) if (ctx.isOut(id) && !outAt.has(id)) outAt.set(id, t);
      for (const id of ctx.alive()) {
        if (isFinished(id)) continue;
        const c = ctx.char(id);
        if (!c) continue;
        const feet = c.py - FOOT;
        // --- lava touch ---
        if (feet < lavaY) {
          ctx.emit({ k: 'burn', id, x: c.px, y: lavaY, z: c.pz });
          ctx.eliminate(id);
          outAt.set(id, t);
          onTop.delete(id);
          continue;
        }
        // --- summit: stand there a moment = arrived ---
        const atTop = Math.abs(feet - summitTop) < 0.35 && Math.hypot(c.px - ARENA_ORIGIN.x, c.pz - ARENA_ORIGIN.z) < LAVA.summitR + 0.2;
        if (atTop && c.grounded) {
          const since = onTop.get(id) ?? t;
          onTop.set(id, since);
          if (t - since >= LAVA.hold) {
            finished.push(id);
            finishTick.set(id, Math.round(t * 60));
            onTop.delete(id);
            best.set(id, LAVA.summit);
            ctx.setScore(id, LAVA.summit);
            ctx.emit({ k: 'finish', id, place: finished.length, x: c.px, y: c.py, z: c.pz });
            const P = LAVA.podium;
            const slot = finished.length - 1;
            ctx.teleport(id, { x: ARENA_ORIGIN.x + P.x - 2.4 + (slot % 4) * 1.6, y: OY + P.y + 1.2, z: ARENA_ORIGIN.z + P.z + (slot >= 4 ? 0.9 : -0.6) }, Math.atan2(-P.x, -P.z));
            changed = true;
            continue;
          }
        } else if (!atTop) onTop.delete(id);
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

      // --- status ---
      const lv = Math.floor(lavaRel);
      const head = finished.length ? `🏁 ${finished.length} oben · ` : '';
      const status = lavaRel >= LAVA.summit ? `${head}Der Gipfel ist verschluckt!`
        : lavaRel < 0 ? `${head}Auf den Gipfel! Die Lava kommt…`
          : `${head}Lava auf ${lv} m · Gipfel ${LAVA.summit} m`;
      if (status !== lastStatus) { lastStatus = status; ctx.setStatus(status); }
      if (changed) publish(ctx);
    },

    /** over when every place is decided: no climbers left (or only one while others competed) */
    done(ctx) {
      return climbers(ctx).length <= (ctx.players.length > 1 ? 1 : 0);
    },

    /** finish order (same tick = shared place), then climbers by height, then eliminated by time of elimination (same moment = tie) */
    ranking(ctx) {
      const key = (id: number) => {
        const f = finishTick.get(id);
        if (f !== undefined) return 3e12 - f * 1e6;
        return (ctx.isOut(id) ? Math.round((outAt.get(id) ?? 0) * 60) * 100 : 1e12) + ctx.score(id);
      };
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
