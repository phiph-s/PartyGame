import { renderHint } from '../glyphs.ts';

/*
 * The DOM HUD of the gun games, one per local seat (split-screen: inside that seat's HUD container):
 * match bar + compass on top, scoreboard / kill feed in the upper corners, health bottom left,
 * weapon + magazine bottom right, own crosshair with reload ring, damage direction, blood and
 * low-health effects, kill confirm and death card. Only shows what GunSeat hands in.
 * While it exists the seat has the class `shooter`, which hides the generic minigame top bar and crosshair.
 */

export const WEAPON_ICON = [
  // rifle (scope), shotgun, machine gun
  '<svg viewBox="0 0 64 24"><path d="M1 13l10-3.4h9V8.8h20v1h23v3H43l-2 2.2h-8l-2.4 6.6h-4.4l1.4-6.6h-7.4L13 18H1z"/><rect x="21" y="3" width="17" height="3.6" rx="1.8"/><path d="M24 6h2.4v3H24zM33 6h2.4v3H33z"/></svg>',
  '<svg viewBox="0 0 64 24"><path d="M1 15l12-5.4h16V8h34v3.2H29v1.2h32v2.4H40v.2H30.4L28 14h-6l-3 6h-5l2-5.6L1 20z"/><rect x="39" y="13.6" width="15" height="4.4" rx="1.6"/></svg>',
  '<svg viewBox="0 0 64 24"><path d="M1 9h9v2h8V7.5h19V5.8h6v1.7h4V10h16v3H49v2.4h-9.6l2 7.6H31l-1-7h-5.4l-2.4 6h-4.6l1.4-7H10v3H1z"/><path d="M50 13h2.4l2.6 8h-2.4z"/></svg>',
  // mounted gun (W_TURRET): armor plate, twin barrels, mount
  '<svg viewBox="0 0 64 24"><path d="M7 5h12v3h5v9h-5v-2H7v-2H3V8h4zM27 1h6v18h-6zM33 6h29v2.6H33zM33 11.4h29V14H33zM15 17h7l7 4v2H8v-2z"/></svg>',
] as const;
const TURRET_ICON = 3;
/** heat segments of the turret panel */
const HEAT_PIPS = 24;

const HEAD_ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.6"/><circle cx="12" cy="12" r="3"/><path d="M11 0h2v6h-2zM11 18h2v6h-2zM0 11h6v2H0zM18 11h6v2h-6z"/></svg>';
const CROSS_ICON = '<svg viewBox="0 0 24 24"><path d="M8.5 2h7v6.5H22v7h-6.5V22h-7v-6.5H2v-7h6.5z"/></svg>';

export const headIcon = () => `<span class="gh-ico head">${HEAD_ICON}</span>`;
export const weaponIcon = (w: number) => `<span class="gh-ico gun">${WEAPON_ICON[w] ?? WEAPON_ICON[0]}</span>`;

const div = (cls: string, html = '') => {
  const d = document.createElement('div');
  d.className = cls;
  if (html) d.innerHTML = html;
  return d;
};

/** write innerHTML only when it changed */
function setHtml(el: HTMLElement, html: string) {
  if (el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
}

/** a few procedural blood splats, drawn once and shared by all seats */
let splatUrls: string[] | null = null;
function splats(): string[] {
  if (splatUrls) return splatUrls;
  splatUrls = [];
  for (let v = 0; v < 5; v++) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    const blob = (x: number, y: number, r: number, jag: number, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      const n = 22;
      const pts = Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2, k = r * (1 - jag / 2 + Math.random() * jag);
        return [x + Math.cos(a) * k, y + Math.sin(a) * k];
      });
      for (let i = 0; i < n; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n];
        if (i === 0) g.moveTo((ax + bx) / 2, (ay + by) / 2);
        const [cx, cy] = pts[(i + 2) % n];
        g.quadraticCurveTo(bx, by, (bx + cx) / 2, (by + cy) / 2);
      }
      g.fill();
    };
    blob(128, 128, 44, 0.75, 'rgba(128,4,14,0.92)');
    blob(128 + (Math.random() - 0.5) * 20, 128 + (Math.random() - 0.5) * 20, 24, 0.6, 'rgba(84,0,8,0.85)');
    for (let i = 0; i < 9; i++) { // thrown streaks ending in a drop
      const a = Math.random() * Math.PI * 2, d = 52 + Math.random() * 62, r = 2 + Math.random() * 7;
      const x = 128 + Math.cos(a) * d, y = 128 + Math.sin(a) * d;
      g.strokeStyle = 'rgba(122,3,12,0.8)';
      g.lineCap = 'round';
      g.lineWidth = r * 0.55;
      g.beginPath();
      g.moveTo(128 + Math.cos(a) * 34, 128 + Math.sin(a) * 34);
      g.lineTo(x, y);
      g.stroke();
      blob(x, y, r, 0.4, 'rgba(128,4,14,0.9)');
    }
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2, d = 40 + Math.random() * 84;
      blob(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 1 + Math.random() * 3.4, 0.5, 'rgba(120,2,12,0.85)');
    }
    splatUrls.push(c.toDataURL());
  }
  return splatUrls;
}

export interface HudWeapon { w: number; name: string; ammo: number; mag: number; key: string }

export interface HudFrame {
  dt: number;
  /** show the HUD at all (false during intro / results) */
  playing: boolean;
  /** dead or out: no health, weapon, crosshair */
  dead: boolean;
  hp: number;
  max: number;
  color: string;
  shield: boolean;
  weapons: HudWeapon[];
  active: number;
  /** 0..1 while reloading, -1 = not */
  reload: number;
  /** crosshair: distance of the ticks from the center in px, shotgun ring, hidden (scope) */
  gap: number;
  ring: boolean;
  cross: boolean;
  /** seconds on the match clock */
  clock: number;
  /** may the clock turn red in its last seconds */
  urgent: boolean;
  /** view yaw (0 = +z = north) and own position */
  yaw: number;
  x: number;
  z: number;
  /** mounted guns (Deathmatch) */
  turret?: TurretHud | null;
}

export interface TurretHud {
  /** manning one: its panel replaces the weapon */
  on: { heat: number; hot: boolean } | null;
  /** standing at one */
  near: 'free' | 'taken' | null;
}

/** `word`: the value is text (a role), shown under its label */
export interface MatchSide { label: string; value: string | number; color: string; me?: boolean; word?: boolean }
export interface BoardRow { name: string; color: string; kills: number; deaths: number; me: boolean }

interface Arc { el: HTMLDivElement; pip: HTMLElement; x: number; z: number; t: number; life: number; k: number }
interface Timed { el: HTMLElement; until: number; leaving?: boolean }

const COMPASS_PX_PER_DEG = 2.6;
const COMPASS_W = 312;
const DIRS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];

export class GunHud {
  readonly root: HTMLDivElement;
  /** the game view's own banners and panels */
  readonly extra: HTMLDivElement;
  /** low health: the heartbeat should sound now (with this loudness 0..1) */
  beat = 0;
  private host: HTMLElement;
  private flashEl = div('gh-flash');
  private lowEl = div('gh-low');
  private bloodEl = div('gh-blood');
  private arcsEl = div('gh-arcs');
  private crossEl = div('gh-cross', '<i class="d"></i><i class="l"></i><i class="r"></i><i class="t"></i><i class="b"></i><i class="o"></i>');
  private reloadEl = div('gh-reload', '<svg viewBox="0 0 64 64"><circle class="bg" cx="32" cy="32" r="27"/><circle class="fg" cx="32" cy="32" r="27" pathLength="100"/></svg><b>Nachladen</b>');
  private promptEl = div('gh-prompt');
  private useEl = div('gh-use');
  private compassEl = div('gh-compass');
  private tape = div('gh-tape');
  private matchEl = div('gh-match');
  private sideL = div('gh-side l', '<span></span><b></b>');
  private sideR = div('gh-side r', '<span></span><b></b>');
  private clockEl = div('gh-clock', '<b></b><span></span>');
  private subEl = div('gh-sub');
  private boardEl = div('gh-board');
  private feedEl = div('gh-feed');
  private killsEl = div('gh-kills');
  private healthEl = div('gh-health', `<div class="gh-hpicon">${CROSS_ICON}</div><div class="gh-hpcol"><div class="gh-hprow"><b></b><span>Leben</span><em>Geschützt</em></div><div class="gh-hpbar"><i class="ghost"></i><i class="fill"></i></div></div>`);
  private weaponEl = div('gh-weapon');
  private slotsEl = div('gh-slots');
  private gunEl = div('gh-gun', '<div class="gh-gunhead"><span class="gh-gunname"></span><span class="gh-key"></span></div><div class="gh-ammo"><span class="gh-ico gun"></span><b></b><small></small></div><div class="gh-pips"></div>');
  private deathEl = div('gh-death', '<div class="gh-dtitle">Ausgeschaltet</div><div class="gh-dby"></div><div class="gh-dbar"><i></i></div><div class="gh-dtime"></div>');
  private arcs: Arc[] = [];
  private blood: Timed[] = [];
  private feed: Timed[] = [];
  private kills: Timed[] = [];
  private clockT = 0;
  private hurt = 0;
  private heart = 0;
  private ghost = 1;
  private ghostWait = 0;
  private lastHp = -1;
  private lastGun = -1;
  private lastAmmo = -2;
  private multi = 0;
  private multiUntil = 0;

  constructor(host: HTMLElement) {
    this.host = host;
    this.root = div('gunhud off');
    this.extra = div('gh-extra');
    const hud = div('gh-hud');
    let tape = '';
    for (let a = -90; a <= 450; a += 15) {
      const n = (a + 360) % 360, label = n % 45 === 0 ? DIRS[n / 45] : '';
      tape += `<i class="${label ? (n % 90 === 0 ? 'major' : 'minor') : 'tick'}" style="left:${(a + 90) * COMPASS_PX_PER_DEG}px">${label}</i>`;
    }
    this.tape.innerHTML = tape;
    this.compassEl.append(this.tape, div('gh-needle'));
    this.matchEl.append(this.sideL, this.clockEl, this.sideR);
    const top = div('gh-top');
    top.append(this.compassEl, this.matchEl, this.subEl);
    this.weaponEl.append(this.slotsEl, this.gunEl);
    hud.append(top, this.boardEl, this.healthEl, this.weaponEl, this.crossEl, this.reloadEl, this.promptEl, this.useEl);
    this.promptEl.append(renderHint('{R|X}'), ' Nachladen');
    this.root.append(this.lowEl, this.bloodEl, this.flashEl, this.arcsEl, hud, this.feedEl, this.killsEl, this.deathEl, this.extra);
    // below the game's own cards (intro, results, big texts), above the screen effects
    host.insertBefore(this.root, host.querySelector('#round'));
    host.classList.add('shooter');
    splats();
  }

  dispose() {
    this.host.classList.remove('shooter');
    this.root.remove();
  }

  /** forget all damage effects (respawn) */
  clearDamage() {
    for (const a of this.arcs) { a.el.remove(); a.pip.remove(); }
    for (const b of this.blood) b.el.remove();
    this.arcs.length = this.blood.length = 0;
    this.hurt = 0;
  }

  /** red flash for a hit, `k` = 0..1 */
  flash(k: number) { this.hurt = Math.min(1, this.hurt + k); }

  /** direction arc + compass pip + blood for a hit from the world spot (x, z) */
  damage(x: number, z: number, amount: number, head: boolean, me: { x: number; z: number; yaw: number }) {
    const k = Math.min(1, 0.35 + amount / 60 + (head ? 0.2 : 0));
    const near = this.arcs.find((a) => Math.hypot(a.x - x, a.z - z) < 2.5);
    if (near) { near.x = x; near.z = z; near.t = 0; near.k = Math.min(1, near.k + k * 0.5); }
    else {
      const el = div('gh-arc', '<svg viewBox="-100 -100 200 200"><path d="M-44.6-83.9A95 95 0 0 1 44.6-83.9L32.4-70Q0-84-32.4-70Z"/></svg>');
      const pip = document.createElement('u');
      this.arcsEl.append(el);
      this.compassEl.append(pip);
      this.arcs.push({ el, pip, x, z, t: 0, life: 2.2, k });
    }
    const rel = Math.atan2(x - me.x, z - me.z) - me.yaw;
    const urls = splats(), n = 1 + Math.min(2, Math.floor(amount / 20));
    for (let i = 0; i < n; i++) {
      const a = rel + (Math.random() - 0.5) * 1.1;
      const el = document.createElement('i');
      const size = 14 + Math.min(20, amount * 0.45) + Math.random() * 10;
      el.style.cssText = `left:${50 + Math.sin(a) * (44 + Math.random() * 8)}%;top:${50 - Math.cos(a) * (42 + Math.random() * 8)}%;width:${size}cqh;height:${size}cqh;` +
        `background-image:url(${urls[Math.floor(Math.random() * urls.length)]});rotate:${Math.floor(Math.random() * 360)}deg`;
      this.bloodEl.append(el);
      this.blood.push({ el, until: this.clockT + 2.6 });
    }
    while (this.blood.length > 9) this.blood.shift()!.el.remove();
    this.flash(0.3 + amount / 90);
  }

  feedEntry(html: string, mine: boolean, seconds = 5) {
    const el = div(mine ? 'gh-entry mine' : 'gh-entry', html);
    this.feedEl.prepend(el);
    this.feed.unshift({ el, until: this.clockT + seconds });
    while (this.feed.length > 5) this.feed.pop()!.el.remove();
  }

  /** "you got them" line under the crosshair + the kill marker */
  kill(nameHtml: string, head: boolean) {
    this.multi = this.clockT < this.multiUntil ? this.multi + 1 : 1;
    this.multiUntil = this.clockT + 4;
    const el = div('gh-kill' + (head ? ' head' : ''), `${head ? headIcon() : ''}<span>${head ? 'Kopfschuss' : 'Ausgeschaltet'}</span>${nameHtml}` +
      (this.multi > 1 ? `<em>${this.multi === 2 ? 'Doppelt!' : this.multi === 3 ? 'Dreifach!' : `${this.multi}× in Folge!`}</em>` : ''));
    this.killsEl.prepend(el);
    this.kills.unshift({ el, until: this.clockT + 2.4 });
    while (this.kills.length > 3) this.kills.pop()!.el.remove();
    const mark = div('gh-killmark', '<i></i><i></i>');
    this.crossEl.parentElement!.append(mark);
    mark.addEventListener('animationend', () => mark.remove());
  }

  /** death card (respawn games); null hides it */
  death(d: { by: string; left: number; total: number } | null) {
    this.deathEl.classList.toggle('show', !!d);
    if (!d) return;
    const [, by, bar, time] = this.deathEl.children as unknown as HTMLElement[];
    setHtml(by, d.by);
    (bar.firstChild as HTMLElement).style.transform = `scaleX(${Math.max(0, Math.min(1, 1 - d.left / d.total))})`;
    const text = `Zurück in ${Math.ceil(d.left)} …`;
    if (time.textContent !== text) time.textContent = text;
  }

  match(left: MatchSide | null, right: MatchSide | null, caption: string, sub = '') {
    for (const [el, side] of [[this.sideL, left], [this.sideR, right]] as const) {
      el.classList.toggle('none', !side);
      if (!side) continue;
      el.classList.toggle('me', !!side.me);
      el.classList.toggle('word', !!side.word);
      el.style.setProperty('--c', side.color);
      const [label, value] = el.children as unknown as HTMLElement[];
      if (label.textContent !== side.label) label.textContent = side.label;
      const v = String(side.value);
      if (value.textContent !== v) {
        if (value.textContent) { value.classList.remove('bump'); void value.offsetWidth; value.classList.add('bump'); }
        value.textContent = v;
      }
    }
    const c = this.clockEl.lastChild as HTMLElement;
    if (c.textContent !== caption) c.textContent = caption;
    setHtml(this.subEl, sub);
  }

  scoreboard(title: string, rows: BoardRow[]) {
    const html = `<div class="gh-bhead"><span>${title}</span><span>A</span><span>T</span></div>` + rows.map((r) =>
      `<div class="gh-row${r.me ? ' me' : ''}" style="--c:${r.color}"><span class="n">${r.name}</span><b>${r.kills}</b><span class="d">${r.deaths}</span></div>`).join('');
    setHtml(this.boardEl, html);
  }

  update(f: HudFrame) {
    this.clockT += f.dt;
    const t = this.clockT;
    this.root.classList.toggle('off', !f.playing);
    this.root.classList.toggle('dead', f.dead);
    this.root.style.setProperty('--me', f.color);

    // ---- match clock + compass ----
    const secs = Math.max(0, Math.ceil(f.clock));
    const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const clock = this.clockEl.firstChild as HTMLElement;
    if (clock.textContent !== time) clock.textContent = time;
    this.clockEl.classList.toggle('urgent', f.playing && f.urgent && secs <= 10);
    const deg = (((f.yaw * 180) / Math.PI) % 360 + 360) % 360;
    this.tape.style.transform = `translateX(${COMPASS_W / 2 - (deg + 90) * COMPASS_PX_PER_DEG}px)`;

    // ---- health ----
    const k = Math.max(0, Math.min(1, f.hp / f.max));
    if (f.hp !== this.lastHp) {
      if (f.hp < this.lastHp) this.ghostWait = 0.45;
      else this.ghost = k;
      this.lastHp = f.hp;
      this.healthEl.querySelector('b')!.textContent = String(f.hp);
    }
    this.ghostWait -= f.dt;
    if (this.ghostWait <= 0) this.ghost += (k - this.ghost) * Math.min(1, f.dt * 7);
    this.ghost = Math.max(this.ghost, k);
    const bar = this.healthEl.querySelector('.gh-hpbar')!;
    (bar.lastChild as HTMLElement).style.transform = `scaleX(${k})`;
    (bar.firstChild as HTMLElement).style.transform = `scaleX(${this.ghost})`;
    const low = !f.dead && f.playing && k <= 0.35 ? Math.max(0.25, (0.35 - k) / 0.3) : 0;
    this.healthEl.classList.toggle('low', low > 0);
    this.healthEl.classList.toggle('shield', f.shield);

    // ---- low health: heartbeat vignette ----
    this.beat = 0;
    let pulse = 0;
    if (low > 0) {
      const period = 0.62 + Math.min(1, k / 0.35) * 0.55;
      this.heart += f.dt;
      if (this.heart >= period) { this.heart = 0; this.beat = Math.min(1, 0.5 + low * 0.5); }
      const p = this.heart / period;
      pulse = Math.exp(-p * 9) + 0.6 * Math.exp(-((p - 0.24) ** 2) * 260);
    } else this.heart = 10;
    const lowK = low > 0 ? Math.min(1, 0.5 + low * 0.35 + pulse * 0.4) : 0;
    this.lowEl.style.opacity = String(lowK);
    this.lowEl.style.display = lowK > 0 ? '' : 'none';

    // ---- damage flash, direction arcs, blood ----
    this.hurt = Math.max(0, this.hurt - f.dt * (f.dead ? 0.45 : 1.8));
    this.flashEl.style.opacity = String(Math.min(1, this.hurt));
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.t += f.dt;
      if (a.t >= a.life) { a.el.remove(); a.pip.remove(); this.arcs.splice(i, 1); continue; }
      const rel = Math.atan2(a.x - f.x, a.z - f.z) - f.yaw;
      const fade = Math.min(1, (a.life - a.t) / 0.7) * a.k;
      a.el.style.opacity = String(fade);
      a.el.style.transform = `rotate(${rel}rad) scale(${1 + Math.max(0, 0.18 - a.t) * 1.4})`;
      const d = Math.atan2(Math.sin(rel), Math.cos(rel)) * (180 / Math.PI);
      a.pip.style.left = `${COMPASS_W / 2 + Math.max(-58, Math.min(58, d)) * COMPASS_PX_PER_DEG}px`;
      a.pip.style.opacity = String(Math.min(1, fade * 1.5));
    }
    for (let i = this.blood.length - 1; i >= 0; i--) {
      const b = this.blood[i], left = b.until - t;
      if (left <= 0) { b.el.remove(); this.blood.splice(i, 1); continue; }
      b.el.style.opacity = String(Math.min(0.82, left / 1.4));
    }
    for (const list of [this.feed, this.kills]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        if (t > e.until && !e.leaving) { e.leaving = true; e.el.classList.add('out'); }
        if (t > e.until + 0.35) { e.el.remove(); list.splice(i, 1); }
      }
    }

    // ---- weapon (or the mounted gun) ----
    const gun = f.weapons[f.active];
    const tu = f.dead ? null : f.turret?.on ?? null;
    this.slotsEl.style.visibility = tu ? 'hidden' : '';
    this.gunEl.classList.toggle('turret', !!tu);
    this.gunEl.classList.toggle('warm', !!tu && !tu.hot && tu.heat > 0.7);
    this.gunEl.classList.toggle('hot', !!tu?.hot);
    if (tu) this.turretPanel(tu.heat);
    else if (gun) {
      const slotsHtml = f.weapons.length < 2 ? '' : f.weapons.map((w) => `<div class="gh-slot" data-key="${w.key}">${weaponIcon(w.w)}<b></b></div>`).join('');
      if (this.slotsEl.dataset.html !== slotsHtml) {
        setHtml(this.slotsEl, slotsHtml);
        for (const el of this.slotsEl.children) el.prepend(renderHint((el as HTMLElement).dataset.key!));
        this.lastGun = -1;
      }
      f.weapons.forEach((w, i) => {
        const el = this.slotsEl.children[i] as HTMLElement | undefined;
        if (!el) return;
        el.classList.toggle('on', i === f.active);
        el.classList.toggle('empty', w.ammo === 0);
        const b = el.lastChild as HTMLElement, n = w.ammo < 0 ? '∞' : String(w.ammo);
        if (b.textContent !== n) b.textContent = n;
      });
      const [head, ammo, pips] = this.gunEl.children as unknown as HTMLElement[];
      const [icon, num, mag] = ammo.children as unknown as HTMLElement[];
      if (this.lastGun !== gun.w || this.lastAmmo === -2) {
        this.lastGun = gun.w;
        this.lastAmmo = -2;
        head.firstChild!.textContent = gun.name;
        const key = head.lastChild as HTMLElement;
        key.replaceChildren(renderHint('{R|X}'));
        key.hidden = gun.mag <= 0;
        icon.innerHTML = WEAPON_ICON[gun.w] ?? '';
        pips.innerHTML = '<i></i>'.repeat(Math.max(0, gun.mag));
        this.gunEl.classList.remove('swap'); void this.gunEl.offsetWidth; this.gunEl.classList.add('swap');
      }
      if (this.lastAmmo !== gun.ammo) {
        num.textContent = gun.ammo < 0 ? '∞' : String(gun.ammo);
        mag.textContent = gun.mag > 0 ? `/ ${gun.mag}` : '';
        Array.from(pips.children).forEach((p, i) => p.classList.toggle('on', i < gun.ammo));
        if (this.lastAmmo > gun.ammo) { num.classList.remove('tick'); void num.offsetWidth; num.classList.add('tick'); }
        this.lastAmmo = gun.ammo;
      }
      this.gunEl.classList.toggle('low', gun.mag > 0 && gun.ammo <= Math.ceil(gun.mag * 0.25));
      this.gunEl.classList.toggle('empty', gun.ammo === 0);
      this.gunEl.classList.toggle('reloading', f.reload >= 0);
    }
    const reloading = f.reload >= 0 && !f.dead && !tu;
    // the ring around the crosshair: reload progress, or the heat of the mounted gun
    this.reloadEl.classList.toggle('show', reloading || (!!tu && tu.heat > 0.02));
    this.reloadEl.classList.toggle('heat', !!tu);
    this.reloadEl.classList.toggle('hot', !!tu?.hot);
    const ringText = tu ? (tu.hot ? 'Überhitzt' : '') : 'Nachladen';
    const ring = this.reloadEl.lastChild as HTMLElement;
    if (ring.textContent !== ringText) ring.textContent = ringText;
    if (tu) (this.reloadEl.querySelector('.fg') as SVGElement).style.strokeDashoffset = String(100 * (1 - tu.heat));
    if (reloading) {
      (this.reloadEl.querySelector('.fg') as SVGElement).style.strokeDashoffset = String(100 * (1 - f.reload));
      // the pips fill up again as the new magazine goes in
      const pips = this.gunEl.children[2].children;
      for (let i = 0; i < pips.length; i++) pips[i].classList.toggle('loading', i < f.reload * pips.length);
      this.lastAmmo = -3;
    }
    const near = f.dead || tu ? null : f.turret?.near ?? null;
    this.useEl.classList.toggle('show', !!near);
    if (near && this.useEl.dataset.near !== near) {
      this.useEl.dataset.near = near;
      this.useEl.replaceChildren(renderHint(near === 'free' ? '{E|X} Geschütz bedienen' : 'Geschütz besetzt'));
    }
    this.promptEl.classList.toggle('show', !reloading && !near && !tu && !f.dead && !!gun && gun.mag > 0 && gun.ammo >= 0 && gun.ammo <= Math.floor(gun.mag * 0.25));

    // ---- crosshair ----
    this.crossEl.hidden = f.dead || !f.cross;
    this.crossEl.classList.toggle('ring', f.ring && !tu);
    this.crossEl.classList.toggle('turret', !!tu);
    this.crossEl.classList.toggle('reloading', reloading || !!tu?.hot);
    this.crossEl.style.setProperty('--gap', tu ? '17px' : `${f.gap.toFixed(1)}px`);
  }

  /** the weapon panel while manning a turret: same box, heat instead of a magazine */
  private turretPanel(heat: number) {
    const [head, ammo, pips] = this.gunEl.children as unknown as HTMLElement[];
    const [icon, num, unit] = ammo.children as unknown as HTMLElement[];
    if (this.lastGun !== TURRET_ICON) {
      this.lastGun = TURRET_ICON;
      this.lastAmmo = -2;
      head.firstChild!.textContent = 'Geschütz · Hitze';
      const key = head.lastChild as HTMLElement;
      key.replaceChildren(renderHint('{E|X}'), ' verlassen');
      key.hidden = false;
      icon.innerHTML = WEAPON_ICON[TURRET_ICON];
      pips.innerHTML = '<i></i>'.repeat(HEAT_PIPS);
      unit.textContent = '%';
      this.gunEl.classList.remove('low', 'empty', 'reloading', 'swap');
      void this.gunEl.offsetWidth;
      this.gunEl.classList.add('swap');
    }
    const value = String(Math.round(heat * 100));
    if (num.textContent !== value) num.textContent = value;
    for (let i = 0; i < pips.children.length; i++) pips.children[i].classList.toggle('on', i < Math.ceil(heat * HEAT_PIPS - 0.01));
  }
}
