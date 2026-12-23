import { BTN_ALT, BTN_FIRE, BTN_HOLD, BTN_JUMP, BTN_RELOAD, BTN_SNEAK, BTN_SPRINT } from '@party/shared/input.ts';

/*
 * Input abstraction: physical devices -> gameplay actions.
 * Look input is applied every render frame (never through the sim tick), so
 * the camera always responds at full display rate with zero smoothing.
 *
 * Every local player (split-screen seat) reads one InputSource:
 *  - seat 0: keyboard + mouse (pointer lock) plus the first gamepad no other seat claimed
 *  - extra seats: one gamepad each (PadInput)
 *  - tests (?free): a scripted VirtualInput, optionally merged into a real source
 */

export interface Settings {
  mouseSens: number; // rad per pixel
  padLookSpeed: number; // rad/s at full deflection
  invertY: boolean;
  /** controller vibration */
  rumble: boolean;
}

export const settings: Settings = {
  mouseSens: 0.003,
  padLookSpeed: 3.4,
  invertY: false,
  rumble: true,
};

/** what is still playing per pad (so a weak buzz never cuts off a strong hit) */
const rumbleNow = new Map<number, { end: number; mag: number }>();
/**
 * Vibrate one gamepad: `strong` = low-frequency motor, `weak` = high-frequency motor (0..1), `ms` long.
 * A weaker effect while a stronger one still runs is dropped. No-op without a vibration actuator.
 */
export function rumblePad(p: Gamepad | null | undefined, strong: number, weak: number, ms: number) {
  if (!p || !settings.rumble) return;
  const act = (p as Gamepad & { vibrationActuator?: { playEffect?: (t: string, o: object) => Promise<unknown> } }).vibrationActuator;
  if (!act?.playEffect) return;
  const now = performance.now(), cur = rumbleNow.get(p.index), mag = Math.max(strong, weak);
  if (cur && cur.end > now && cur.mag > mag) return;
  rumbleNow.set(p.index, { end: now + ms, mag });
  act.playEffect('dual-rumble', {
    startDelay: 0, duration: Math.round(ms),
    strongMagnitude: Math.min(1, Math.max(0, strong)), weakMagnitude: Math.min(1, Math.max(0, weak)),
  }).catch(() => { /* not supported / pad gone */ });
}

/**
 * Menu/turn actions since the last call (edge-triggered).
 * action: left click / E / pad X, RB, RT   cancel: Q / pad B   back: right click   use: E / pad X
 * start: Enter / pad Start                 option: R / pad Y
 * reload: R / pad X (gun games; there X doesn't shoot, see padXOnly)
 * slot: 1/2/3/4 / D-pad left/up/right/down  nav: A/D, arrows / D-pad left/right
 */
export interface Edges {
  action: boolean;
  /** interact with something next to you (turret) */
  use: boolean;
  cancel: boolean;
  /** right click as a button (menus); while aiming, right click is held for ADS instead */
  back: boolean;
  start: boolean;
  option: boolean;
  slot: number;
  /** `slot` came from the D-pad (menus with a cursor ignore it and use `nav` instead) */
  slotPad: boolean;
  nav: number;
  /** pad A: confirms a cursor selection (shop, minigame vote); A also stays jump */
  confirm: boolean;
  /** toggle the spectator picture-in-picture: V / pad Back */
  view: boolean;
  /** temporary: vote to abort the current turn/minigame */
  vote: boolean;
  /** lobby (host): next forced minigame / toggle minigames-only */
  mgNext: boolean;
  mgOnly: boolean;
  /** lobby (host): next map */
  mapNext: boolean;
  /** mouse wheel: +1 down / -1 up (summed since the last frame, clamped) */
  wheel: number;
  /** reload the gun: R / pad X */
  reload: boolean;
  /** `action` came from pad X alone (gun games use X to reload, not to shoot) */
  padXOnly: boolean;
}

export interface TickInput { moveX: number; moveY: number; buttons: number }

export interface InputSource {
  /** Call once per frame before reading edges: samples controller button transitions. */
  beginFrame(): void;
  /** Look delta for this frame in radians. Call once per render frame. */
  consumeLook(dt: number): { yaw: number; pitch: number };
  consumeEdges(): Edges;
  /** Movement + buttons, sampled once per sim tick. */
  sampleTick(): TickInput;
  /** Aim down sights: right mouse button or left trigger held. */
  aimHeld(): boolean;
  /** fire held down right now: left mouse button or pad RT / RB (full-auto weapons) */
  fireHeld(): boolean;
  /** controller vibration for this player (see rumblePad); no-op on keyboard + mouse */
  rumble(strong: number, weak: number, ms: number): void;
}

export function noEdges(): Edges {
  return { action: false, use: false, cancel: false, back: false, start: false, option: false, slot: -1, slotPad: false, nav: 0, confirm: false, view: false, vote: false, mgNext: false, mgOnly: false, mapNext: false, wheel: 0, reload: false, padXOnly: false };
}

const KEYMAP: Record<string, 'fwd' | 'back' | 'left' | 'right' | 'jump' | 'sneak'> = {
  KeyW: 'fwd', ArrowUp: 'fwd',
  KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'jump',
  // no Ctrl: Ctrl+W would close the tab while sneaking forward. Sprint = double-tap forward.
  ShiftLeft: 'sneak', ShiftRight: 'sneak',
};
/** a second forward press within this time starts sprinting (until forward is released) */
const DOUBLE_TAP_MS = 300;

const STICK_DEADZONE = 0.14;
/** pad buttons (standard mapping) */
const B_A = 0, B_B = 1, B_X = 2, B_Y = 3, B_LB = 4, B_RB = 5, B_LT = 6, B_RT = 7, B_BACK = 8, B_START = 9, B_LS = 10, B_RS = 11;
const B_UP = 12, B_DOWN = 13, B_LEFT = 14, B_RIGHT = 15;
const bit = (b: number) => 1 << b;

interface Pulse { pending: number; on: number; last: boolean }
/** One tick of a press pulse: on for 2 ticks per queued press, always 1 tick off in between. */
function pulse(p: Pulse): boolean {
  if (p.on > 0) { p.on--; p.last = true; return true; }
  if (p.last) { p.last = false; return false; } // gap so the next press is a new edge
  if (p.pending > 0) { p.pending--; p.on = 1; p.last = true; return true; }
  return false;
}

/** Radial deadzone with rescale, so small motions don't jump to 14%. */
function radial(x: number, y: number, curve: number): [number, number] {
  const m = Math.hypot(x, y);
  if (m < STICK_DEADZONE) return [0, 0];
  const n = Math.min(1, (m - STICK_DEADZONE) / (1 - STICK_DEADZONE));
  const s = Math.pow(n, curve) / m;
  return [x * s, y * s];
}

/** Pressed-button bitmask of a gamepad (first 16 buttons). */
export function padButtons(p: Gamepad | null): number {
  let now = 0;
  if (p) for (let i = 0; i < Math.min(16, p.buttons.length); i++) if (p.buttons[i].pressed) now |= 1 << i;
  return now;
}

/** Pad edge bits -> menu/turn edges (same mapping for every seat). */
function padEdgesInto(e: Edges, p: number) {
  if (!p) return;
  if (p & bit(B_LEFT)) e.slot = 0;
  if (p & bit(B_UP)) e.slot = 1;
  if (p & bit(B_RIGHT)) e.slot = 2;
  if (p & bit(B_DOWN)) e.slot = 3;
  if (e.slot >= 0) e.slotPad = true;
  if (p & bit(B_A)) e.confirm = true;
  if (p & bit(B_RIGHT)) e.nav = 1;
  if (p & bit(B_LEFT)) e.nav = e.nav === 1 ? 0 : -1;
  if (p & bit(B_X)) e.reload = true;
  if (p & bit(B_X) && !(p & (bit(B_RB) | bit(B_RT))) && !e.action) e.padXOnly = true;
  if (p & (bit(B_X) | bit(B_RB) | bit(B_RT))) e.action = true;
  if (p & bit(B_X)) e.use = true;
  if (p & bit(B_B)) e.cancel = true;
  if (p & bit(B_START)) e.start = true;
  if (p & bit(B_Y)) e.option = true;
  if (p & bit(B_BACK)) e.view = true;
}

/**
 * Shared gamepad logic: edges, fire/alt pulses, jump latch, sticks.
 * `pad()` decides which physical pad this is (or none).
 */
class PadCore {
  prev = 0;
  edges = 0;
  jumpTicks = 0;
  fire: Pulse = { pending: 0, on: 0, last: false };
  alt: Pulse = { pending: 0, on: 0, last: false };
  reload: Pulse = { pending: 0, on: 0, last: false };

  /** sample button transitions of `p` (once per frame) */
  sample(p: Gamepad | null) {
    const now = padButtons(p);
    this.edges = now & ~this.prev;
    this.prev = now;
    if (this.edges & bit(B_A)) this.jumpTicks = Math.max(this.jumpTicks, 6);
    if (this.edges & (bit(B_RB) | bit(B_RT))) this.fire.pending = Math.min(3, this.fire.pending + 1);
    if (this.edges & (bit(B_LB) | bit(B_LT))) this.alt.pending = Math.min(3, this.alt.pending + 1);
    if (this.edges & bit(B_X)) this.reload.pending = 1;
  }

  look(p: Gamepad, dt: number, out: { yaw: number; pitch: number }): boolean {
    const [rx, ry] = radial(p.axes[2] ?? 0, p.axes[3] ?? 0, 2.2); // steeper curve = precise small aim
    out.yaw += rx * settings.padLookSpeed * dt;
    out.pitch += ry * settings.padLookSpeed * 0.75 * dt;
    return !!(rx || ry);
  }

  aim(p: Gamepad | null): boolean { return !!p && (p.buttons[B_LT]?.value ?? 0) > 0.3; }
  fireHeld(p: Gamepad | null): boolean { return !!p && ((p.buttons[B_RT]?.value ?? 0) > 0.3 || !!p.buttons[B_RB]?.pressed); }

  move(p: Gamepad, t: TickInput) {
    const [lx, ly] = radial(p.axes[0] ?? 0, p.axes[1] ?? 0, 1.0);
    if (lx || ly) { t.moveX = lx; t.moveY = -ly; }
    if (p.buttons[B_A]?.pressed) t.buttons |= BTN_JUMP;
    if (p.buttons[B_LS]?.pressed) t.buttons |= BTN_SPRINT;
    if (p.buttons[B_RS]?.pressed) t.buttons |= BTN_SNEAK;
  }
}

/** Seat 0: keyboard + mouse (pointer lock) + the first gamepad no other seat has claimed. */
export class Input implements InputSource {
  private held = new Set<string>();
  private mouseDX = 0;
  private mouseDY = 0;
  private mouseButtons = 0;
  /*
   * Presses shorter than a frame would be invisible to the per-tick sampling (the sim ticks
   * in a burst at frame start). So each press keeps its button "down" for a few ticks:
   * clicks >= 2 ticks (the server sees a clean edge), jump taps >= 6 ticks (a full hop,
   * not a variable-height mini jump).
   */
  /*
   * Fire/alt are sent as PULSES, not as the held mouse state: every detected press queues one
   * pulse (2 ticks on, then at least 1 tick off). Some browsers (seen with Opera GX + pointer
   * lock) don't deliver a reliable release, which left the button "held" forever and the
   * server never saw a new press. All server logic only reacts to presses, so pulses are enough.
   */
  private core = new PadCore();
  private keyEdges = new Set<string>();
  private mouseEdges = 0;
  locked = false;
  /** Diagnostics: did the browser accept raw (unaccelerated) mouse input? */
  rawMouse: boolean | null = null;
  /** Diagnostics: smallest non-zero |movementX| seen; fractional values mean sub-pixel precision. */
  minDelta = Infinity;
  /** Controller users may play without pointer lock. */
  padActive = false;
  /** Debug (?free): accept keyboard without pointer lock, e.g. for automated tests. */
  free = false;
  /** the pause screen is up: nothing from this source reaches the game */
  paused = false;
  /** last device used was the controller (button hints show controller icons) */
  usingPad = false;
  /** gamepad indices other seats own (never read by this source) */
  claimed: (index: number) => boolean = () => false;
  private canvas: HTMLCanvasElement;
  private wheelSteps = 0;
  private sprint = false;
  private lastFwdDown = -Infinity;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener('keydown', (e) => {
      if (KEYMAP[e.code] && this.enabled) e.preventDefault();
      if (!e.repeat) {
        this.held.add(e.code);
        if (this.enabled) {
          this.keyEdges.add(e.code);
          if (KEYMAP[e.code] === 'jump') this.core.jumpTicks = Math.max(this.core.jumpTicks, 6);
          if (e.code === 'KeyR') this.core.reload.pending = 1;
          if (KEYMAP[e.code] === 'fwd') {
            const now = performance.now();
            if (now - this.lastFwdDown < DOUBLE_TAP_MS) this.sprint = true;
            this.lastFwdDown = now;
          }
        }
      }
      // switching to the keyboard only counts while it can actually play (pointer locked); a stray
      // key event (a shortcut, a controller driver sending keys) must not cut off controller play
      if (this.locked && KEYMAP[e.code]) this.padActive = false;
      if (KEYMAP[e.code]) this.usingPad = false;
    });
    window.addEventListener('keyup', (e) => {
      this.held.delete(e.code);
      if (KEYMAP[e.code] === 'fwd' && ![...this.held].some((c) => KEYMAP[c] === 'fwd')) this.sprint = false;
    });
    window.addEventListener('blur', () => { this.held.clear(); this.mouseButtons = 0; this.sprint = false; });
    // Mouse input, lessons learned (Firefox + pointer lock):
    //  - Pointer events are unreliable here: a second button while one is held arrives as a
    //    "chorded" pointermove with bogus movementX/Y (camera jumped), and `buttons` on
    //    pointermove can read 0 while a button is still held (ADS dropped when moving).
    //  - So buttons come from mousedown/mouseup (one event per button, always), movement
    //    from mousemove. Babylon's own input is detached, so nothing cancels these events.
    // Bit layout matches MouseEvent.buttons: 1 = left, 2 = right, 4 = middle.
    const mbit = (button: number) => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
    const active = () => this.locked || this.free;
    document.addEventListener('mousedown', (e) => {
      this.usingPad = false;
      if (!active()) return;
      const b = mbit(e.button);
      this.mouseEdges |= b; // every press counts, even if a release went missing
      this.mouseButtons |= b;
      if (b === 1) this.core.fire.pending = Math.min(3, this.core.fire.pending + 1);
      if (b === 2) this.core.alt.pending = Math.min(3, this.core.alt.pending + 1);
    });
    document.addEventListener('mouseup', (e) => { this.mouseButtons &= ~mbit(e.button); });
    // mouse wheel: one step per notch (weapon cycling in minigames, item slots on the board)
    document.addEventListener('wheel', (e) => {
      if (!active() || Math.abs(e.deltaY) < 1) return;
      this.wheelSteps += e.deltaY > 0 ? 1 : -1;
    }, { passive: true });
    document.addEventListener('mousemove', (e) => {
      if (!active()) return;
      // Safety net against garbage deltas: no real mouse moves this far in one event.
      if (Math.abs(e.movementX) > 800 || Math.abs(e.movementY) > 800) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) this.usingPad = false;
      const ax = Math.abs(e.movementX);
      if (ax > 0 && ax < this.minDelta) this.minDelta = ax;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) { this.held.clear(); this.mouseButtons = 0; this.sprint = false; }
    });
  }

  get enabled() { return this.locked || this.padActive || this.free; }

  async lock() {
    try {
      // Raw mouse deltas (no OS acceleration) where supported.
      await (this.canvas.requestPointerLock as (o?: object) => Promise<void> | void)({ unadjustedMovement: true });
      this.rawMouse = true;
    } catch {
      this.rawMouse = false;
      try { await this.canvas.requestPointerLock(); } catch { /* user gesture missing; overlay stays */ }
    }
  }

  /** index of the gamepad this source reads (first connected, unclaimed), or -1 */
  get padIndex(): number {
    for (const p of navigator.getGamepads?.() ?? []) if (p && p.connected && !this.claimed(p.index)) return p.index;
    return -1;
  }

  private pad(): Gamepad | null {
    for (const p of navigator.getGamepads?.() ?? []) if (p && p.connected && !this.claimed(p.index)) return p;
    return null;
  }

  /**
   * The current pad was used for this seat (any button but Start, or a stick). Until then,
   * Start on it while seat 0 plays with the mouse adds a split-screen player instead.
   */
  padUsed = false;
  private usedPad = -1;

  beginFrame() {
    const p = this.pad();
    if ((p?.index ?? -1) !== this.usedPad) { this.usedPad = p?.index ?? -1; this.padUsed = false; }
    this.core.sample(p);
    if (this.core.edges & ~bit(B_START)) this.padUsed = true;
    if (this.core.edges) this.usingPad = true;
  }

  rumble(strong: number, weak: number, ms: number) {
    if (this.padUsed || this.padActive) rumblePad(this.pad(), strong, weak, ms);
  }

  /** Controller A/Start pressed this frame (used to start without a mouse). */
  padStartPressed(): boolean {
    if (this.core.edges & (bit(B_A) | bit(B_START))) { this.padActive = true; return true; }
    return false;
  }

  /** Start pressed this frame on a pad that plays this seat (not one about to join split-screen) */
  padMenuPressed(): boolean {
    if (!(this.core.edges & bit(B_START)) || (this.locked && !this.padUsed)) return false;
    this.padActive = true;
    return true;
  }

  consumeEdges(): Edges {
    const k = this.keyEdges, m = this.mouseEdges;
    const e = noEdges();
    // item slots: 1/2/3 or D-pad left/up/right; menu navigation: A/D, arrows, D-pad left/right
    if (k.has('Digit1') || k.has('Numpad1')) e.slot = 0;
    if (k.has('Digit2') || k.has('Numpad2')) e.slot = 1;
    if (k.has('Digit3') || k.has('Numpad3')) e.slot = 2;
    if (k.has('Digit4') || k.has('Numpad4')) e.slot = 3;
    e.nav = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    e.action = !!(m & 1) || k.has('KeyE');
    e.use = k.has('KeyE');
    e.cancel = k.has('KeyQ');
    e.back = !!(m & 2);
    e.start = k.has('Enter') || k.has('NumpadEnter');
    e.option = k.has('KeyR');
    e.reload = k.has('KeyR');
    e.view = k.has('KeyV');
    e.vote = k.has('KeyX');
    e.mgNext = k.has('KeyM');
    e.mgOnly = k.has('KeyN');
    e.mapNext = k.has('KeyB');
    e.wheel = Math.max(-1, Math.min(1, this.wheelSteps));
    if (this.enabled) {
      // keyboard wins for slot/nav when both happen in the same frame (as before: pad bits are OR-ed in)
      const keySlot = e.slot, keyNav = e.nav;
      padEdgesInto(e, this.core.edges);
      if (k.has('KeyE')) e.padXOnly = false;
      if (keySlot >= 0) { e.slot = keySlot; e.slotPad = false; }
      if (keyNav) e.nav = keyNav;
    }
    this.wheelSteps = 0;
    k.clear();
    this.mouseEdges = 0;
    return e;
  }

  fireHeld(): boolean {
    if (!this.enabled || this.paused) return false;
    return !!(this.mouseButtons & 1) || this.core.fireHeld(this.pad());
  }

  aimHeld(): boolean {
    if (!this.enabled || this.paused) return false;
    if (this.mouseButtons & 2) return true;
    return this.core.aim(this.pad());
  }

  consumeLook(dt: number): { yaw: number; pitch: number } {
    const out = { yaw: 0, pitch: 0 };
    if (this.locked) {
      out.yaw += this.mouseDX * settings.mouseSens;
      out.pitch += this.mouseDY * settings.mouseSens;
    }
    this.mouseDX = this.mouseDY = 0;
    const p = this.pad();
    if (p && this.enabled && !this.paused && this.core.look(p, dt, out)) { this.padActive = true; this.padUsed = true; this.usingPad = true; }
    if (settings.invertY) out.pitch = -out.pitch;
    return out;
  }

  sampleTick(): TickInput {
    if (this.paused) this.core.jumpTicks = this.core.fire.pending = this.core.alt.pending = 0;
    if (!this.enabled || this.paused) return { moveX: 0, moveY: 0, buttons: 0 };
    const h = (a: string) => {
      for (const code in KEYMAP) if (KEYMAP[code] === a && this.held.has(code)) return 1;
      return 0;
    };
    const c = this.core;
    const t: TickInput = {
      moveX: h('right') - h('left'),
      moveY: h('fwd') - h('back'),
      buttons: (h('jump') || c.jumpTicks > 0 ? BTN_JUMP : 0) | (pulse(c.fire) ? BTN_FIRE : 0) | (pulse(c.alt) ? BTN_ALT : 0) | (this.fireHeld() ? BTN_HOLD : 0)
        | (this.sprint && h('fwd') ? BTN_SPRINT : 0) | (h('sneak') ? BTN_SNEAK : 0) | (pulse(c.reload) ? BTN_RELOAD : 0),
    };
    if (c.jumpTicks > 0) c.jumpTicks--;
    const p = this.pad();
    if (p) { const mx = t.moveX, my = t.moveY; c.move(p, t); if (t.moveX !== mx || t.moveY !== my) this.padUsed = this.usingPad = true; }
    return t;
  }
}

/** Seconds Back + Start must be held to leave split-screen. */
export const LEAVE_HOLD_S = 1;

/** An extra split-screen seat: exactly one gamepad (by navigator.getGamepads() index). */
export class PadInput implements InputSource {
  readonly index: number;
  private core = new PadCore();
  /** Back + Start held this long (seconds), for leaving */
  leaveHeld = 0;

  constructor(index: number) {
    this.index = index;
    this.core.prev = padButtons(this.pad()); // the Start press that added this seat is not an edge
  }

  private pad(): Gamepad | null {
    const p = navigator.getGamepads?.()[this.index];
    return p && p.connected ? p : null;
  }

  get connected() { return !!this.pad(); }

  beginFrame() { this.core.sample(this.pad()); }

  /** advance the Back+Start leave timer; true once it passed LEAVE_HOLD_S */
  leaveCheck(dt: number): boolean {
    const both = (this.core.prev & (bit(B_BACK) | bit(B_START))) === (bit(B_BACK) | bit(B_START));
    this.leaveHeld = both ? this.leaveHeld + dt : 0;
    return this.leaveHeld >= LEAVE_HOLD_S;
  }

  consumeEdges(): Edges {
    const e = noEdges();
    let edges = this.core.edges;
    // Start while Back is held is the beginning of "leave", not a start press
    if (this.core.prev & bit(B_BACK)) edges &= ~bit(B_START);
    if (this.core.prev & bit(B_START)) edges &= ~bit(B_BACK);
    padEdgesInto(e, edges);
    return e;
  }

  aimHeld(): boolean { return this.core.aim(this.pad()); }
  fireHeld(): boolean { return this.core.fireHeld(this.pad()); }

  rumble(strong: number, weak: number, ms: number) { rumblePad(this.pad(), strong, weak, ms); }

  consumeLook(dt: number) {
    const out = { yaw: 0, pitch: 0 };
    const p = this.pad();
    if (p) this.core.look(p, dt, out);
    if (settings.invertY) out.pitch = -out.pitch;
    return out;
  }

  sampleTick(): TickInput {
    const c = this.core;
    const t: TickInput = { moveX: 0, moveY: 0, buttons: (c.jumpTicks > 0 ? BTN_JUMP : 0) | (pulse(c.fire) ? BTN_FIRE : 0) | (pulse(c.alt) ? BTN_ALT : 0) | (this.fireHeld() ? BTN_HOLD : 0) | (pulse(c.reload) ? BTN_RELOAD : 0) };
    if (c.jumpTicks > 0) c.jumpTicks--;
    const p = this.pad();
    if (p) c.move(p, t);
    return t;
  }
}

type EdgeName = Exclude<keyof Edges, 'slot' | 'nav' | 'wheel'>;

/**
 * Scripted input for tests (?free): `press('action')`, `press('slot', 2)`, `hold('moveY', 1)`,
 * `press('jump' | 'fire' | 'alt' | 'reload')` for sim-tick buttons, `hold('aim', 1)` for ADS.
 */
export class VirtualInput implements InputSource {
  private edges = noEdges();
  private axes = { moveX: 0, moveY: 0, jump: 0, aim: 0, fire: 0, sprint: 0, sneak: 0, lookX: 0, lookY: 0 };
  private jumpTicks = 0;
  private fire: Pulse = { pending: 0, on: 0, last: false };
  private alt: Pulse = { pending: 0, on: 0, last: false };
  private reload: Pulse = { pending: 0, on: 0, last: false };

  press(name: EdgeName | 'slot' | 'nav' | 'wheel' | 'jump' | 'fire' | 'alt', arg = 1) {
    if (name === 'jump') this.jumpTicks = Math.max(this.jumpTicks, 6);
    else if (name === 'fire') { this.fire.pending++; this.edges.action = true; }
    else if (name === 'alt') this.alt.pending++;
    else if (name === 'reload') { this.reload.pending++; this.edges.reload = true; }
    else if (name === 'slot') this.edges.slot = arg;
    else if (name === 'nav') this.edges.nav = arg;
    else if (name === 'wheel') this.edges.wheel = arg;
    else this.edges[name] = true;
  }

  /** hold an axis / button: moveX, moveY (-1..1), jump, aim (0/1), lookX/lookY (rad/s) */
  hold(axis: keyof VirtualInput['axes'], v: number) { this.axes[axis] = v; }

  /** last rumble request (tests) */
  lastRumble: { strong: number; weak: number; ms: number; at: number } | null = null;
  rumbleCount = 0;
  rumble(strong: number, weak: number, ms: number) { this.lastRumble = { strong, weak, ms, at: performance.now() }; this.rumbleCount++; }

  beginFrame() {}
  consumeEdges(): Edges { const e = this.edges; this.edges = noEdges(); return e; }
  aimHeld() { return this.axes.aim > 0; }
  fireHeld() { return this.axes.fire > 0; }
  consumeLook(dt: number) { return { yaw: this.axes.lookX * dt, pitch: this.axes.lookY * dt }; }
  sampleTick(): TickInput {
    const t = {
      moveX: this.axes.moveX, moveY: this.axes.moveY,
      buttons: (this.axes.jump || this.jumpTicks > 0 ? BTN_JUMP : 0) | (pulse(this.fire) ? BTN_FIRE : 0) | (pulse(this.alt) ? BTN_ALT : 0) | (this.axes.fire > 0 ? BTN_HOLD : 0)
        | (this.axes.sprint > 0 ? BTN_SPRINT : 0) | (this.axes.sneak > 0 ? BTN_SNEAK : 0) | (pulse(this.reload) ? BTN_RELOAD : 0),
    };
    if (this.jumpTicks > 0) this.jumpTicks--;
    return t;
  }
}

/** Two sources driving one seat (real device + test script). */
export class MergedInput implements InputSource {
  readonly a: InputSource;
  readonly b: InputSource;
  constructor(a: InputSource, b: InputSource) { this.a = a; this.b = b; }
  beginFrame() { this.a.beginFrame(); this.b.beginFrame(); }
  consumeLook(dt: number) {
    const x = this.a.consumeLook(dt), y = this.b.consumeLook(dt);
    return { yaw: x.yaw + y.yaw, pitch: x.pitch + y.pitch };
  }
  consumeEdges(): Edges {
    const x = this.a.consumeEdges(), y = this.b.consumeEdges();
    const e = { ...x };
    for (const k of Object.keys(y) as (keyof Edges)[]) {
      if (k === 'slot') { if (e.slot < 0) e.slot = y.slot; }
      else if (k === 'nav' || k === 'wheel') { if (!e[k]) e[k] = y[k]; }
      else if (y[k]) e[k] = true;
    }
    return e;
  }
  sampleTick(): TickInput {
    const x = this.a.sampleTick(), y = this.b.sampleTick();
    return { moveX: x.moveX || y.moveX, moveY: x.moveY || y.moveY, buttons: x.buttons | y.buttons };
  }
  aimHeld() { return this.a.aimHeld() || this.b.aimHeld(); }
  fireHeld() { return this.a.fireHeld() || this.b.fireHeld(); }
  rumble(strong: number, weak: number, ms: number) { this.a.rumble(strong, weak, ms); this.b.rumble(strong, weak, ms); }
}
