/** Button bits in an input frame. Gameplay actions, not physical keys. */
export const BTN_JUMP = 1 << 0;
export const BTN_FIRE = 1 << 1;
export const BTN_ALT = 1 << 2;
/** fire button held down (level, not a press pulse): full-auto weapons */
export const BTN_HOLD = 1 << 3;
/** movement modifiers (held) */
export const BTN_SPRINT = 1 << 4;
export const BTN_SNEAK = 1 << 5;
/** reload the gun (press pulse, gun minigames) */
export const BTN_RELOAD = 1 << 6;

/**
 * One tick of player intent. The client simulates exactly what it sends, so
 * every field is stored in its quantized wire form (see quantizeInput).
 */
export interface InputFrame {
  seq: number;
  buttons: number;
  /** -1..1, strafe right is positive */
  moveX: number;
  /** -1..1, forward is positive */
  moveY: number;
  /** radians; yaw 0 looks along +Z (Babylon is left-handed) */
  yaw: number;
  /** radians; positive looks down (Babylon camera convention) */
  pitch: number;
  /** Client estimate of the current server tick (optional, used for lag compensation). */
  viewTick?: number;
}

const q8 = (v: number) => Math.max(-127, Math.min(127, Math.round(v * 127)));

/** Round an input to exactly what the server will decode, so prediction matches. */
export function quantizeInput(f: InputFrame): InputFrame {
  return {
    seq: f.seq >>> 0,
    buttons: f.buttons & 0xff,
    moveX: q8(f.moveX) / 127,
    moveY: q8(f.moveY) / 127,
    yaw: Math.fround(f.yaw),
    pitch: Math.fround(f.pitch),
    viewTick: f.viewTick === undefined ? undefined : f.viewTick >>> 0,
  };
}

export const encodeMove = q8;
