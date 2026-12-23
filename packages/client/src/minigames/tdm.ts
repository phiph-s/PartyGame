import {
  TDM, TDM_MODE_HINT, TDM_MODE_NAME, TEAM_COLOR, TEAM_NAME, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmWeapon,
  W_MG, W_RIFLE, type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import { esc, GunView, type GunEvent, type GunState } from './guns.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Teamkampf view: the shared gun view (./guns.ts: viewmodel, scope/ADS, tracers, hitmarkers,
 * markers in team color, HUD, kill feed, death cam) plus the team scores in the match bar, the team list
 * and the intro mode banner.
 * Split-screen ready: everything per player (team, HUD, gun) lives in the SeatView.
 */

interface TState extends GunState {
  s: [number, number];
  k: Record<string, number>;
  x: Record<string, number>;
}

export function createTdmView(): MinigameView {
  let mode: TdmMode = 'normal';
  let st: TState | null = null;
  let guns: GunView | null = null;
  const teamOf = (ctx: MgViewContext, id: number) => tdmTeamOf(ctx.meta().participants, id);

  return {
    reloads: true,
    mount(ctx) {
      mode = tdmModeOf(ctx.arena);
      // opts get the asking seat's context: `c.myId` is that player
      guns = new GunView({
        weapon: (w) => tdmWeapon(mode, w),
        loadout: tdmLoadout(mode),
        respawn: TDM.respawn,
        color: (c, id) => TEAM_COLOR[teamOf(c, id)],
        canHit: (c, id) => teamOf(c, id) !== teamOf(c, c.myId),
        maxHp: (c) => tdmMaxHp(c.meta().participants, teamOf(c, c.myId)),
        hpColor: (c) => TEAM_COLOR[teamOf(c, c.myId)],
        weaponLabel: (w) => (w === W_RIFLE ? (mode === 'sniper' ? 'Scharfschützengewehr' : 'Gewehr') : w === W_MG ? 'MG' : 'Schrotflinte'),
        heavyRifle: mode === 'sniper',
      });
      guns.mount(ctx);
    },

    state(_ctx, s) {
      st = s as TState;
      guns?.state(st);
    },

    event(ctx, e) {
      guns?.event(ctx, e);
    },

    update(ctx, dt) {
      guns?.update(ctx, dt);
    },

    seat(): SeatView {
      const g = guns!.seat();
      let myTeam = 0;
      let bannerEl: HTMLDivElement | null = null;
      return {
        mount(sc) {
          myTeam = teamOf(sc, sc.myId);
          g.mount(sc);
          if (!g.root) return;
          bannerEl = document.createElement('div');
          bannerEl.className = 'gh-banner';
          bannerEl.innerHTML = `<div class="gh-btitle">${TDM_MODE_NAME[mode]}</div>` +
            `<div class="gh-bsub">${TDM_MODE_HINT[mode]}</div>` +
            `<div class="gh-bchip" style="--c:${TEAM_COLOR[myTeam]}">Du bist Team ${TEAM_NAME[myTeam]}</div>`;
          g.root.append(bannerEl);
        },
        event(sc, e) {
          g.event(sc, e);
          const ev = e as GunEvent;
          // a teammate scored
          if (ev.k === 'k' && ev.by !== undefined && ev.by !== sc.myId && ev.by !== ev.v && teamOf(sc, ev.by) === myTeam) {
            sc.audio.play('coin', { gain: 0.35, pitch: 0.9 });
          }
        },
        action(sc, a, slot) { g.action(sc, a, slot); },
        update(sc, dt) {
          g.update(sc, dt);
          const meta = sc.meta();
          const t = sc.playTime();
          bannerEl?.classList.toggle('show', meta.stage === 'play' && t > 0.9 && t < 3.8); // after the "LOS!"
          if (!g.hud) return;
          const sco = st?.s ?? [0, 0];
          const side = (team: number) => ({ label: TEAM_NAME[team], value: sco[team], color: TEAM_COLOR[team], me: team === myTeam });
          g.hud.match(side(0), side(1), `bis ${tdmTarget(meta.participants)}`);
          const k = (id: number) => st?.k?.[String(id)] ?? 0, x = (id: number) => st?.x?.[String(id)] ?? 0;
          const ids = [...meta.participants].sort((a, b) => teamOf(sc, a) - teamOf(sc, b) || k(b) - k(a) || x(a) - x(b));
          g.hud.scoreboard('Teams', ids.map((id) => ({ name: esc(sc.name(id)), color: TEAM_COLOR[teamOf(sc, id)], kills: k(id), deaths: x(id), me: id === sc.myId })));
        },
        camera(sc, me) { return g.camera(sc, me); },
        dispose(sc) { g.dispose(sc); bannerEl = null; },
      };
    },

    dispose() {
      guns?.dispose();
      guns = null;
      st = null;
    },
  };
}
