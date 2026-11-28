import { COINRAIN, CR_BIG, CR_BOMB, CR_COIN, coinrain, coinrainGround, coinrainY } from '@party/shared/minigames/coinrain.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

interface Item { id: number; kind: number; x: number; z: number; gy: number; t0: number }

/** Münzregen: collect falling coins, avoid the bombs. Highest score wins. */
export function createCoinrain(): MinigameServer {
  const items: Item[] = [];
  let nextId = 1, nextSpawn = 0.6, dirty = true, rushAnnounced = false;

  const publish = (ctx: MinigameContext) => {
    // compact: [id, kind, x, z, groundY, spawnTime] (rounded)
    ctx.setState({ it: items.map((i) => [i.id, i.kind, +i.x.toFixed(2), +i.z.toFixed(2), +i.gy.toFixed(2), +i.t0.toFixed(3)]) });
    dirty = false;
  };

  const spawn = (ctx: MinigameContext) => {
    const { x: ox, z: oz } = ARENA_ORIGIN;
    const progress = Math.min(1, ctx.time / coinrain.info.duration);
    // random spot, uniformly over the disc, away from the outermost rim
    for (let tries = 0; tries < 6; tries++) {
      const a = ctx.rnd() * Math.PI * 2, r = Math.sqrt(ctx.rnd()) * (COINRAIN.arenaRadius - 1.2);
      const x = ox + Math.cos(a) * r, z = oz + Math.sin(a) * r;
      if (items.some((i) => Math.hypot(i.x - x, i.z - z) < 1.2)) continue;
      const gy = coinrainGround(ctx.arena, x, z);
      if (gy === null) continue;
      const roll = ctx.rnd();
      const bombChance = 0.1 + progress * 0.12;
      const kind = roll < bombChance ? CR_BOMB : roll < bombChance + 0.1 ? CR_BIG : CR_COIN;
      const it: Item = { id: nextId++, kind, x, z, gy, t0: ctx.time };
      items.push(it);
      ctx.emit({ k: 's', i: it.id, t: kind, x: +x.toFixed(2), z: +z.toFixed(2), y: +gy.toFixed(2), s: +it.t0.toFixed(3) });
      dirty = true;
      return;
    }
  };

  const explode = (ctx: MinigameContext, it: Item) => {
    const hits: number[] = [];
    const by = it.gy + 0.35;
    for (const id of ctx.alive()) {
      const c = ctx.char(id);
      if (!c) continue;
      const dx = c.px - it.x, dz = c.pz - it.z, dy = c.py - by;
      const d = Math.hypot(dx, dz);
      if (d > COINRAIN.bombRadius || Math.abs(dy) > 2.2) continue;
      const k = 1 - d / COINRAIN.bombRadius * 0.5;
      const nx = d > 0.05 ? dx / d : Math.cos(ctx.rnd() * 6.28), nz = d > 0.05 ? dz / d : Math.sin(ctx.rnd() * 6.28);
      ctx.knockback(id, nx * 13 * k, 9 * k, nz * 13 * k, 0.6);
      const lose = Math.min(COINRAIN.bombPenalty, ctx.score(id));
      if (lose > 0) ctx.addScore(id, -lose);
      hits.push(id);
    }
    ctx.emit({ k: 'b', i: it.id, x: +it.x.toFixed(2), y: +by.toFixed(2), z: +it.z.toFixed(2), h: hits });
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      ctx.setStatus('Sammle die Münzen!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time, dur = coinrain.info.duration;
      // spawn rate grows over time and with the number of players
      if (t >= nextSpawn && t < dur - 1) {
        spawn(ctx);
        const progress = Math.min(1, t / dur);
        const perSec = (1.2 + progress * 2.6) * (0.7 + 0.12 * ctx.players.length);
        nextSpawn = t + (0.6 + ctx.rnd() * 0.8) / perSec;
      }
      if (!rushAnnounced && t > dur * 0.65) { rushAnnounced = true; ctx.setStatus('Goldrausch! Es regnet immer mehr!'); }

      for (let n = items.length - 1; n >= 0; n--) {
        const it = items[n];
        const landed = t - it.t0 >= COINRAIN.fallTime;
        if (it.kind === CR_BOMB) {
          if (landed) { explode(ctx, it); items.splice(n, 1); dirty = true; }
          continue;
        }
        if (t - it.t0 >= COINRAIN.fallTime + COINRAIN.lieTime) {
          items.splice(n, 1); dirty = true;
          ctx.emit({ k: 'x', i: it.id });
          continue;
        }
        // pickup: first (closest) alive player touching it
        const y = coinrainY(it.gy, it.t0, t);
        let best = -1, bestD: number = COINRAIN.pickRadius;
        for (const id of ctx.alive()) {
          const c = ctx.char(id);
          if (!c || Math.abs(c.py - y) > 1.25) continue;
          const d = Math.hypot(c.px - it.x, c.pz - it.z);
          if (d < bestD) { bestD = d; best = id; }
        }
        if (best >= 0) {
          const v = it.kind === CR_BIG ? COINRAIN.bigValue : 1;
          ctx.addScore(best, v);
          items.splice(n, 1); dirty = true;
          ctx.emit({ k: 'c', i: it.id, by: best, v, x: +it.x.toFixed(2), y: +y.toFixed(2), z: +it.z.toFixed(2) });
        }
      }
      if (dirty) publish(ctx);
    },

    fell(ctx) {
      // no elimination: back onto a random spawn point
      const s = ctx.arena.spawns[Math.floor(ctx.rnd() * ctx.arena.spawns.length)];
      return { x: s.x, y: s.y + 0.5, z: s.z };
    },
  };
}
