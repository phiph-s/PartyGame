import { DM, dmTarget } from '@party/shared/minigames/dm.ts';
import { stdWeapon, W_RIFLE, W_SHOTGUN } from '@party/shared/minigames/guns.ts';
import { esc, GunView, type GunState } from './guns.ts';
import type { MinigameView } from './types.ts';

/*
 * Deathmatch view: the shared gun view (./guns.ts) with every player marked in their own color,
 * plus a live leaderboard (kills / deaths) and an intro banner.
 */

interface DState extends GunState {
  k?: Record<string, number>;
  x?: Record<string, number>;
}

export function createDmView(): MinigameView {
  let st: DState | null = null;
  let guns: GunView | null = null;
  let boardEl: HTMLDivElement | null = null, bannerEl: HTMLDivElement | null = null;
  let lastBoard = '';

  return {
    mount(ctx) {
      guns = new GunView({
        weapon: stdWeapon,
        loadout: [W_RIFLE, W_SHOTGUN],
        respawn: DM.respawn,
        color: (c, id) => c.color(id),
        maxHp: () => DM.hp,
        hpColor: (c) => c.color(c.myId),
      });
      guns.mount(ctx);
      const root = guns.root;
      if (!root) return;
      boardEl = document.createElement('div');
      boardEl.style.cssText = 'position:absolute;top:110px;left:16px;display:flex;flex-direction:column;gap:3px;font:700 14px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;';
      bannerEl = document.createElement('div');
      bannerEl.style.cssText = 'position:absolute;top:27%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;text-shadow:0 3px 8px rgba(0,0,0,0.6);transition:opacity 0.4s;';
      const target = dmTarget(ctx.meta().participants.length);
      bannerEl.innerHTML = '<div style="font:900 40px system-ui,sans-serif;letter-spacing:1px">Jeder gegen jeden</div>' +
        `<div style="font:700 18px system-ui,sans-serif;margin-top:4px">Erster mit ${target} Abschüssen gewinnt</div>` +
        `<div style="display:inline-block;margin-top:10px;padding:5px 16px;border-radius:14px;background:${ctx.color(ctx.myId)};font:800 18px system-ui,sans-serif;text-shadow:0 1px 3px rgba(0,0,0,0.6)">Deine Farbe</div>`;
      root.append(boardEl, bannerEl);
    },

    state(_ctx, s) {
      st = s as DState;
      guns?.state(st);
    },

    event(ctx, e) {
      guns?.event(ctx, e);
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
      if (!boardEl) return;
      const k = (id: number) => st?.k?.[String(id)] ?? 0, x = (id: number) => st?.x?.[String(id)] ?? 0;
      const ids = [...meta.participants].sort((a, b) => k(b) - k(a) || x(a) - x(b));
      const target = dmTarget(meta.participants.length);
      const html = `<div style="opacity:0.85;font-size:12px">Abschüsse · Ziel ${target}</div>` + ids.map((id) => {
        const me = id === ctx.myId;
        return `<div style="display:flex;gap:8px;align-items:center;padding:2px 8px;border-radius:7px;background:${me ? 'rgba(255,255,255,0.22)' : 'rgba(14,20,36,0.55)'};min-width:150px">` +
          `<span style="width:10px;height:10px;border-radius:3px;background:${ctx.color(id)};flex:none"></span>` +
          `<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:110px">${esc(ctx.name(id))}</span>` +
          `<b>${k(id)}</b><span style="opacity:0.6;font-size:12px">/${x(id)}</span></div>`;
      }).join('');
      if (html !== lastBoard) { boardEl.innerHTML = html; lastBoard = html; }
    },

    camera(ctx, me) {
      return guns ? guns.camera(ctx, me) : null;
    },

    hud(ctx) {
      if (ctx.meta().stage !== 'play') return 'Jeder gegen jeden';
      const k = st?.k?.[String(ctx.myId)] ?? 0, d = st?.x?.[String(ctx.myId)] ?? 0;
      return `${k} Abschüsse · ${d} Tode`;
    },

    dispose() {
      guns?.dispose();
      guns = null;
      st = null;
      boardEl = bannerEl = null;
      lastBoard = '';
    },
  };
}
