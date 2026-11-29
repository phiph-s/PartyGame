import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { DM, dm, dmSpawns, dmTarget } from '@party/shared/minigames/dm.ts';
import { stdWeapon, W_RIFLE, W_SHOTGUN } from '@party/shared/minigames/guns.ts';
import { farthestSpawn, groupBy, Guns } from './guns.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Deathmatch: free-for-all with the shared gun rules (./guns.ts): rifle + shotgun, respawn after 2 s
 * at the spawn farthest from everyone else, 1.6 s spawn protection. First to dmTarget(n) kills wins,
 * otherwise most kills (then fewer deaths) after the time.
 *
 * Public state: Guns.state (hp, w, d, p, k, x) · events: see guns.ts
 */
export function createDm(): MinigameServer {
  let guns: Guns | null = null;
  let target = 10;
  const spawns = dmSpawns();

  const status = (ctx: MinigameContext) => {
    let best = 0;
    for (const s of guns?.ps.values() ?? []) best = Math.max(best, s.kills);
    ctx.setStatus(`Jeder gegen jeden · Ziel ${target} · Bestwert ${best}`);
  };

  const publish = (ctx: MinigameContext) => {
    if (!guns?.dirty) return;
    guns.dirty = false;
    ctx.setState(guns.state(ctx));
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      target = dmTarget(ctx.players.length);
      const g: Guns = new Guns({
        weapon: stdWeapon,
        loadout: [W_RIFLE, W_SHOTGUN],
        respawn: DM.respawn,
        protect: DM.protect,
        duration: dm.info.duration,
        stats: true,
        spawn: (c, id) => {
          const p = farthestSpawn(c, g, spawns, (o) => o !== id);
          return { p, yaw: Math.atan2(ARENA_ORIGIN.x - p.x, ARENA_ORIGIN.z - p.z) };
        },
        onKill: (c) => status(c),
      });
      guns = g;
      g.start(ctx, () => DM.hp);
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      guns?.tick(ctx);
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      guns?.input(ctx, id, f, prev);
    },

    message(ctx, id, d) {
      guns?.message(ctx, id, d);
    },

    fell(ctx, id) {
      return guns?.fell(ctx, id) ?? ctx.arena.spawns[0];
    },

    done() {
      for (const s of guns?.ps.values() ?? []) if (s.kills >= target) return true;
      return false;
    },

    ranking(ctx) {
      const key = (id: number) => (guns?.ps.get(id)?.kills ?? 0) * 1000 - (guns?.ps.get(id)?.deaths ?? 0);
      return groupBy(ctx.players, key);
    },
  };
}
