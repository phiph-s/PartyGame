import { DIAL_STATIONS, FALLBACK_STATIONS, type Station } from '@party/shared/radio.ts';
import type { ServerMsg } from '@party/shared/protocol.ts';

/*
 * Station directory (radio-browser.info: free community database, no key, data is public domain)
 * and the station each room is tuned to. The server only hands out the choice, it never relays audio.
 * PARTY_RADIO=off skips the network (built-in list only).
 */

const UA = 'Inselparty/1.0 (+https://partygame.seelos.dev)';
const MIRRORS = ['https://all.api.radio-browser.info', 'https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info'];
/** radio-browser tag -> label on the dial */
const GENRES: [string, string][] = [
  ['pop', 'Pop'], ['rock', 'Rock'], ['jazz', 'Jazz'], ['chillout', 'Chillout'], ['lounge', 'Lounge'], ['electronic', 'Electro'],
  ['house', 'House'], ['classical', 'Klassik'], ['80s', '80er'], ['90s', '90er'], ['70s', '70er'], ['oldies', 'Oldies'],
  ['reggae', 'Reggae'], ['soul', 'Soul'], ['funk', 'Funk'], ['disco', 'Disco'], ['indie', 'Indie'], ['swing', 'Swing'],
  ['latin', 'Latin'], ['country', 'Country'], ['blues', 'Blues'], ['synthwave', 'Synthwave'],
];
/** no talk, politics, religion, adult content; somafm asks not to be linked from other sites */
const BLOCKED = /relig|christ(?!mas)|gospel|church|jesus|islam|quran|koran|bible|cathol|worship|kirche|\bnews\b|talk|nachricht|politi|sport|erotic|erotik|\bsex|porn|xxx|nazi|rechtsrock|propaganda|somafm/i;
const WANT_READY = 12;
const PER_GENRE = 2;
const MAX_AGE_MS = 6 * 3600_000;

export interface ApiStation {
  stationuuid: string; name: string; url_resolved: string; homepage?: string; tags?: string;
  codec: string; bitrate: number; hls: number; lastcheckok: number; votes: number; clickcount: number;
}

const shuffle = <T>(a: T[]): T[] => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export function toStation(s: ApiStation, genre: string): Station | null {
  const url = s.url_resolved;
  if (!url?.startsWith('https://') || s.codec !== 'MP3' || s.hls || !s.lastcheckok || (s.bitrate && s.bitrate < 64) || s.bitrate > 320) return null;
  if (s.votes < 2 && s.clickcount < 10) return null;
  if (/eyJ|token=/.test(url)) return null; // a session link that expires
  if (BLOCKED.test(`${s.name} ${s.tags ?? ''} ${url}`)) return null;
  // names often carry decoration and tag lists ("# 0R - LOUNGE || Jazz, Piano, ...")
  const name = s.name.split(/\|| {2,}/)[0].split(/ - (?=.{25,})/)[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})!+]+$/gu, '').replace(/[\s_]+/g, ' ').slice(0, 40).trim();
  const latin = name.match(/[\p{Script=Latin}]/gu)?.length ?? 0;
  if (latin < 2 || /\p{L}/u.test(name.replace(/\p{Script=Latin}/gu, ''))) return null;
  return { id: s.stationuuid, name, genre, url, ...(s.homepage?.startsWith('http') ? { home: s.homepage } : {}) };
}

/** does the stream answer with MP3 audio over HTTPS right now? */
async function probe(url: string): Promise<boolean> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 5000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: stop.signal });
    if (!res.ok || !res.url.startsWith('https://') || !/^audio\/(mpeg|mp3)/i.test(res.headers.get('content-type') ?? '')) return false;
    const chunk = await res.body!.getReader().read();
    return !!chunk.value?.length;
  } catch { return false; }
  finally { clearTimeout(timer); stop.abort(); }
}

/** Shared by all rooms: a small stock of checked random stations, refilled in the background. */
class Directory {
  private ready: { s: Station; at: number }[] = [];
  private busy = false;
  private retryAt = 0;
  private backoff = 60_000;

  /** `n` stations for right now (built-in ones while the stock is empty), none of `exclude` */
  take(n: number, exclude: Set<string>): Station[] {
    this.ready = this.ready.filter((r) => Date.now() - r.at < MAX_AGE_MS);
    const out: Station[] = [];
    for (let i = 0; i < this.ready.length && out.length < n; i++) {
      const { s } = this.ready[i];
      if (exclude.has(s.id) || out.some((o) => o.genre === s.genre)) continue;
      out.push(s);
      this.ready.splice(i--, 1);
    }
    const builtin = shuffle([...FALLBACK_STATIONS]);
    for (const s of [...builtin.filter((s) => !exclude.has(s.id)), ...builtin]) {
      if (out.length >= n) break;
      if (!out.some((o) => o.id === s.id)) out.push(s);
    }
    void this.refill();
    return out;
  }

  async refill() {
    if (process.env.PARTY_RADIO === 'off' || this.busy || this.ready.length >= WANT_READY || Date.now() < this.retryAt) return;
    this.busy = true;
    try {
      const have = new Set(this.ready.map((r) => r.s.genre));
      for (const [tag, label] of shuffle(GENRES.filter(([, l]) => !have.has(l)))) {
        if (this.ready.length >= WANT_READY) break;
        const q = `/json/stations/search?tag=${encodeURIComponent(tag)}&tagExact=true&codec=MP3&is_https=true&hidebroken=true&order=clickcount&reverse=true&limit=60`;
        const found = shuffle(((await this.api(q)) as ApiStation[]).map((s) => toStation(s, label)).filter((s): s is Station => !!s));
        let added = 0;
        for (const s of found.slice(0, 6)) {
          if (added >= PER_GENRE) break;
          if (this.ready.some((r) => r.s.url === s.url || r.s.name === s.name) || !(await probe(s.url))) continue;
          this.ready.push({ s, at: Date.now() });
          added++;
        }
      }
      this.backoff = 60_000;
    } catch (err) {
      console.warn(`[radio] radio-browser unreachable, using the built-in list (retry in ${this.backoff / 1000}s): ${(err as Error).message}`);
      this.retryAt = Date.now() + this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30 * 60_000);
    } finally { this.busy = false; }
  }

  /** radio-browser asks apps to report what gets played */
  click(s: Station) {
    if (process.env.PARTY_RADIO !== 'off' && !s.id.startsWith('fb-')) void this.api(`/json/url/${s.id}`).catch(() => {});
  }

  private async api(path: string): Promise<unknown> {
    let last: unknown;
    for (const base of MIRRORS) {
      try {
        const res = await fetch(base + path, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
        if (res.ok) return await res.json();
        last = new Error(`${base}: HTTP ${res.status}`);
      } catch (err) { last = err; }
    }
    throw last;
  }
}

export const directory = new Directory();

const SKIP_GAP_MS = 10_000;

/** The station one room hears. */
export class RoomRadio {
  private send: (msg: ServerMsg) => void;
  private station: Station;
  /** stations that didn't play in this room */
  private dead = new Set<string>();
  private reporters = new Set<number>();
  private skippedAt = -Infinity;

  constructor(send: (msg: ServerMsg) => void) {
    this.send = send;
    this.station = directory.take(1, this.dead)[0];
    directory.click(this.station);
  }

  msg(): ServerMsg { return { t: 'radio', station: this.station }; }
  current() { return this.station; }

  /** stations for the Kofferradio: the running one + new random ones, in dial order */
  dial(): Station[] {
    const exclude = new Set([...this.dead, this.station.id]);
    return shuffle([this.station, ...directory.take(DIAL_STATIONS - 1, exclude)]);
  }

  tune(s: Station) {
    if (s.id === this.station.id) return;
    this.station = s;
    this.reporters.clear();
    this.send(this.msg());
  }

  /** the dial was locked in */
  keep() { directory.click(this.station); }

  /** a player can't play `id`; switch when at least half of the room says so */
  report(player: number, id: unknown, connected: number, now = performance.now()) {
    if (id !== this.station.id) return;
    this.reporters.add(player);
    if (this.reporters.size * 2 < connected || now - this.skippedAt < SKIP_GAP_MS) return;
    this.skippedAt = now;
    this.dead.add(this.station.id);
    this.tune(directory.take(1, this.dead)[0]);
    this.keep();
  }
}
