import { DRIFT, VEHICLES, VEH_KART, type CharState } from '@party/shared/movement.ts';
import type { SeatContext } from './types.ts';

/*
 * Race HUD pieces for the kart games (Kart-Chaos, Turbo-Zeitfahren), one set per seat:
 * - Speedo (bottom left): arc gauge + km/h, drift charge bar (blue -> orange = mini-turbo levels),
 *   boost glow, optional lap pill above it
 * - PlaceBadge (right, above the item slot): big "1." in gold / silver / bronze, pops on a change
 * - Standings (left middle): everyone's place with color + name, you highlighted
 * Plain DOM, only touched when a shown value changes.
 */

const CSS = `
.khud { position: fixed; pointer-events: none; z-index: 6; font-family: var(--font, system-ui, sans-serif); color: #fff;
  font-variant-numeric: tabular-nums; text-shadow: 0 2px 0 rgba(0,0,0,.35); }
.kspeedo { left: 20px; bottom: 18px; width: 190px; }
.kspeedo .lap { display: inline-flex; align-items: baseline; gap: 6px; margin: 0 0 6px 8px; padding: 3px 14px 4px; border-radius: 999px;
  background: var(--panel-strong, rgba(14,26,48,.88)); box-shadow: inset 0 0 0 2px rgba(255,255,255,.14); font-weight: 800; font-size: 15px; }
.kspeedo .lap b { font-size: 24px; font-weight: 900; }
.kspeedo .lap.final b { color: #ffd34d; }
.kspeedo .dial { position: relative; width: 190px; height: 128px; }
.kspeedo svg { position: absolute; inset: 0; overflow: visible; }
.kspeedo .track { fill: none; stroke: rgba(14,26,48,.78); stroke-width: 16; stroke-linecap: round; }
.kspeedo .fill { fill: none; stroke: #e9f4ff; stroke-width: 10; stroke-linecap: round; transition: stroke .15s; }
.kspeedo.boost .fill { stroke: #ffb020; filter: drop-shadow(0 0 6px rgba(255,160,30,.9)); }
.kspeedo .num { position: absolute; left: 0; right: 0; top: 44px; text-align: center; font-size: 42px; font-weight: 900; line-height: 1; }
.kspeedo .unit { position: absolute; left: 0; right: 0; top: 88px; text-align: center; font-size: 12px; font-weight: 800; opacity: .75; letter-spacing: .08em; }
.kspeedo .drift { position: relative; height: 12px; margin: -2px 24px 0; border-radius: 999px; background: rgba(14,26,48,.78);
  box-shadow: inset 0 0 0 2px rgba(255,255,255,.12); overflow: hidden; opacity: 0; transition: opacity .15s; }
.kspeedo .drift.on { opacity: 1; }
.kspeedo .drift i { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: 999px; background: #5ab8ff; }
.kspeedo .drift.l1 i { background: #5ab8ff; box-shadow: 0 0 10px #5ab8ff; }
.kspeedo .drift.l2 i { background: #ff8a1f; box-shadow: 0 0 12px #ff8a1f; }
.kspeedo .drift u { position: absolute; top: 2px; bottom: 2px; width: 2px; background: rgba(255,255,255,.5); }
.kplace { right: 26px; bottom: 168px; text-align: right; line-height: .9; }
.kplace .n { font-size: 78px; font-weight: 900; letter-spacing: -.02em; -webkit-text-stroke: 2px rgba(0,0,0,.25);
  text-shadow: 0 4px 0 rgba(0,0,0,.4); display: inline-block; transform-origin: 100% 80%; }
.kplace .n.pop { animation: kplacePop .35s cubic-bezier(.2,1.8,.4,1); }
.kplace .of { font-size: 15px; font-weight: 800; opacity: .85; margin-top: 2px; }
.kstand { left: 14px; top: 50%; transform: translateY(-50%); display: grid; gap: 4px; }
.kstand .r { display: flex; align-items: center; gap: 7px; height: 26px; padding: 0 12px 0 4px; border-radius: 999px; font-size: 14px; font-weight: 800;
  background: rgba(14,26,48,.62); transition: transform .25s; max-width: 190px; }
.kstand .r .p { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 900;
  background: var(--c); color: #0e1a30; text-shadow: none; flex: none; }
.kstand .r .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kstand .r.me { background: rgba(14,26,48,.9); box-shadow: inset 0 0 0 2px var(--c); transform: translateX(6px) scale(1.06); }
.kstand .r.fin .nm::after { content: ' 🏁'; }
@keyframes kplacePop { 0% { transform: scale(1.6); } 100% { transform: scale(1); } }
`;

function ensureCss() {
  if (document.getElementById('khud-css')) return;
  const el = document.createElement('style');
  el.id = 'khud-css';
  el.textContent = CSS;
  document.head.append(el);
}
export function removeKartHudCss() { document.getElementById('khud-css')?.remove(); }

/** arc from 150° to 390° (240° sweep, open at the bottom), radius 76, center (95, 84) */
const ARC_LEN = (240 / 360) * 2 * Math.PI * 76;
const arcPath = () => {
  const cx = 95, cy = 84, r = 76, a0 = (150 * Math.PI) / 180, a1 = (390 * Math.PI) / 180;
  return `M${cx + r * Math.cos(a0)} ${cy + r * Math.sin(a0)} A${r} ${r} 0 1 1 ${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)}`;
};

export class Speedo {
  root = document.createElement('div');
  private fill: SVGPathElement;
  private num = document.createElement('div');
  private drift = document.createElement('div');
  private bar = document.createElement('i');
  private lap: HTMLDivElement | null = null;
  private shownKmh = -1;
  private shownFrac = -1;
  private shownDrift = '';
  private shownLap = '';
  private boostOn = false;
  private smooth = 0;

  constructor(parent: HTMLElement, withLap: boolean) {
    ensureCss();
    this.root.className = 'khud kspeedo';
    if (withLap) { this.lap = document.createElement('div'); this.lap.className = 'lap'; this.root.append(this.lap); }
    const dial = document.createElement('div');
    dial.className = 'dial';
    const d = arcPath();
    dial.innerHTML = `<svg viewBox="0 0 190 128"><path class="track" d="${d}"/><path class="fill" d="${d}" stroke-dasharray="${ARC_LEN} ${ARC_LEN}" stroke-dashoffset="${ARC_LEN}"/></svg>`;
    this.fill = dial.querySelector('.fill')!;
    this.num.className = 'num';
    const unit = document.createElement('div');
    unit.className = 'unit'; unit.textContent = 'KM/H';
    dial.append(this.num, unit);
    this.drift.className = 'drift';
    // marks where the two mini-turbo levels are reached
    for (const at of [DRIFT.min, DRIFT.max]) {
      const u = document.createElement('u');
      u.style.left = `${(at / DRIFT.max) * 100 * 0.94}%`;
      this.drift.append(u);
    }
    this.drift.prepend(this.bar);
    this.root.append(dial, this.drift);
    parent.append(this.root);
  }

  /** `lap`: e.g. [2, 3] for "Runde 2/3" (only with withLap) */
  update(dt: number, s: CharState | null, visible: boolean, lap?: [number, number]) {
    this.root.style.display = visible ? '' : 'none';
    if (!visible || !s) return;
    const P = VEHICLES[VEH_KART];
    const v = Math.max(0, Math.hypot(s.vx, s.vz));
    // a touch of smoothing so the number doesn't flicker on bumps
    this.smooth += (v - this.smooth) * Math.min(1, dt * 12);
    const kmh = Math.round(this.smooth * 3.6);
    if (kmh !== this.shownKmh) { this.shownKmh = kmh; this.num.textContent = String(kmh); }
    const frac = Math.round(Math.min(1, this.smooth / P.boostSpeed) * 200) / 200;
    if (frac !== this.shownFrac) { this.shownFrac = frac; this.fill.setAttribute('stroke-dashoffset', String(ARC_LEN * (1 - frac))); }
    const boost = s.bt > 0;
    if (boost !== this.boostOn) { this.boostOn = boost; this.root.classList.toggle('boost', boost); }
    // drift charge (jumpBuffer = seconds drifted)
    const ch = s.jumpBuffer;
    const lvl = ch >= DRIFT.max ? 'l2' : ch >= DRIFT.min ? 'l1' : '';
    const w = Math.round(Math.min(1, ch / DRIFT.max) * 94);
    const key = ch > 0 ? `${lvl}:${w}` : '';
    if (key !== this.shownDrift) {
      this.shownDrift = key;
      this.drift.className = `drift ${ch > 0 ? 'on' : ''} ${lvl}`;
      this.bar.style.width = `${w}%`;
    }
    if (this.lap && lap) {
      const t = `${lap[0]}/${lap[1]}`;
      if (t !== this.shownLap) {
        this.shownLap = t;
        this.lap.innerHTML = `RUNDE <b>${lap[0]}</b>/${lap[1]}`;
        this.lap.classList.toggle('final', lap[0] >= lap[1]);
      }
    }
  }

  dispose() { this.root.remove(); }
}

const PLACE_COLORS = ['#ffd34d', '#dfe6f0', '#e0975a'];

export class PlaceBadge {
  root = document.createElement('div');
  private n = document.createElement('div');
  private of = document.createElement('div');
  private shown = '';

  constructor(parent: HTMLElement) {
    ensureCss();
    this.root.className = 'khud kplace';
    this.n.className = 'n';
    this.of.className = 'of';
    this.root.append(this.n, this.of);
    parent.append(this.root);
  }

  update(place: number, of: number, visible: boolean, sub?: string) {
    this.root.style.display = visible ? '' : 'none';
    if (!visible) return;
    const key = `${place}/${of}/${sub ?? ''}`;
    if (key === this.shown) return;
    const changed = !this.shown.startsWith(`${place}/`);
    this.shown = key;
    this.n.textContent = place ? `${place}.` : '–';
    this.n.style.color = PLACE_COLORS[place - 1] ?? '#fff';
    this.of.textContent = sub ?? `von ${of}`;
    if (changed) { this.n.classList.remove('pop'); void this.n.offsetWidth; this.n.classList.add('pop'); }
  }

  dispose() { this.root.remove(); }
}

export class Standings {
  root = document.createElement('div');
  private shown = '';

  constructor(parent: HTMLElement) {
    ensureCss();
    this.root.className = 'khud kstand';
    parent.append(this.root);
  }

  /** `order`: player ids by place; `fin`: ids that crossed the line */
  update(order: number[], me: number, fin: Set<number>, name: (id: number) => string, color: (id: number) => string, visible: boolean) {
    this.root.style.display = visible && order.length > 1 ? '' : 'none';
    if (!visible) return;
    const key = order.map((id) => `${id}${fin.has(id) ? 'f' : ''}`).join(',') + `|${me}`;
    if (key === this.shown) return;
    this.shown = key;
    this.root.replaceChildren(...order.map((id, i) => {
      const r = document.createElement('div');
      r.className = `r${id === me ? ' me' : ''}${fin.has(id) ? ' fin' : ''}`;
      r.style.setProperty('--c', color(id));
      const p = document.createElement('span'); p.className = 'p'; p.textContent = String(i + 1);
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = name(id);
      r.append(p, nm);
      return r;
    }));
  }

  dispose() { this.root.remove(); }
}

/** controller feel while driving: a buzz per drift level reached, a light hum while drifting, a kick on boosts */
export class KartFeel {
  private lvl = 0;
  private buzz = 0;
  private boost = false;
  update(sc: SeatContext, s: CharState | null, dt: number) {
    if (!s) return;
    const ch = s.jumpBuffer;
    const lvl = ch >= DRIFT.max ? 2 : ch >= DRIFT.min ? 1 : 0;
    if (lvl > this.lvl) sc.rumble(lvl === 2 ? 0.45 : 0.25, 0.7, 90);
    this.lvl = lvl;
    this.buzz -= dt;
    if (ch > 0 && this.buzz <= 0) { this.buzz = 0.11; sc.rumble(0.05, 0.12 + Math.min(0.2, ch * 0.12), 120); }
    const boost = s.bt > 0;
    if (boost && !this.boost) sc.rumble(0.55, 0.35, 220);
    this.boost = boost;
  }
}
