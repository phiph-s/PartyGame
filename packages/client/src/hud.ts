import { setHint } from './glyphs.ts';
import { setHudVisible } from './hud-transitions.ts';
import type { PlayerInfo } from '@party/shared/protocol.ts';
import type { NetStatus } from './net.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Hud {
  private overlay = $('overlay');
  private overlayTitle = $('overlay-title');
  private overlayHint = $('overlay-hint');
  private overlayLeave = $('overlay-leave');
  private stats = $('stats');
  private roster = $('roster');
  private fpsAcc = 0;
  private fpsFrames = 0;
  private fps = 0;
  private overlayShown = true;

  /** Pause/connect overlay; `leave` shows the "back to the menu" button. */
  showOverlay(title: string, hint: string, leave = false) {
    this.overlayTitle.textContent = title;
    setHint(this.overlayHint, hint);
    this.overlayLeave.hidden = !leave;
    this.overlayShown = true;
    this.overlay.style.pointerEvents = '';
    setHudVisible(this.overlay, true);
  }
  onLeave(fn: () => void) {
    this.overlayLeave.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  }
  setStatsVisible(on: boolean) { setHudVisible(this.stats, on); }
  hideOverlay() {
    this.overlayShown = false;
    this.overlay.style.pointerEvents = 'none';
    setHudVisible(this.overlay, false);
  }
  get overlayVisible() { return this.overlayShown; }
  onOverlayClick(fn: () => void) { this.overlay.addEventListener('click', fn); }

  setRoster(players: PlayerInfo[], myId: number) {
    this.roster.replaceChildren(
      ...players.map((p) => {
        const li = document.createElement('li');
        li.style.setProperty('--c', p.color);
        li.className = (p.connected ? '' : 'offline ') + (p.id === myId ? 'me' : '');
        li.textContent = p.name + (p.connected ? '' : ' (getrennt)');
        return li;
      }),
    );
  }

  update(dt: number, info: { status: NetStatus; rtt: number; engine: string; pending: number; correction: number; mouse: string }) {
    this.fpsAcc += dt; this.fpsFrames++;
    if (this.fpsAcc < 0.5) return;
    this.fps = Math.round(this.fpsFrames / this.fpsAcc);
    this.fpsAcc = 0; this.fpsFrames = 0;
    this.stats.textContent =
      `${this.fps} fps · ${info.engine}\n` +
      `${info.status} · ${Math.round(info.rtt)} ms rtt\n` +
      `pending ${info.pending} · corr ${info.correction.toFixed(3)} m\n` +
      info.mouse;
  }
}
