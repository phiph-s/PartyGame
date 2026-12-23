import { FALLBACK_STATIONS, type Station } from '@party/shared/radio.ts';
import { musicGain, prefs } from './prefs.ts';

/*
 * The one radio stream of this browser (split-screen shares it). A plain <audio> element: most
 * stations send no CORS headers, so WebAudio can't route them. There is no off switch: volume has a
 * floor, a pause from outside (media keys) is undone, and a dead station is replaced.
 */

export type RadioState = 'idle' | 'tuning' | 'playing' | 'blocked' | 'silent';

/** turning the dial passes stations quickly: only load the one it rests on */
const SWITCH_DELAY_MS = 350;
const STUCK_S = 12;
const RETRY_MS = [30_000, 60_000, 120_000, 300_000];
const MAX_REPORTS = 3;

export class Radio {
  readonly el = document.createElement('audio');
  /** the station the room is tuned to */
  room: Station | null = null;
  /** what we actually play: the room's, or a built-in substitute if that won't play here */
  station: Station | null = null;
  state: RadioState = 'idle';
  onTune: () => void = () => {};
  onDead: (id: string) => void = () => {};
  private switchTimer = 0;
  private retryTimer = 0;
  private position = 0;
  private stuck = 0;
  /** seconds the current stream has been running */
  private ran = 0;
  private reconnected = false;
  private tried = new Set<string>();
  private reports = 0;
  private retries = 0;

  constructor() {
    this.el.preload = 'none';
    const unlock = () => { if (this.state === 'blocked') this.play(); };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    window.addEventListener('online', () => { if (this.state === 'silent') this.restart(); });
    this.el.addEventListener('pause', () => {
      if (this.station && (this.state === 'playing' || this.state === 'tuning') && !this.el.error && !this.el.ended) setTimeout(() => this.play(), 0);
    });
    this.el.addEventListener('volumechange', () => this.applyVolume());
    for (const action of ['pause', 'stop'] as const) {
      try { navigator.mediaSession?.setActionHandler(action, () => {}); } catch { /* unsupported action */ }
    }
    setInterval(() => this.watch(), 1000);
  }

  /** the room tuned to `s` */
  set(s: Station) {
    if (s.id === this.room?.id) return;
    const first = !this.room;
    this.room = s;
    this.reconnected = false;
    this.tried.clear();
    this.clearTimers();
    this.station = s;
    if (this.state !== 'blocked') this.state = 'tuning';
    if (first) { this.load(s); return; }
    this.el.pause();
    this.onTune();
    this.switchTimer = window.setTimeout(() => { this.switchTimer = 0; this.load(s); }, SWITCH_DELAY_MS);
  }

  /** left the room */
  stop() {
    this.clearTimers();
    this.room = this.station = null;
    this.state = 'idle';
    this.unload();
  }

  applyVolume() {
    const v = musicGain(prefs.music * prefs.master);
    if (this.el.muted) this.el.muted = false;
    if (Math.abs(this.el.volume - v) > 0.001) this.el.volume = v;
  }

  private clearTimers() {
    clearTimeout(this.switchTimer);
    clearTimeout(this.retryTimer);
    this.switchTimer = this.retryTimer = 0;
  }

  private unload() {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  private load(s: Station) {
    this.station = s;
    this.position = this.stuck = this.ran = 0;
    if (this.state !== 'blocked') this.state = 'tuning';
    this.el.src = s.url;
    this.play();
  }

  private play() {
    if (!this.station || this.switchTimer) return;
    this.applyVolume();
    this.el.play().then(
      () => { if (this.state === 'blocked') this.state = 'tuning'; },
      // browsers allow sound only after a click or key press; a broken stream is left to watch()
      (e: DOMException) => {
        if (e.name === 'NotAllowedError') this.state = 'blocked';
        else if (this.state === 'blocked') this.state = 'tuning';
      },
    );
  }

  private restart() {
    this.clearTimers();
    this.tried.clear();
    this.reconnected = false;
    if (this.room) this.load(this.room);
  }

  private watch() {
    // some browsers count a gamepad press as the needed gesture: there's no event for that
    if (this.state === 'blocked' && navigator.userActivation?.hasBeenActive) this.play();
    if (!this.station || this.switchTimer || this.state === 'blocked' || this.state === 'silent') return;
    const t = this.el.currentTime;
    if (!this.el.paused && t > this.position + 0.2) {
      this.stuck = 0;
      this.state = 'playing';
      if (++this.ran >= 5) {
        this.retries = 0;
        this.reconnected = false;
        if (this.station === this.room) this.reports = 0;
      }
    } else this.stuck++;
    this.position = t;
    if (this.el.error || this.el.ended || this.stuck >= STUCK_S) this.fail();
  }

  private fail() {
    const s = this.station!, room = this.room!;
    // a stream that ran and dropped: connect once more before giving up on it
    if (this.ran >= 5 && !this.reconnected) { this.reconnected = true; this.load(s); return; }
    const online = navigator.onLine;
    if (online && s.id === room.id && this.reports < MAX_REPORTS) { this.reports++; this.onDead(room.id); }
    this.tried.add(s.id);
    // the same order in every browser, so those with the same problem hear the same substitute
    const n = FALLBACK_STATIONS.length, from = [...room.id].reduce((a, c) => a + c.charCodeAt(0), 0);
    const next = online ? FALLBACK_STATIONS.map((_, i) => FALLBACK_STATIONS[(from + i) % n]).find((f) => f.url !== room.url && !this.tried.has(f.id)) : undefined;
    if (next) { this.reconnected = false; this.load(next); return; }
    this.state = 'silent';
    this.unload();
    this.retryTimer = window.setTimeout(() => this.restart(), RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)]);
  }
}
