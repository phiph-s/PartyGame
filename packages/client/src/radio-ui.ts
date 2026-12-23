import { TIMEOUTS, type GameView } from '@party/shared/game.ts';
import { hintEl } from './glyphs.ts';
import { setHudVisible } from './hud-transitions.ts';
import type { Radio } from './radio.ts';

/*
 * What's on the radio (a small chip top right) and the Kofferradio's dial (per seat, while someone
 * turns it: everyone sees the needle move).
 */

const el = (tag: string, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const EXPAND_MS = 6000;

export class NowPlaying {
  private root = el('div');
  private name = el('b');
  private note = el('span');
  private key = '';
  private until = 0;

  constructor() {
    this.root.id = 'radio-chip';
    this.root.hidden = true;
    const eq = el('i', 'eq');
    eq.append(el('i'), el('i'), el('i'));
    this.root.append(el('span', '', '📻'), this.name, this.note, eq);
    document.body.append(this.root);
  }

  update(radio: Radio) {
    const s = radio.station;
    if (this.root.hidden !== !s) this.root.hidden = !s;
    if (!s) { this.key = ''; return; }
    const key = `${s.id}|${radio.state}`;
    if (key !== this.key) {
      if (!this.key.startsWith(`${s.id}|`)) this.until = performance.now() + EXPAND_MS;
      this.key = key;
      this.name.textContent = radio.state === 'silent' ? 'Kein Empfang' : s.name;
      this.note.textContent = radio.state === 'blocked' ? 'Klick oder Taste für Musik'
        : radio.state === 'tuning' ? 'sucht …'
          : radio.state === 'silent' ? 'neuer Versuch gleich'
            : radio.room && s.id !== radio.room.id ? `${s.genre} · Ersatzsender` : s.genre;
      this.root.dataset.state = radio.state;
    }
    this.root.classList.toggle('fresh', performance.now() < this.until || radio.state === 'blocked');
  }
}

/** where the four stations sit on the 87.5 - 108 MHz scale */
const FREQUENCIES = [90.2, 94.7, 99.9, 104.6];
const percent = (f: number) => ((f - 87.5) / 20.5) * 100;

interface Dial {
  root: HTMLElement;
  title: HTMLElement;
  marks: HTMLElement[];
  needle: HTMLElement;
  freq: HTMLElement;
  station: HTMLElement;
  genre: HTMLElement;
  knob: HTMLElement;
  hints: HTMLElement;
  fill: HTMLElement;
  key: string;
  view: GameView | null;
  at: number;
}

const dials = new WeakMap<HTMLElement, Dial>();

function build(seat: HTMLElement): Dial {
  const root = el('div', 'radio-dial');
  const title = el('div', 'title'), sub = el('div', 'sub', 'Die ganze Insel hört mit');
  const scale = el('div', 'scale');
  for (let f = 88; f <= 108; f += 4) {
    const n = el('span', 'num', String(f));
    n.style.left = `${percent(f)}%`;
    scale.append(n);
  }
  const marks = FREQUENCIES.map((f, i) => {
    const m = el('i', 'mark', String(i + 1));
    m.style.left = `${percent(f)}%`;
    return m;
  });
  const needle = el('i', 'needle');
  scale.append(...marks, needle);
  const knob = el('div', 'knob'), freq = el('div', 'freq'), station = el('div', 'station'), genre = el('div', 'genre');
  const info = el('div', 'info');
  info.append(station, genre);
  const tuner = el('div', 'tuner');
  tuner.append(knob, info, freq);
  const hints = el('div', 'hints');
  const bar = el('div', 'bar'), fill = el('div', 'fill');
  bar.append(fill);
  root.append(title, sub, scale, tuner, hints, bar);
  root.hidden = true;
  seat.append(root);
  return { root, title, marks, needle, freq, station, genre, knob, hints, fill, key: '', view: null, at: 0 };
}

/** `sel` = this player's own needle position (-1: follow the server) */
export function updateRadioDial(seat: HTMLElement, g: GameView | null, me: number, sel: number, name: (id: number) => string) {
  const r = g?.phase === 'board' ? g.radio : null;
  let d = dials.get(seat);
  if (!r || !g) {
    if (d) { setHudVisible(d.root, false); d.key = ''; }
    return;
  }
  if (!d) dials.set(seat, d = build(seat));
  setHudVisible(d.root, true);
  if (d.view !== g) { d.view = g; d.at = performance.now(); }
  d.fill.style.transform = `scaleX(${Math.max(0, Math.min(1, (g.timeLeftMs - (performance.now() - d.at)) / (TIMEOUTS.radio * 1000)))})`;
  const mine = g.activeId === me;
  const i = mine && sel >= 0 ? sel : r.cursor;
  const s = r.offers[i];
  const key = `${mine}|${g.activeId}|${i}|${r.offers.map((o) => o.id).join(',')}`;
  if (key === d.key || !s) return;
  d.key = key;
  d.root.classList.toggle('watch', !mine);
  d.title.textContent = mine ? 'Dein Kofferradio' : `${name(g.activeId)} dreht am Kofferradio`;
  d.marks.forEach((m, k) => { m.hidden = k >= r.offers.length; m.classList.toggle('on', k === i); });
  d.needle.style.left = `${percent(FREQUENCIES[i])}%`;
  d.knob.style.transform = `rotate(${(i - 1.5) * 75}deg)`;
  d.freq.textContent = `${FREQUENCIES[i].toFixed(1).replace('.', ',')} MHz`;
  d.station.textContent = s.name;
  d.genre.textContent = s.genre;
  d.hints.replaceChildren(...(mine
    ? [hintEl('span', '', '{A / D / Mausrad|DLR} drehen'), hintEl('span', '', '{Klick / E|A} einrasten')]
    : []));
}
