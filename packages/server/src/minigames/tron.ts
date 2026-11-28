import { BTN_JUMP } from '@party/shared/input.ts';
import { VEH_CYCLE } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { TRON, TronTrails, tronHalf, tronSpawnHeading } from '@party/shared/minigames/tron.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Lichtrenner: everyone rides a light cycle (VEH_CYCLE cruises by itself, A/D steer, Space = short
 * turbo with cooldown). Trails are polylines (TronTrails): a new point whenever the heading turned
 * a little (or after a long straight), collision is analytic each tick (swept cycle vs. segments).
 * Touching any trail, another cycle head-on, or the (shrinking) border = out. Last one riding wins.
 *
 * Public state: { r: {id: boostReadyAt} }
 * Events: { k:'p', p: [id, x, z, ...] } new trail points (in order) · { k:'x', id, x, z, by } crash
 *   (by: trail owner, -2 border, -3 head-on) · { k:'boost', id }
 */
export function createTron(): MinigameServer {
  const trails = new TronTrails();
  const heads = new Map<number, { x: number; z: number }>();
  const prev = new Map<number, { x: number; z: number }>();
  const commitHd = new Map<number, number>();
  const ready = new Map<number, number>();
  let pts: number[] = [];
  const r2 = (v: number) => Math.round(v * 100) / 100;

  const addPoint = (id: number, x: number, z: number, hd: number) => {
    x = r2(x); z = r2(z);
    trails.add(id, x, z);
    commitHd.set(id, hd);
    pts.push(id, x, z);
  };

  const publish = (ctx: MinigameContext) => ctx.setState({ r: Object.fromEntries(ready) });

  return {
    rankingMode: 'survival',

    start(ctx) {
      for (const id of ctx.players) {
        const c = ctx.char(id);
        if (!c) continue;
        const hd = tronSpawnHeading(c.px, c.pz);
        ctx.vehicle(id, VEH_CYCLE, hd);
        addPoint(id, c.px, c.pz, hd);
        heads.set(id, { x: c.px, z: c.pz });
        prev.set(id, { x: c.px, z: c.pz });
        ready.set(id, 1.5);
      }
      ctx.setStatus('');
      publish(ctx);
    },

    input(ctx, id, f, p) {
      if (!(f.buttons & BTN_JUMP) || (p?.buttons ?? 0) & BTN_JUMP) return;
      if (ctx.time < (ready.get(id) ?? 0)) return;
      ctx.boost(id, TRON.boost);
      ready.set(id, Math.round((ctx.time + TRON.boostCd) * 100) / 100);
      ctx.emit({ k: 'boost', id });
      publish(ctx);
    },

    tick(ctx) {
      const half = tronHalf(ctx.time);
      const alive = ctx.alive();
      for (const id of alive) {
        const c = ctx.char(id);
        if (c) { const h = heads.get(id)!; h.x = c.px; h.z = c.pz; }
      }
      // collisions: decide for everyone first, then eliminate (simultaneous crashes are fair)
      const crashed: { id: number; by: number }[] = [];
      for (const id of alive) {
        const c = ctx.char(id);
        const p0 = prev.get(id), h = heads.get(id);
        if (!c || !p0 || !h) continue;
        let by = -1;
        const m = half - 0.3;
        if (Math.abs(h.x - ARENA_ORIGIN.x) > m || Math.abs(h.z - ARENA_ORIGIN.z) > m) by = -2;
        if (by === -1) by = trails.hit(id, p0.x, p0.z, h.x, h.z, heads);
        if (by === -1) {
          for (const o of alive) {
            if (o === id) continue;
            const q = heads.get(o)!;
            if (Math.hypot(q.x - h.x, q.z - h.z) < TRON.headR) { by = -3; break; }
          }
        }
        if (by !== -1) crashed.push({ id, by });
      }
      for (const { id, by } of crashed) {
        const h = heads.get(id)!;
        addPoint(id, h.x, h.z, 0);
        ctx.emit({ k: 'x', id, x: r2(h.x), z: r2(h.z), by });
        heads.delete(id);
        ctx.eliminate(id);
      }
      // new trail points
      for (const id of ctx.alive()) {
        const c = ctx.char(id), h = heads.get(id);
        if (!c || !h) continue;
        const d = Math.hypot(h.x - trails.lastX(id), h.z - trails.lastZ(id));
        let turned = c.hd - (commitHd.get(id) ?? c.hd);
        turned = Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned)));
        if (d >= TRON.maxSeg || (d >= TRON.minSeg && turned >= TRON.turnCommit)) addPoint(id, h.x, h.z, c.hd);
        prev.get(id)!.x = h.x; prev.get(id)!.z = h.z;
      }
      for (const id of [...heads.keys()]) if (ctx.isOut(id)) heads.delete(id); // disconnected
      if (pts.length) { ctx.emit({ k: 'p', p: pts }); pts = []; }
      const t = ctx.time;
      ctx.setStatus(t < TRON.shrinkStart - 4 ? '' : t < TRON.shrinkStart ? 'Gleich schrumpft die Arena!' : t < TRON.shrinkEnd ? 'Die Arena schrumpft!' : '');
    },

    fell() { return null; },
  };
}
