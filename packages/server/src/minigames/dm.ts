import { BTN_RELOAD } from '@party/shared/input.ts';
import { EYE_OFFSET } from '@party/shared/movement.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { DM, dm, dmTarget } from '@party/shared/minigames/dm.ts';
import { DM_MAP_NAME, dmMapOf } from '@party/shared/minigames/dm-maps.ts';
import { STD_LOADOUT, stdWeapon } from '@party/shared/minigames/guns.ts';
import { groupBy, Guns } from './guns.ts';
import { Turrets } from './turrets.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** a spawn well away from everyone and out of their sight if possible, picked with some chance */
function dmSpawn(ctx: MinigameContext, guns: Guns, id: number): Vec3 {
  let best = ctx.arena.spawns[0], bestScore = -Infinity;
  const enemies = [...guns.ps.keys()].filter((o) => o !== id && !guns.isDead(ctx, o)).map((o) => ctx.char(o)!).filter(Boolean);
  for (const p of ctx.arena.spawns) {
    let dmin = 40, seen = 0;
    for (const c of enemies) {
      const dx = p.x - c.px, dy = p.y - c.py, dz = p.z - c.pz, dist = Math.hypot(dx, dy, dz);
      dmin = Math.min(dmin, dist);
      if (!seen && dist > 0.1 && ctx.blockedDistance({ x: c.px, y: c.py + EYE_OFFSET, z: c.pz }, { x: dx / dist, y: (dy - EYE_OFFSET) / dist, z: dz / dist }, dist) >= dist - 0.5) seen = 1;
    }
    const score = Math.min(dmin, 24) - seen * 12 + ctx.rnd() * 9;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

/**
 * Deathmatch: free-for-all with the shared gun rules (./guns.ts) and mounted guns (./turrets.ts),
 * respawn after 2 s away from everyone else, 1.6 s spawn protection. First to dmTarget(n) kills wins,
 * otherwise most kills (then fewer deaths) after the time.
 *
 * Public state: Guns.state (hp, w, d, p, k, x) + tu: Turrets.state · events: see guns.ts, turrets.ts
 */
export function createDm(): MinigameServer {
  let guns: Guns | null = null;
  let turrets: Turrets | null = null;
  let target = 10;
  let map = '';
  // pad X uses a turret and reloads: no reload while mounted or right after using one
  const noReload = new Map<number, number>();

  const status = (ctx: MinigameContext) => {
    let best = 0;
    for (const s of guns?.ps.values() ?? []) best = Math.max(best, s.kills);
    ctx.setStatus(`${map} · Ziel ${target} · Bestwert ${best}`);
  };

  const publish = (ctx: MinigameContext) => {
    if (!guns || !turrets || (!guns.dirty && !turrets.dirty)) return;
    guns.dirty = turrets.dirty = false;
    ctx.setState({ ...guns.state(ctx), tu: turrets.state() });
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      target = dmTarget(ctx.players.length);
      noReload.clear();
      map = DM_MAP_NAME[dmMapOf(ctx.arena)];
      const g: Guns = new Guns({
        weapon: stdWeapon,
        loadout: STD_LOADOUT,
        respawn: DM.respawn,
        protect: DM.protect,
        duration: dm.info.duration,
        stats: true,
        spawn: (c, id) => {
          const p = dmSpawn(c, g, id);
          return { p, yaw: Math.atan2(ARENA_ORIGIN.x - p.x, ARENA_ORIGIN.z - p.z) };
        },
        onKill: (c) => status(c),
        canFire: (_c, id) => (turrets?.mounted(id) ?? -1) < 0,
        blocked: (o, d, max, by) => turrets?.shield(o, d, max, by) ?? Infinity,
      });
      guns = g;
      turrets = new Turrets(ctx.arena.turrets ?? [], g);
      g.start(ctx, () => DM.hp);
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      guns?.tick(ctx);
      turrets?.tick(ctx, dm.info.duration);
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      const muted = (turrets?.mounted(id) ?? -1) >= 0 || (noReload.get(id) ?? 0) > ctx.time;
      guns?.input(ctx, id, muted ? { ...f, buttons: f.buttons & ~BTN_RELOAD } : f, prev);
      turrets?.input(ctx, id, f, prev);
    },

    message(ctx, id, d) {
      if (turrets?.message(ctx, id, d)) noReload.set(id, ctx.time + 0.25);
      else guns?.message(ctx, id, d);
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
