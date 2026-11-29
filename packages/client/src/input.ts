import { BTN_ALT, BTN_FIRE, BTN_JUMP } from '@party/shared/input.ts';

/*
 * Input abstraction: physical devices -> gameplay actions.
 * Look input is applied every render frame (never through the sim tick), so
 * the camera always responds at full display rate with zero smoothing.
 */

export interface Settings {
  mouseSens: number; // rad per pixel
  padLookSpeed: number; // rad/s at full deflection
  invertY: boolean;
}

export const settings: Settings = {
  mouseSens: 0.003,
  padLookSpeed: 3.4,
  invertY: false,
};

const KEYMAP: Record<string, 'fwd' | 'back' | 'left' | 'right' | 'jump'> = {
  KeyW: 'fwd', ArrowUp: 'fwd',
  KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'jump',
};

const STICK_DEADZONE = 0.14;

/** One tick of a press pulse: on for 2 ticks per queued press, always 1 tick off in between. */
function pulse(p: { pending: number; on: number; last: boolean }): boolean {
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

export class Input {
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
  private jumpTicks = 0;
  /*
   * Fire/alt are sent as PULSES, not as the held mouse state: every detected press queues one
   * pulse (2 ticks on, then at least 1 tick off). Some browsers (seen with Opera GX + pointer
   * lock) don't deliver a reliable release, which left the button "held" forever and the
   * server never saw a new press. All server logic only reacts to presses, so pulses are enough.
   */
  private fire = { pending: 0, on: 0, last: false };
  private alt = { pending: 0, on: 0, last: false };
  private padPrev = 0;
  private padEdges = 0;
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
  private canvas: HTMLCanvasElement;
  private wheelSteps = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener('keydown', (e) => {
      if (KEYMAP[e.code] && this.enabled) e.preventDefault();
      if (!e.repeat) {
        this.held.add(e.code);
        if (this.enabled) {
          this.keyEdges.add(e.code);
          if (KEYMAP[e.code] === 'jump') this.jumpTicks = Math.max(this.jumpTicks, 6);
        }
      }
      this.padActive = false;
    });
    window.addEventListener('keyup', (e) => this.held.delete(e.code));
    window.addEventListener('blur', () => { this.held.clear(); this.mouseButtons = 0; });
    // Mouse input, lessons learned (Firefox + pointer lock):
    //  - Pointer events are unreliable here: a second button while one is held arrives as a
    //    "chorded" pointermove with bogus movementX/Y (camera jumped), and `buttons` on
    //    pointermove can read 0 while a button is still held (ADS dropped when moving).
    //  - So buttons come from mousedown/mouseup (one event per button, always), movement
    //    from mousemove. Babylon's own input is detached, so nothing cancels these events.
    // Bit layout matches MouseEvent.buttons: 1 = left, 2 = right, 4 = middle.
    const bit = (button: number) => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
    const active = () => this.locked || this.free;
    document.addEventListener('mousedown', (e) => {
      if (!active()) return;
      const b = bit(e.button);
      this.mouseEdges |= b; // every press counts, even if a release went missing
      this.mouseButtons |= b;
      if (b === 1) this.fire.pending = Math.min(3, this.fire.pending + 1);
      if (b === 2) this.alt.pending = Math.min(3, this.alt.pending + 1);
    });
    document.addEventListener('mouseup', (e) => { this.mouseButtons &= ~bit(e.button); });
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
      const ax = Math.abs(e.movementX);
      if (ax > 0 && ax < this.minDelta) this.minDelta = ax;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) { this.held.clear(); this.mouseButtons = 0; }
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

  private pad(): Gamepad | null {
    for (const p of navigator.getGamepads?.() ?? []) if (p && p.connected) return p;
    return null;
  }

  /** Call once per frame before reading edges: samples controller button transitions. */
  beginFrame() {
    const p = this.pad();
    let now = 0;
    if (p) for (let i = 0; i < Math.min(16, p.buttons.length); i++) if (p.buttons[i].pressed) now |= 1 << i;
    this.padEdges = now & ~this.padPrev;
    this.padPrev = now;
    if (this.padEdges & (1 << 0)) this.jumpTicks = Math.max(this.jumpTicks, 6);
    if (this.padEdges & ((1 << 5) | (1 << 7))) this.fire.pending = Math.min(3, this.fire.pending + 1);
    if (this.padEdges & ((1 << 4) | (1 << 6))) this.alt.pending = Math.min(3, this.alt.pending + 1);
  }

  /** Controller A/Start pressed this frame (used to start without a mouse). */
  padStartPressed(): boolean {
    if (this.padEdges & ((1 << 0) | (1 << 9))) { this.padActive = true; return true; }
    return false;
  }

  /**
   * Menu/turn actions since the last call (edge-triggered).
   * action: left click / E / pad X, RB, RT   cancel: Q / pad B   back: right click
   * start: Enter / pad Start                 option: R / pad Y
   * slot: 1/2/3/4 / D-pad left/up/right/down  nav: A/D, arrows / D-pad left/right
   */
  consumeEdges() {
    const k = this.keyEdges, m = this.mouseEdges, p = this.enabled ? this.padEdges : 0;
    // item slots: 1/2/3 or D-pad left/up/right; menu navigation: A/D, arrows, D-pad left/right
    let slot = -1;
    if (k.has('Digit1') || k.has('Numpad1') || p & (1 << 14)) slot = 0;
    if (k.has('Digit2') || k.has('Numpad2') || p & (1 << 12)) slot = 1;
    if (k.has('Digit3') || k.has('Numpad3') || p & (1 << 15)) slot = 2;
    if (k.has('Digit4') || k.has('Numpad4') || p & (1 << 13)) slot = 3;
    const nav = (k.has('KeyD') || k.has('ArrowRight') || p & (1 << 15) ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') || p & (1 << 14) ? 1 : 0);
    const e = {
      action: !!(m & 1) || k.has('KeyE') || !!(p & ((1 << 2) | (1 << 5) | (1 << 7))),
      cancel: k.has('KeyQ') || !!(p & (1 << 1)),
      /** right click as a button (menus); while aiming, right click is held for ADS instead */
      back: !!(m & 2),
      start: k.has('Enter') || k.has('NumpadEnter') || !!(p & (1 << 9)),
      option: k.has('KeyR') || !!(p & (1 << 3)),
      slot,
      nav,
      /** toggle the spectator picture-in-picture: V / pad Back */
      view: k.has('KeyV') || !!(p & (1 << 8)),
      /** temporary: vote to abort the current turn/minigame */
      vote: k.has('KeyX'),
      /** lobby (host): next forced minigame / toggle minigames-only */
      mgNext: k.has('KeyM'),
      mgOnly: k.has('KeyN'),
      /** lobby (host): next map */
      mapNext: k.has('KeyB'),
      /** mouse wheel: +1 down / -1 up (summed since the last frame, clamped) */
      wheel: Math.max(-1, Math.min(1, this.wheelSteps)),
    };
    this.wheelSteps = 0;
    k.clear();
    this.mouseEdges = 0;
    return e;
  }

  /** Aim down sights: right mouse button or left trigger held. */
  aimHeld(): boolean {
    if (!this.enabled) return false;
    if (this.mouseButtons & 2) return true;
    const p = this.pad();
    return !!p && (p.buttons[6]?.value ?? 0) > 0.3;
  }

  /** Look delta for this frame in radians. Call once per render frame. */
  consumeLook(dt: number): { yaw: number; pitch: number } {
    let yaw = 0, pitch = 0;
    if (this.locked) {
      yaw += this.mouseDX * settings.mouseSens;
      pitch += this.mouseDY * settings.mouseSens;
    }
    this.mouseDX = this.mouseDY = 0;
    const p = this.pad();
    if (p && this.enabled) {
      const [rx, ry] = radial(p.axes[2] ?? 0, p.axes[3] ?? 0, 2.2); // steeper curve = precise small aim
      yaw += rx * settings.padLookSpeed * dt;
      pitch += ry * settings.padLookSpeed * 0.75 * dt;
      if (rx || ry) this.padActive = true;
    }
    if (settings.invertY) pitch = -pitch;
    return { yaw, pitch };
  }

  /** Movement + buttons, sampled once per sim tick. */
  sampleTick(): { moveX: number; moveY: number; buttons: number } {
    if (!this.enabled) return { moveX: 0, moveY: 0, buttons: 0 };
    const h = (a: string) => {
      for (const code in KEYMAP) if (KEYMAP[code] === a && this.held.has(code)) return 1;
      return 0;
    };
    let moveX = h('right') - h('left');
    let moveY = h('fwd') - h('back');
    let buttons = (h('jump') || this.jumpTicks > 0 ? BTN_JUMP : 0)
      | (pulse(this.fire) ? BTN_FIRE : 0)
      | (pulse(this.alt) ? BTN_ALT : 0);
    if (this.jumpTicks > 0) this.jumpTicks--;

    const p = this.pad();
    if (p) {
      const [lx, ly] = radial(p.axes[0] ?? 0, p.axes[1] ?? 0, 1.0);
      if (lx || ly) { moveX = lx; moveY = -ly; }
      if (p.buttons[0]?.pressed) buttons |= BTN_JUMP;
    }
    return { moveX, moveY, buttons };
  }
}
