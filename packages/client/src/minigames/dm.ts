import { DM, dmTarget } from '@party/shared/minigames/dm.ts';
import { STD_LOADOUT, stdWeapon } from '@party/shared/minigames/guns.ts';
import { DM_MAP_NAME, dmMapOf } from '@party/shared/minigames/dm-maps.ts';
import { esc, GunView, type GunState } from './guns.ts';
import { createTurretView, type TurretState, type TurretView } from './turrets.ts';
import type { MinigameView, SeatView } from './types.ts';

/*
 * Deathmatch view: the shared gun view (./guns.ts) with every player marked in their own color and the
 * mounted guns (./turrets.ts), plus a live leaderboard (kills / deaths), own vs. leader in the match bar
 * and an intro banner.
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
    reloads: true,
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
      let bannerEl: HTMLDivElement | null = null;
      return {
        mount(sc) {
          g.mount(sc);
          if (!g.root) return;
          bannerEl = document.createElement('div');
          bannerEl.className = 'gh-banner';
          bannerEl.innerHTML = '<div class="gh-bkicker">Jeder gegen jeden</div>' +
            `<div class="gh-btitle">${DM_MAP_NAME[dmMapOf(sc.arena)]}</div>` +
            `<div class="gh-bsub">Erster mit ${dmTarget(sc.meta().participants.length)} Abschüssen gewinnt</div>` +
            `<div class="gh-bchip" style="--c:${sc.color(sc.myId)}">Deine Farbe</div>`;
          g.root.append(bannerEl);
        },
        event(sc, e) { g.event(sc, e); },
        action(sc, a, slot) {
          if (tu.action(sc, a)) return true;
          g.action(sc, a, slot);
          return false;
        },
        update(sc, dt) {
          g.turretHud = tu.update(sc, dt, g.isDead(sc, sc.myId));
          g.update(sc, dt);
          const meta = sc.meta();
          const t = sc.playTime();
          bannerEl?.classList.toggle('show', meta.stage === 'play' && t > 0.9 && t < 3.8); // after the "LOS!"
          if (!g.hud) return;
          const k = (id: number) => st?.k?.[String(id)] ?? 0, x = (id: number) => st?.x?.[String(id)] ?? 0;
          const ids = [...meta.participants].sort((a, b) => k(b) - k(a) || x(a) - x(b));
          const rival = ids.find((id) => id !== sc.myId);
          g.hud.match(
            { label: 'Du', value: k(sc.myId), color: sc.color(sc.myId), me: true },
            rival === undefined ? null : { label: sc.name(rival), value: k(rival), color: sc.color(rival) },
            `Ziel ${dmTarget(meta.participants.length)}`,
          );
          g.hud.scoreboard('Rangliste', ids.map((id) => ({ name: esc(sc.name(id)), color: sc.color(id), kills: k(id), deaths: x(id), me: id === sc.myId })));
        },
        camera(sc, me) { return g.camera(sc, me); },
        dispose(sc) { g.dispose(); tu.dispose(sc); bannerEl = null; },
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
