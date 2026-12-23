import { DM, dmTarget } from '@party/shared/minigames/dm.ts';
import { STD_LOADOUT, stdWeapon } from '@party/shared/minigames/guns.ts';
import { DM_MAP_NAME, dmMapOf } from '@party/shared/minigames/dm-maps.ts';
import { esc, GunView, type GunState } from './guns.ts';
import { createTurretView, type TurretState, type TurretView } from './turrets.ts';
import type { MinigameView, SeatView } from './types.ts';

/*
 * Deathmatch view: the shared gun view (./guns.ts) with every player marked in their own color and the
 * mounted guns (./turrets.ts), plus a live leaderboard (kills / deaths) and an intro banner.
 * Split-screen ready (HUD + gun per seat).
 */

interface DState extends GunState {
  k?: Record<string, number>;
  x?: Record<string, number>;
  tu?: TurretState;
}

export function createDmView(): MinigameView {
  let st: DState | null = null;
  let guns: GunView | null = null;
  let turrets: TurretView | null = null;

  return {
    mount(ctx) {
      guns = new GunView({
        weapon: stdWeapon,
        loadout: STD_LOADOUT,
        respawn: DM.respawn,
        color: (c, id) => c.color(id),
        maxHp: () => DM.hp,
        hpColor: (c) => c.color(c.myId),
        canFire: (c) => (turrets?.mounted(c.myId) ?? -1) < 0,
        holstered: (_c, id) => (turrets?.mounted(id) ?? -1) >= 0,
      });
      guns.mount(ctx);
      turrets = createTurretView();
      turrets.mount(ctx);
    },

    state(_ctx, s) {
      st = s as DState;
      guns?.state(st);
      turrets?.state(st.tu);
    },

    event(ctx, e) {
      turrets?.event(ctx, e);
      guns?.event(ctx, e);
    },

    update(ctx, dt) {
      turrets?.update(ctx, dt);
      guns?.update(ctx, dt);
    },

    seat(): SeatView {
      const g = guns!.seat();
      const tu = turrets!.seat();
      let boardEl: HTMLDivElement | null = null, bannerEl: HTMLDivElement | null = null;
      let lastBoard = '';
      return {
        mount(sc) {
          g.mount(sc);
          tu.mount(sc);
          const root = g.root;
          if (!root) return;
          boardEl = document.createElement('div');
          boardEl.style.cssText = 'position:absolute;top:110px;left:16px;display:flex;flex-direction:column;gap:3px;font:700 14px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;';
          bannerEl = document.createElement('div');
          bannerEl.style.cssText = 'position:absolute;top:27%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;text-shadow:0 3px 8px rgba(0,0,0,0.6);transition:opacity 0.4s;';
          const target = dmTarget(sc.meta().participants.length);
          bannerEl.innerHTML = `<div style="font:900 40px system-ui,sans-serif;letter-spacing:1px">${DM_MAP_NAME[dmMapOf(sc.arena)]}</div>` +
            `<div style="font:700 18px system-ui,sans-serif;margin-top:4px">Erster mit ${target} Abschüssen gewinnt</div>` +
            `<div style="display:inline-block;margin-top:10px;padding:5px 16px;border-radius:14px;background:${sc.color(sc.myId)};font:800 18px system-ui,sans-serif;text-shadow:0 1px 3px rgba(0,0,0,0.6)">Deine Farbe</div>`;
          root.append(boardEl, bannerEl);
        },
        event(sc, e) { g.event(sc, e); },
        action(sc, a, slot) {
          if (tu.action(sc, a)) return true;
          g.action(sc, a, slot);
          return false;
        },
        update(sc, dt) {
          g.update(sc, dt);
          tu.update(sc, dt, g.isDead(sc, sc.myId));
          const meta = sc.meta();
          const t = sc.playTime();
          if (bannerEl) bannerEl.style.opacity = meta.stage === 'play' && t < 3 ? '1' : '0'; // not over the intro card
          if (!boardEl) return;
          const k = (id: number) => st?.k?.[String(id)] ?? 0, x = (id: number) => st?.x?.[String(id)] ?? 0;
          const ids = [...meta.participants].sort((a, b) => k(b) - k(a) || x(a) - x(b));
          const target = dmTarget(meta.participants.length);
          const html = `<div style="opacity:0.85;font-size:12px">Abschüsse · Ziel ${target}</div>` + ids.map((id) => {
            const me = id === sc.myId;
            return `<div style="display:flex;gap:8px;align-items:center;padding:2px 8px;border-radius:7px;background:${me ? 'rgba(255,255,255,0.22)' : 'rgba(14,20,36,0.55)'};min-width:150px">` +
              `<span style="width:10px;height:10px;border-radius:3px;background:${sc.color(id)};flex:none"></span>` +
              `<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:110px">${esc(sc.name(id))}</span>` +
              `<b>${k(id)}</b><span style="opacity:0.6;font-size:12px">/${x(id)}</span></div>`;
          }).join('');
          if (html !== lastBoard) { boardEl.innerHTML = html; lastBoard = html; }
        },
        camera(sc, me) { return g.camera(sc, me); },
        hud(sc) {
          if (sc.meta().stage !== 'play') return 'Jeder gegen jeden';
          const k = st?.k?.[String(sc.myId)] ?? 0, d = st?.x?.[String(sc.myId)] ?? 0;
          return `${k} Abschüsse · ${d} Tode`;
        },
        dispose(sc) { g.dispose(sc); tu.dispose(); boardEl = bannerEl = null; },
      };
    },

    dispose() {
      guns?.dispose();
      guns = null;
      turrets?.dispose();
      turrets = null;
      st = null;
    },
  };
}
