import { TT_TRACK } from '@party/shared/minigames/timetrial.ts';
import { buildTrackMeshes, type TrackMeshes } from './timetrial-trackmesh.ts';
import type { CharState } from '@party/shared/movement.ts';
import { KartFeel, removeKartHudCss, Speedo } from './kart-hud.ts';
import type { MinigameView, SeatView } from './types.ts';

/** m:ss.cc */
export function fmtTime(ms: number) {
  const t = Math.max(0, ms);
  const m = Math.floor(t / 60000), s = Math.floor((t % 60000) / 1000), c = Math.floor((t % 1000) / 10);
  return `${m}:${s < 10 ? '0' : ''}${s}.${c < 10 ? '0' : ''}${c}`;
}
const fmtDiff = (ms: number) => `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(2)}`;

/** a small DOM overlay: big race clock + split popups (removed in dispose) */
export class RaceHud {
  root: HTMLDivElement;
  big: HTMLDivElement;
  sub: HTMLDivElement;
  pop: HTMLDivElement;
  private popT = 0;
  /** `parent`: a seat's HUD container (SeatContext.hudRoot) for split-screen ready views */
  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.style.cssText = 'position:fixed;left:50%;bottom:34px;transform:translateX(-50%);pointer-events:none;z-index:6;text-align:center;'
      + 'font-family:var(--font, system-ui, sans-serif);color:#fff;text-shadow:0 3px 0 rgba(0,0,0,.45);';
    this.big = document.createElement('div');
    this.big.style.cssText = 'font-size:40px;font-weight:900;font-variant-numeric:tabular-nums;letter-spacing:.02em;';
    this.sub = document.createElement('div');
    this.sub.style.cssText = 'font-size:16px;font-weight:800;opacity:.9;';
    this.pop = document.createElement('div');
    this.pop.style.cssText = 'position:fixed;left:50%;top:30%;transform:translate(-50%,-50%);pointer-events:none;z-index:6;text-align:center;'
      + 'font-family:var(--font, system-ui, sans-serif);font-size:30px;font-weight:900;color:#fff;text-shadow:0 3px 0 rgba(0,0,0,.5);'
      + 'padding:8px 22px;border-radius:16px;background:rgba(14,26,48,.55);opacity:0;transition:opacity .15s;font-variant-numeric:tabular-nums;';
    this.root.append(this.big, this.sub);
    parent.append(this.root, this.pop);
  }
  popup(html: string, secs = 2) {
    this.pop.innerHTML = html;
    this.pop.style.opacity = '1';
    this.pop.style.transform = 'translate(-50%,-50%) scale(1.12)';
    requestAnimationFrame(() => { this.pop.style.transition = 'opacity .2s, transform .25s'; this.pop.style.transform = 'translate(-50%,-50%) scale(1)'; });
    this.popT = secs;
  }
  update(dt: number, visible: boolean) {
    this.root.style.display = visible ? '' : 'none';
    if (this.popT > 0) { this.popT -= dt; if (this.popT <= 0 || !visible) this.pop.style.opacity = '0'; }
  }
  dispose() { this.root.remove(); this.pop.remove(); }
}

interface Ev { k: string; id?: number; n?: number; t?: number; best?: number; place?: number }

/** Turbo-Zeitfahren view: merged track meshes (shared); race clock, splits, own sounds per seat. */
export function createTimetrialView(): MinigameView {
  const T = TT_TRACK;
  let tm: TrackMeshes | null = null;
  let t = 0;

  return {
    mount(ctx) {
      tm = buildTrackMeshes(ctx.scene, T, {
        road: '#4b5068', road2: '#52576f', band: '#38c6f4', under: '#2c3044',
        curbA: '#ff5a5f', curbB: '#f4f4f4', wallA: '#f4f4f4', wallB: '#ff5a5f',
        rock: '#b48a6a', grass: '#9be27a', pad: '#35f0ff', ramp: '#ffd36e',
        cp: '#7fd1ff', banner: '#ffd36e',
      }, 'tt');
    },

    /** shared side: confetti + sounds of remote players (a local player's own sounds: its SeatView) */
    event(ctx, e) {
      const ev = e as Ev;
      if (ev.id === undefined) return;
      const at = ctx.posOf(ev.id);
      if (ev.k === 'fin' && at) ctx.effects.confetti(at);
      if (ctx.isLocal(ev.id)) return;
      if (ev.k === 'boost') ctx.audio.play('turbo', { at, gain: 0.3, pitch: 0.8 });
      else if (ev.k === 'jump') ctx.audio.play('hop', { at, gain: 0.3, pitch: 0.6 });
      else if (ev.k === 'fin') ctx.audio.play('reveal', { gain: 0.5, pitch: 0.75 });
    },

    update(ctx, dt) {
      t += dt;
      if (tm) tm.glowMat.emissiveColor.set(0.2 + 0.25 * (0.5 + 0.5 * Math.sin(t * 9)), 0.75 + 0.25 * Math.sin(t * 9), 1);
    },

    /** one local driver: race clock, checkpoint splits, own sounds */
    seat(): SeatView {
      let hud: RaceHud | null = null;
      let speedo: Speedo | null = null;
      let me: CharState | null = null;
      const feel = new KartFeel();
      let myCp = 0, myFin = -1, lastText = '';
      return {
        mount(sc) { hud = new RaceHud(sc.hudRoot); speedo = new Speedo(sc.hudRoot, false); },

        /** no camera change: just read our predicted state for the speedo */
        camera(_sc, cin) { me = cin.state; return undefined; },

        state(sc, s) {
          const p = (s as { p: number[] }).p;
          for (let i = 0; i < p.length; i += 4) {
            if (p[i] !== sc.myId) continue;
            myCp = p[i + 1];
            if (p[i + 2] >= 0) myFin = p[i + 2];
          }
        },

        event(sc, e) {
          const ev = e as Ev;
          const me = ev.id === sc.myId;
          if (ev.k === 'boost') { if (me) sc.audio.play('turbo', { gain: 0.55, pitch: 0.8 }); }
          else if (ev.k === 'jump') { if (me) { sc.audio.play('hop', { gain: 0.7, pitch: 0.6 }); sc.rumble(0.2, 0.2, 80); } }
          else if (ev.k === 'resp' && me) sc.audio.play('warp', { gain: 0.4, pitch: 0.6 });
          else if (ev.k === 'cp' && me && ev.t !== undefined) {
            myCp = ev.n ?? myCp;
            sc.audio.play('reveal', { gain: 0.7, pitch: 0.75 });
            sc.rumble(0.15, 0.4, 90);
            const diff = ev.best !== undefined && ev.best >= 0 ? ev.t - ev.best : null;
            hud?.popup(`Checkpoint ${ev.n}/${T.cps.length}<br><span style="font-size:24px">${fmtTime(ev.t)}`
              + (diff === null ? ' <span style="color:#7dffa0">Bestzeit</span>' : ` <span style="color:${diff <= 0 ? '#7dffa0' : '#ff7a7a'}">${fmtDiff(diff)}</span>`) + '</span>');
          } else if (ev.k === 'fin' && ev.id !== undefined && ev.t !== undefined) {
            if (me) {
              myFin = ev.t;
              sc.audio.play('trophy', { gain: 0.8, pitch: 0.8 });
              sc.rumble(0.6, 0.6, 400);
              const diff = ev.best !== undefined && ev.best >= 0 ? ev.t - ev.best : null;
              hud?.popup(`ZIEL! · ${ev.place}. Platz<br><span style="font-size:26px">${fmtTime(ev.t)}`
                + (diff === null ? '' : ` <span style="color:#ff7a7a">${fmtDiff(diff)}</span>`) + '</span>', 4);
            }
          }
        },

        update(sc, dt) {
          const playing = sc.meta().stage === 'play';
          hud?.update(dt, playing);
          speedo?.update(dt, me, playing && myFin < 0);
          if (playing && myFin < 0) feel.update(sc, me, dt);
          if (!hud || !playing) return;
          const ms = myFin >= 0 ? myFin : Math.max(0, sc.playTime() * 1000);
          const text = fmtTime(ms);
          if (text !== lastText) { lastText = text; hud.big.textContent = text; hud.big.style.color = myFin >= 0 ? '#7dffa0' : '#fff'; }
          const sub = myFin >= 0 ? 'Im Ziel!' : `Checkpoint ${myCp}/${T.cps.length}`;
          if (hud.sub.textContent !== sub) hud.sub.textContent = sub;
        },

        hud() {
          return myFin >= 0 ? 'Im Ziel – warte auf die anderen' : 'Klick = zurück zum letzten Checkpoint';
        },

        dispose() { hud?.dispose(); hud = null; speedo?.dispose(); speedo = null; },
      };
    },

    dispose() {
      if (tm) { tm.road.dispose(); tm.glow.dispose(); for (const m of tm.mats) m.dispose(); tm = null; }
      removeKartHudCss();
    },
  };
}
