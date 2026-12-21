import {
  TDM, TDM_MODE_HINT, TDM_MODE_NAME, TEAM_COLOR, TEAM_NAME, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmWeapon,
  W_MG, W_RIFLE, type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import { GunView, type GunEvent, type GunState } from './guns.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Teamkampf view: the shared gun view (./guns.ts: viewmodel, scope/ADS, tracers, hitmarkers,
 * markers in team color, HP bar, kill feed, death cam) plus the team score bar and the intro mode banner.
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
        weaponLabel: (w) => (w === W_RIFLE ? (mode === 'sniper' ? '🎯 Scharfschützengewehr' : '🎯 Gewehr') : w === W_MG ? '🔥 MG' : '💥 Schrotflinte'),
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
      let scoreEl: HTMLDivElement | null = null, bannerEl: HTMLDivElement | null = null;
      let lastScoreHtml = '';
      return {
        mount(sc) {
          myTeam = teamOf(sc, sc.myId);
          g.mount(sc);
          const root = g.root;
          if (!root) return;
          scoreEl = document.createElement('div');
          scoreEl.style.cssText = 'position:absolute;top:150px;left:50%;transform:translateX(-50%);display:flex;gap:6px;align-items:center;font:800 22px system-ui,sans-serif;color:#fff;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
          bannerEl = document.createElement('div');
          bannerEl.style.cssText = 'position:absolute;top:27%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;text-shadow:0 3px 8px rgba(0,0,0,0.6);transition:opacity 0.4s;';
          bannerEl.innerHTML = `<div style="font:900 40px system-ui,sans-serif;letter-spacing:1px">${TDM_MODE_NAME[mode]}</div>` +
            `<div style="font:700 18px system-ui,sans-serif;margin-top:4px">${TDM_MODE_HINT[mode]}</div>` +
            `<div style="display:inline-block;margin-top:10px;padding:5px 16px;border-radius:14px;background:${TEAM_COLOR[myTeam]};font:800 18px system-ui,sans-serif">Du bist Team ${TEAM_NAME[myTeam]}</div>`;
          root.append(scoreEl, bannerEl);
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
          if (bannerEl) bannerEl.style.opacity = meta.stage === 'play' && t < 3 ? '1' : '0'; // not over the intro card
          const sco = st?.s ?? [0, 0];
          const target = tdmTarget(meta.participants);
          const box = (team: number) => `<span style="background:${TEAM_COLOR[team]};padding:3px 14px;border-radius:10px;min-width:44px;text-align:center;${team === myTeam ? 'outline:3px solid #fff;' : ''}">${TEAM_NAME[team]} ${sco[team]}</span>`;
          const scoreHtml = `${box(0)}<span style="font-size:14px;opacity:0.9">bis ${target}</span>${box(1)}`;
          if (scoreHtml !== lastScoreHtml && scoreEl) { scoreEl.innerHTML = scoreHtml; lastScoreHtml = scoreHtml; }
        },
        camera(sc, me) { return g.camera(sc, me); },
        hud(sc) {
          const team = TEAM_NAME[myTeam];
          if (sc.meta().stage !== 'play') return `${TDM_MODE_NAME[mode]} · Du bist Team ${team}`;
          const k = st?.k[String(sc.myId)] ?? 0, d = st?.x[String(sc.myId)] ?? 0;
          return `Team ${team} · ${k} Abschüsse · ${d} Tode`;
        },
        dispose(sc) { g.dispose(sc); scoreEl = bannerEl = null; },
      };
    },

    dispose() {
      guns?.dispose();
      guns = null;
      st = null;
    },
  };
}
