import { CRUMBLE } from '@party/shared/minigames/crumble.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Bröckelboden: tiles you stand on crumble; last one standing wins. */
export function createCrumble(): MinigameServer {
  /** tile index -> seconds when it was first stepped on */
  const touched = new Map<number, number>();
  let tiles: number[] = [];
  let nextRandom = 0;

  const publish = (ctx: MinigameContext) => {
    // which tiles are shaking (stepped on, not yet gone) -> client wobbles them
    ctx.setState({ shaking: [...touched.keys()].filter((i) => ctx.isObjectOn(i)) });
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      tiles = ctx.arena.objects.map((o, i) => (o.tag === 'tile' ? i : -1)).filter((i) => i >= 0);
      ctx.setStatus('Bleib in Bewegung!');
      publish(ctx);
    },

    tick(ctx) {
      let changed = false;
      // stepping on a tile starts its timer
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c || !c.grounded) continue;
        let best = -1, bestD: number = CRUMBLE.tileRadius;
        for (const i of tiles) {
          if (!ctx.isObjectOn(i)) continue;
          const o = ctx.arena.objects[i];
          const d = Math.hypot(c.px - o.x, c.pz - o.z);
          if (d < bestD && c.py > o.y) { bestD = d; best = i; }
        }
        if (best >= 0 && !touched.has(best)) { touched.set(best, ctx.time); changed = true; }
      }
      // sudden death: random untouched tiles start crumbling too
      if (ctx.time > CRUMBLE.suddenDeathAt && ctx.time >= nextRandom) {
        nextRandom = ctx.time + Math.max(0.12, 0.6 - (ctx.time - CRUMBLE.suddenDeathAt) * 0.015); // bigger floor: drop faster
        const candidates = tiles.filter((i) => ctx.isObjectOn(i) && !touched.has(i));
        if (candidates.length) { touched.set(candidates[Math.floor(ctx.rnd() * candidates.length)], ctx.time); changed = true; }
        if (ctx.time > CRUMBLE.suddenDeathAt) ctx.setStatus('Der Boden zerfällt!');
      }
      for (const [i, t] of touched) {
        if (ctx.isObjectOn(i) && ctx.time - t >= CRUMBLE.crumbleDelay) {
          ctx.setObject(i, false);
          ctx.emit({ k: 'fall', i });
          changed = true;
        }
      }
      if (changed) publish(ctx);
    },
  };
}
