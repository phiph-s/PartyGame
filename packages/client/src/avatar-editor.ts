import { AVATAR_COLORS, AVATAR_SLOTS, defaultLook, partIds, partName, SLOT_NAMES, type AvatarLook, type AvatarSlot } from '@party/shared/avatar.ts';
import type { PlayerInfo } from '@party/shared/protocol.ts';
import { drawAvatar, studioReady, type Framing } from './avatar-studio.ts';
import { hintEl } from './glyphs.ts';
import { setHudVisible } from './hud-transitions.ts';
import { padButtons } from './input.ts';
import './avatar.css';

/*
 * Lobby character editor, one per local player, inside that player's HUD container. Opens with C
 * (keyboard) or X (controller) and takes over that player's input while open. Picks apply at once:
 * the live preview changes, the look is saved and sent to the server, which tells everyone.
 */

export interface EditorHost {
  /** the seat's HUD container */
  root: HTMLElement;
  /** reads the keyboard (the primary seat) */
  keyboard: boolean;
  /** gamepad index this seat reads, -1 = none */
  pad(): number;
  /** may the editor be (or stay) open: in the lobby, in control */
  allowed(): boolean;
  me(): PlayerInfo | undefined;
  others(): PlayerInfo[];
  /** the player picked something: remember it and tell the server */
  change(look: AvatarLook, pickedColor: boolean): void;
  opened(byPad: boolean): void;
  closed(): void;
  sound(name: 'click' | 'select' | 'equip'): void;
}

type Tab = 'color' | AvatarSlot;
const TABS: Tab[] = ['color', ...AVATAR_SLOTS];
const THUMB: Record<AvatarSlot, [Framing, number]> = {
  top: ['torso', 0.35], hat: ['hat', 0.45], glasses: ['head', 0.4], face: ['head', 0.45], back: ['back', 2.65],
};
const THUMB_PX = 176;

const PAD = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, start: 9, up: 12, down: 13, left: 14, right: 15 } as const;
const bit = (b: number) => 1 << b;
/** held direction: first repeat after / then every (s) */
const REPEAT_DELAY = 0.34, REPEAT_EVERY = 0.12;

const div = (cls: string, text = '') => {
  const e = document.createElement('div');
  e.className = cls;
  if (text) e.textContent = text;
  return e;
};
/** never takes the keyboard focus: Enter / Space would click it a second time */
function button(cls: string, hint: string, onClick: () => void) {
  const b = hintEl('button', cls, hint) as HTMLButtonElement;
  b.type = 'button';
  b.tabIndex = -1;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return b;
}

export class AvatarEditor {
  /** the "change my look" button shown in the lobby panel */
  readonly button: HTMLElement;
  open = false;
  private host: EditorHost;
  private el: HTMLElement | null = null;
  private preview!: HTMLCanvasElement;
  private nameEl!: HTMLElement;
  private grid!: HTMLElement;
  private caption!: HTMLElement;
  private tabs: HTMLElement[] = [];
  private look = defaultLook();
  private tab = 0;
  private cursor = 0;
  private gridKey = '';
  private rosterKey = '';
  private keys: string[] = [];
  private prevPad = 0;
  private stickDir = '';
  private heldDir = '';
  private repeatIn = 0;
  private yaw = 0.3;
  /** rotation added by the player (drag, right stick, R) */
  private turn = 0;
  private dragX: number | null = null;
  private time = 0;
  private ready = false;
  private pending: (() => void)[] = [];

  constructor(host: EditorHost) {
    this.host = host;
    this.button = button('ave-open', '🎨 Aussehen ändern {C|X}', () => this.show(false));
    if (host.keyboard) window.addEventListener('keydown', (e) => this.key(e));
  }

  private key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || /^F\d/.test(e.code)) return;
    if (!this.open) {
      if (e.code === 'KeyC' && !e.repeat) this.keys.push(e.code);
      return;
    }
    e.preventDefault();
    this.keys.push(e.code);
  }

  /** Per frame, before the seat reads its input. True = this frame's input belongs to the editor. */
  update(dt: number): boolean {
    const was = this.open;
    const pad = navigator.getGamepads?.()[this.host.pad()] ?? null;
    const now = padButtons(pad), pressed = now & ~this.prevPad;
    this.prevPad = now;
    const keys = this.keys.splice(0);
    if (!this.open) {
      if ((keys.includes('KeyC') || pressed & bit(PAD.x)) && this.host.allowed()) this.show(!keys.includes('KeyC'));
      return this.open;
    }
    if (!this.host.allowed()) { this.hide(); return true; }
    for (const code of keys) if (this.open) this.onKey(code);
    if (this.open && pad) this.onPad(pad, now, pressed, dt);
    if (this.open) this.render(dt);
    return was || this.open;
  }

  private onKey(code: string) {
    const dir = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] }[code];
    if (dir) this.move(dir[0], dir[1]);
    else if (code === 'KeyQ') this.setTab(this.tab - 1);
    else if (code === 'KeyE' || code === 'Tab') this.setTab(this.tab + 1);
    else if (/^(Digit|Numpad)[1-6]$/.test(code)) this.setTab(Number(code.slice(-1)) - 1);
    else if (code === 'KeyR') this.turn += Math.PI / 4;
    else if (code === 'KeyF') this.random();
    else if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space' || code === 'Escape' || code === 'KeyC') this.done();
  }

  private onPad(pad: Gamepad, now: number, pressed: number, dt: number) {
    const ax = pad.axes[0] ?? 0, ay = pad.axes[1] ?? 0;
    const stick = Math.max(Math.abs(ax), Math.abs(ay));
    if (stick > 0.6) this.stickDir = Math.abs(ax) > Math.abs(ay) ? (ax > 0 ? 'r' : 'l') : ay > 0 ? 'd' : 'u';
    else if (stick < 0.4) this.stickDir = '';
    const dir = now & bit(PAD.left) ? 'l' : now & bit(PAD.right) ? 'r' : now & bit(PAD.up) ? 'u' : now & bit(PAD.down) ? 'd' : this.stickDir;
    const step = () => this.move(dir === 'l' ? -1 : dir === 'r' ? 1 : 0, dir === 'u' ? -1 : dir === 'd' ? 1 : 0);
    if (dir !== this.heldDir) { this.heldDir = dir; this.repeatIn = REPEAT_DELAY; if (dir) step(); }
    else if (dir && (this.repeatIn -= dt) <= 0) { this.repeatIn = REPEAT_EVERY; step(); }
    const rx = pad.axes[2] ?? 0;
    if (Math.abs(rx) > 0.2) this.turn += rx * dt * 3.5;
    if (pressed & (bit(PAD.lb) | bit(PAD.lt))) this.setTab(this.tab - 1);
    if (pressed & (bit(PAD.rb) | bit(PAD.rt))) this.setTab(this.tab + 1);
    if (pressed & bit(PAD.y)) this.random();
    if (pressed & (bit(PAD.a) | bit(PAD.b) | bit(PAD.x) | bit(PAD.start))) this.done();
  }

  private show(byPad: boolean) {
    const me = this.host.me();
    if (this.open || !me || !this.host.allowed()) return;
    if (!this.el) this.build();
    this.open = true;
    this.look = { ...me.look };
    this.tab = 0;
    this.gridKey = '';
    this.turn = 0;
    this.yaw = -0.6; // turns to the front while the editor appears
    this.heldDir = this.stickDir = '';
    this.host.root.classList.add('avatar-open');
    this.el!.classList.remove('closing');
    setHudVisible(this.el!, true);
    this.host.opened(byPad);
    this.host.sound('select');
    this.sync();
    this.render(0);
  }

  private done() {
    this.host.sound('select');
    this.hide();
  }

  private hide() {
    if (!this.open) return;
    this.open = false;
    this.dragX = null;
    this.pending = [];
    this.host.root.classList.remove('avatar-open');
    this.el!.classList.add('closing');
    setHudVisible(this.el!, false);
    this.host.closed();
  }

  private build() {
    const el = this.el = div('avedit');
    el.hidden = true;
    const card = div('ave-card');

    const stage = div('ave-stage');
    this.preview = document.createElement('canvas');
    this.nameEl = div('ave-name');
    stage.append(this.preview, this.nameEl, hintEl('div', 'ave-turn', '{Ziehen / R|RSX} drehen'));
    stage.addEventListener('pointerdown', (e) => { this.dragX = e.clientX; stage.setPointerCapture(e.pointerId); e.preventDefault(); });
    stage.addEventListener('pointermove', (e) => {
      if (this.dragX === null) return;
      this.turn -= (e.clientX - this.dragX) * 0.012;
      this.dragX = e.clientX;
    });
    for (const type of ['pointerup', 'pointercancel']) stage.addEventListener(type, () => { this.dragX = null; });

    const side = div('ave-side');
    const head = div('ave-head');
    const title = document.createElement('h2');
    title.textContent = 'Dein Look';
    head.append(title, button('btn ghost ave-random', '🎲 Zufall {F|Y}', () => this.random()));

    const nav = div('ave-tabs');
    this.tabs = TABS.map((t, i) => button('ave-tab', t === 'color' ? 'Farbe' : SLOT_NAMES[t], () => this.setTab(i)));
    nav.append(hintEl('span', 'ave-bumper', '{Q|LB}'), ...this.tabs, hintEl('span', 'ave-bumper', '{E|RB}'));

    this.grid = div('ave-grid');
    this.caption = div('ave-caption');
    const foot = div('ave-foot');
    foot.append(hintEl('span', 'ave-hint', '{WASD / Maus|LS} auswählen'), button('btn ave-done', 'Fertig {Enter|A}', () => this.done()));

    side.append(head, nav, this.grid, this.caption, foot);
    card.append(stage, side);
    el.append(card);
    this.host.root.append(el);
    void studioReady().then(() => { this.ready = true; });
  }

  private ids(tab: Tab = TABS[this.tab]): string[] {
    return tab === 'color' ? AVATAR_COLORS.map((_, i) => String(i)) : partIds(tab);
  }

  private takenBy(color: number) { return this.host.others().find((p) => p.look.color === color); }

  private setTab(i: number) {
    this.tab = (i + TABS.length) % TABS.length;
    this.turn = 0;
    this.host.sound('click');
    this.gridKey = '';
    this.sync();
  }

  private move(dx: number, dy: number) {
    const tab = TABS[this.tab], n = this.ids().length, cols = tab === 'color' ? 4 : 5;
    let i = this.cursor;
    const next = (from: number) => {
      if (dx) return (from + dx + n) % n;
      const to = from + dy * cols;
      if (to >= 0 && to < n) return to;
      // below the short last row: take its last entry
      return dy > 0 && Math.floor(from / cols) < Math.floor((n - 1) / cols) ? n - 1 : from;
    };
    // skip colors other players hold
    for (let tries = 0; tries < n; tries++) {
      const to = next(i);
      if (to === i) return;
      i = to;
      if (tab !== 'color' || !this.takenBy(i)) break;
    }
    this.pick(i);
  }

  private pick(i: number) {
    const tab = TABS[this.tab];
    if (tab === 'color' && this.takenBy(i)) return;
    const look = { ...this.look };
    if (tab === 'color') look.color = i;
    else look[tab] = this.ids()[i];
    this.apply(look);
  }

  private random() {
    const any = <T>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)];
    const free = AVATAR_COLORS.map((_, i) => i).filter((i) => !this.takenBy(i));
    const look = { ...this.look, color: any(free) };
    for (const slot of AVATAR_SLOTS) {
      const ids = partIds(slot);
      look[slot] = slot !== 'top' && Math.random() < (slot === 'hat' ? 0.15 : 0.5) ? ids[0] : any(ids);
    }
    this.apply(look);
  }

  private apply(look: AvatarLook) {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    const pickedColor = look.color !== this.look.color;
    this.look = look;
    this.turn = 0;
    this.host.sound('equip');
    this.host.change(look, pickedColor);
    this.sync();
  }

  /** who has which color (and our own name): the grid only changes when this does */
  private rosterState() {
    return `${this.host.me()?.name}|${this.host.others().map((p) => `${p.name}:${p.look.color}`).join()}`;
  }

  /** bring the grid, tabs and name tag in line with the current look and roster */
  private sync() {
    this.rosterKey = this.rosterState();
    const tab = TABS[this.tab], ids = this.ids();
    this.cursor = Math.max(0, ids.indexOf(String(tab === 'color' ? this.look.color : this.look[tab])));
    const owners = AVATAR_COLORS.map((_, i) => this.takenBy(i)?.name ?? '');
    const key = `${this.tab}|${this.look.color}|${owners.join()}`;
    if (key !== this.gridKey) {
      const fresh = !this.gridKey.startsWith(`${this.tab}|`);
      this.gridKey = key;
      this.fillGrid(tab, ids, owners);
      if (fresh) { this.grid.classList.remove('in'); void this.grid.offsetWidth; this.grid.classList.add('in'); }
    }
    this.tabs.forEach((t, i) => t.classList.toggle('on', i === this.tab));
    Array.from(this.grid.children).forEach((c, i) => c.classList.toggle('sel', i === this.cursor));
    const what = tab === 'color' ? AVATAR_COLORS[this.look.color].name : partName(tab, this.look[tab]);
    this.caption.textContent = `${tab === 'color' ? 'Farbe' : SLOT_NAMES[tab]}: ${what}`;
    const name = this.host.me()?.name ?? '';
    this.nameEl.textContent = name;
    this.el!.style.setProperty('--c', AVATAR_COLORS[this.look.color].hex);
  }

  private fillGrid(tab: Tab, ids: string[], owners: string[]) {
    this.pending = [];
    this.grid.classList.toggle('colors', tab === 'color');
    const color = AVATAR_COLORS[this.look.color].hex;
    this.grid.replaceChildren(...ids.map((id, i) => {
      if (tab === 'color') {
        const c = AVATAR_COLORS[i];
        const cell = button('ave-cell ave-color' + (owners[i] ? ' taken' : ''), '', () => this.pick(i));
        const swatch = div('ave-swatch', owners[i] ? '🔒' : '');
        swatch.style.background = c.hex;
        cell.append(swatch, div('ave-label', owners[i] || c.name));
        return cell;
      }
      const cell = button('ave-cell', '', () => this.pick(i));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = THUMB_PX;
      const [framing, yaw] = THUMB[tab];
      this.pending.push(() => {
        drawAvatar(canvas, { look: { ...defaultLook(this.look.color), [tab]: id }, color, framing, yaw });
        canvas.classList.add('drawn');
      });
      cell.append(canvas, div('ave-label', partName(tab, id)));
      return cell;
    }));
  }

  private render(dt: number) {
    if (this.rosterState() !== this.rosterKey) {
      // the server decides about colors: someone else may have grabbed ours first
      const me = this.host.me();
      if (me && this.takenBy(this.look.color)) this.look.color = me.look.color;
      this.sync();
    }
    this.time += dt;
    if (!this.ready) return;
    for (let i = 0; i < 3 && this.pending.length; i++) this.pending.shift()!();
    const c = this.preview, k = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(c.clientWidth * k), h = Math.round(c.clientHeight * k);
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const front = TABS[this.tab] === 'back' ? 2.75 : 0.25;
    const sway = this.dragX === null ? Math.sin(this.time * 0.7) * 0.22 : 0;
    this.yaw += (front + this.turn + sway - this.yaw) * (1 - Math.exp(-9 * dt));
    drawAvatar(c, { look: this.look, color: AVATAR_COLORS[this.look.color].hex, framing: 'full', yaw: this.yaw, time: this.time + 0.01, stage: true });
  }
}
