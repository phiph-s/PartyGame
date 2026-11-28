import { ATOLL } from '@party/shared/maps/atoll.ts';
import { damp } from '@party/shared/spring.ts';
import type { MapView, MapViewCtx } from './index.ts';

/** Mini-Atoll: the Flutsteg sinks below the water at high tide and comes back up after. */
export function createAtollView(ctx: MapViewCtx): Partial<MapView> {
  const planks = [...ctx.tagged.entries()].filter(([k]) => k.startsWith('flut:')).map(([k, m]) => ({ m, i: Number(k.split(':')[1]) }));
  let target = 0, y = 0, first = true;
  return {
    setBlocked(b) {
      target = b.includes(ATOLL.gate) ? -1.3 : 0;
      if (first) { y = target; first = false; }
    },
    update(dt, t) {
      y = damp(y, target, 1.2, dt);
      for (const p of planks) {
        // planks bob a little while flooded, staggered along the walkway
        const lag = Math.min(1, Math.max(0, (y / -1.3) * 1.4 - p.i * 0.02));
        p.m.position.y = -1.3 * lag + (target < 0 ? Math.sin(t * 1.5 + p.i) * 0.05 : 0);
      }
    },
  };
}
