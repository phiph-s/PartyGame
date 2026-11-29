import {
  TDM, TDM_MODE_NAME, TEAM_NAME, tdm, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmTeamSpawns, tdmWeapon,
  type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import { farthestSpawn, groupBy, Guns } from './guns.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Teamkampf: hitscan team deathmatch on top of the shared gun rules (./guns.ts).
 * - teams by participant index (tdmTeamOf), smaller team gets more HP (tdmMaxHp)
 * - shots pass through teammates; respawn after 2 s on the own base at the spot farthest from
 *   enemies, with 1.6 s spawn protection
 * - first team to tdmTarget kills wins, otherwise most kills after the time
 *
 * Public state: { s:[red,blue], ...Guns.state (hp, w, d, p, k, x) } · events: see guns.ts
 */
export function createTdm(): MinigameServer {
  const team = new Map<number, number>();
  const teamScore = [0, 0];
  let mode: TdmMode = 'normal';
  let target = 10;
  let guns: Guns | null = null;

  const status = (ctx: MinigameContext) => {
    ctx.setStatus(`${TDM_MODE_NAME[mode]} · ${TEAM_NAME[0]} ${teamScore[0]} : ${teamScore[1]} ${TEAM_NAME[1]} · Ziel ${target}`);
  };

  const publish = (ctx: MinigameContext) => {
    if (!guns?.dirty) return;
    guns.dirty = false;
    ctx.setState({ s: teamScore, ...guns.state(ctx) });
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      mode = tdmModeOf(ctx.arena);
      target = tdmTarget(ctx.players);
      teamScore[0] = teamScore[1] = 0;
      team.clear();
      for (const id of ctx.players) team.set(id, tdmTeamOf(ctx.players, id));
      const g: Guns = new Guns({
        weapon: (w) => tdmWeapon(mode, w),
        loadout: tdmLoadout(mode),
        respawn: TDM.respawn,
        protect: TDM.protect,
        duration: tdm.info.duration,
        stats: true,
        canHit: (by, v) => team.get(by) !== team.get(v),
        spawn: (c, id) => {
          const tm = team.get(id) ?? 0;
          return { p: farthestSpawn(c, g, tdmTeamSpawns(tm), (o) => team.get(o) !== tm), yaw: tm === 0 ? Math.PI / 2 : -Math.PI / 2 };
        },
        onKill: (c, victim, by) => {
          if (by !== victim && team.has(by)) teamScore[team.get(by)!]++;
          status(c);
        },
      });
      guns = g;
      g.start(ctx, (id) => tdmMaxHp(ctx.players, team.get(id) ?? 0));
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
      // should not happen (walls), but just in case: back to the own base, counts as a death
      return guns?.fell(ctx, id) ?? ctx.arena.spawns[0];
    },

    done() {
      return teamScore[0] >= target || teamScore[1] >= target;
    },

    ranking(ctx) {
      const red = ctx.players.filter((id) => team.get(id) === 0);
      const blue = ctx.players.filter((id) => team.get(id) === 1);
      if (teamScore[0] !== teamScore[1]) {
        const [win, lose] = teamScore[0] > teamScore[1] ? [red, blue] : [blue, red];
        return [win, lose].filter((g) => g.length);
      }
      // draw: by individual kills (fewer deaths break ties)
      const key = (id: number) => (guns?.ps.get(id)?.kills ?? 0) * 100 - (guns?.ps.get(id)?.deaths ?? 0);
      return groupBy(ctx.players, key);
    },
  };
}

