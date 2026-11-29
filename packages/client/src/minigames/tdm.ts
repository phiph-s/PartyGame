import {
  TDM, TDM_MODE_HINT, TDM_MODE_NAME, TEAM_COLOR, TEAM_NAME, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmWeapon,
  W_RIFLE, type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import { GunView, type GunEvent, type GunState } from './guns.ts';
import type { MgViewContext, MinigameView } from './types.ts';

/*
 * Teamkampf view: the shared gun view (./guns.ts: viewmodel, scope/ADS, tracers, hitmarkers,
 * markers in team color, HP bar, kill feed, death cam) plus the team score bar and the intro mode banner.
 */

interface TState extends GunState {
  s: [number, number];
  k: Record<string, number>;
  x: Record<string, number>;
}

export function createTdmView(): MinigameView {
  let mode: TdmMode = 'normal';
  let myTeam = 0;
  let st: TState | null = null;
  let guns: GunView | null = null;
  let scoreEl: HTMLDivElement | null = null, bannerEl: HTMLDivElement | null = null;
  let lastScoreHtml = '';
  const teamOf = (ctx: MgViewContext, id: number) => tdmTeamOf(ctx.meta().participants, id);

  return {
    mount(ctx) {
      mode = tdmModeOf(ctx.arena);
      myTeam = teamOf(ctx, ctx.myId);
      guns = new GunView({
        weapon: (w) => tdmWeapon(mode, w),
        loadout: tdmLoadout(mode),
        respawn: TDM.respawn,
        color: (c, id) => TEAM_COLOR[teamOf(c, id)],
        canHit: (c, id) => teamOf(c, id) !== myTeam,
        maxHp: (c) => tdmMaxHp(c.meta().participants, myTeam),
        hpColor: () => TEAM_COLOR[myTeam],
        weaponLabel: (w) => (w === W_RIFLE ? (mode === 'sniper' ? '🎯 Scharfschützengewehr' : '🎯 Gewehr') : '💥 Schrotflinte'),
        heavyRifle: mode === 'sniper',
      });
      guns.mount(ctx);
      const root = guns.root;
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

    state(_ctx, s) {
      st = s as TState;
      guns?.state(st);
    },

    event(ctx, e) {
      if (!guns) return;
      guns.event(ctx, e);
      const ev = e as GunEvent;
      // a teammate scored
      if (ev.k === 'k' && ev.by !== undefined && ev.by !== ctx.myId && ev.by !== ev.v && teamOf(ctx, ev.by) === myTeam) {
        ctx.audio.play('coin', { gain: 0.35, pitch: 0.9 });
      }
    },

    action(ctx, a, slot) {
      guns?.action(ctx, a, slot);
    },

    update(ctx, dt) {
      if (!guns) return;
      guns.update(ctx, dt);
      const meta = ctx.meta();
      const t = ctx.playTime();
      if (bannerEl) bannerEl.style.opacity = meta.stage === 'play' && t < 3 ? '1' : '0'; // not over the intro card
      const sc = st?.s ?? [0, 0];
      const target = tdmTarget(meta.participants);
      const box = (team: number) => `<span style="background:${TEAM_COLOR[team]};padding:3px 14px;border-radius:10px;min-width:44px;text-align:center;${team === myTeam ? 'outline:3px solid #fff;' : ''}">${TEAM_NAME[team]} ${sc[team]}</span>`;
      const scoreHtml = `${box(0)}<span style="font-size:14px;opacity:0.9">bis ${target}</span>${box(1)}`;
      if (scoreHtml !== lastScoreHtml && scoreEl) { scoreEl.innerHTML = scoreHtml; lastScoreHtml = scoreHtml; }
    },

    camera(ctx, me) {
      return guns ? guns.camera(ctx, me) : null;
    },

    hud(ctx) {
      const meta = ctx.meta();
      const team = TEAM_NAME[myTeam];
      if (meta.stage !== 'play') return `${TDM_MODE_NAME[mode]} · Du bist Team ${team}`;
      const k = st?.k[String(ctx.myId)] ?? 0, d = st?.x[String(ctx.myId)] ?? 0;
      return `Team ${team} · ${k} Abschüsse · ${d} Tode`;
    },

    dispose() {
      guns?.dispose();
      guns = null;
      st = null;
      scoreEl = bannerEl = null;
      lastScoreHtml = '';
    },
  };
}
