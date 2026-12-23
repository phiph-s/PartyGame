import type { AvatarLook } from './avatar.ts';
import { encodeMove, type InputFrame } from './input.ts';
import type { CharState } from './movement.ts';
import type { GameAction, GameEvent, GameView } from './game.ts';
import type { Station } from './radio.ts';

/*
 * Two channels on one WebSocket:
 *  - text frames: JSON control messages (join, roster, ping). Rare, readability wins.
 *  - binary frames: hot path (inputs at 60 Hz, snapshots at 30 Hz).
 */

// ---------- JSON control messages ----------

export interface PlayerInfo {
  id: number;
  name: string;
  color: string;
  look: AvatarLook;
  connected: boolean;
}

export type RoomPhase = 'freeroam' | 'board' | 'minigame';

export type ClientMsg =
  | { t: 'hello'; name: string; token?: string; room?: string; look?: Partial<AvatarLook> }
  /** change the own figure (lobby only; a taken color is ignored) */
  | { t: 'look'; look: Partial<AvatarLook> }
  | { t: 'ping'; c: number }
  | { t: 'game'; act: GameAction }
  /** this browser can't play the room's station */
  | { t: 'radioDead'; id: string };

export type ServerMsg =
  | { t: 'welcome'; id: number; token: string; rejoined: boolean; room: string; phase: RoomPhase; players: PlayerInfo[] }
  | { t: 'roster'; players: PlayerInfo[] }
  /** diag: server-side counters for the F3 stats (fire presses received/used, dropped inputs, queue length) */
  | { t: 'pong'; c: number; tick: number; diag?: { fi: number; fu: number; dr: number; q: number } }
  | { t: 'game'; g: GameView }
  /** the station everyone in the room hears (on join and whenever it changes) */
  | { t: 'radio'; station: Station }
  | { t: 'events'; ev: GameEvent[] }
  /** minigame custom state (~10 Hz) and one-shot events, defined by each minigame */
  | { t: 'mg'; s: unknown }
  /** minigame events; p = private (only sent to this one player via ctx.emitTo) */
  | { t: 'mgEv'; e: unknown[]; p?: boolean }
  | { t: 'error'; msg: string }
  | { t: 'kicked'; reason: 'session_taken' | 'room_full' | 'timeout' };

// ---------- Binary messages ----------

export const MSG_INPUT = 1;
export const MSG_SNAPSHOT = 2;

export const INPUT_BYTES = 20;

export function encodeInput(f: InputFrame): ArrayBuffer {
  const buf = new ArrayBuffer(INPUT_BYTES);
  const v = new DataView(buf);
  v.setUint8(0, MSG_INPUT);
  v.setUint32(1, f.seq, true);
  v.setUint8(5, f.buttons);
  v.setInt8(6, encodeMove(f.moveX));
  v.setInt8(7, encodeMove(f.moveY));
  v.setFloat32(8, f.yaw, true);
  v.setFloat32(12, f.pitch, true);
  v.setUint32(16, f.viewTick ?? 0, true);
  return buf;
}

export function decodeInput(v: DataView): InputFrame {
  return {
    seq: v.getUint32(1, true),
    buttons: v.getUint8(5),
    moveX: v.getInt8(6) / 127,
    moveY: v.getInt8(7) / 127,
    yaw: v.getFloat32(8, true),
    pitch: v.getFloat32(12, true),
    viewTick: v.byteLength >= INPUT_BYTES && v.getUint32(16, true) !== 0 ? v.getUint32(16, true) : undefined,
  };
}

export interface SnapshotPlayer {
  id: number;
  /** Last input seq the server applied for this player (for reconciliation). */
  ackSeq: number;
  connected: boolean;
  state: CharState;
}

export interface Snapshot {
  tick: number;
  players: SnapshotPlayer[];
}

const PLAYER_BYTES = 1 + 4 + 1 + 1 + 1 + 18 * 4; // id, ack, flags, mode, vehicle class, pos, vel, yaw, pitch, coyote, buffer, anchor, leash, killY, knockback, heading, boost
const FLAG_GROUNDED = 1, FLAG_JUMP_HELD = 2, FLAG_CONNECTED = 4, FLAG_SNEAK = 8;

/*
 * Plain f32 for now (≈50 B/player). Later: quantize positions to u16 within map
 * bounds and delta-compress against the last acked snapshot.
 */
export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  const buf = new ArrayBuffer(6 + s.players.length * PLAYER_BYTES);
  const v = new DataView(buf);
  v.setUint8(0, MSG_SNAPSHOT);
  v.setUint32(1, s.tick, true);
  v.setUint8(5, s.players.length);
  let o = 6;
  for (const p of s.players) {
    const c = p.state;
    v.setUint8(o, p.id); o += 1;
    v.setUint32(o, p.ackSeq, true); o += 4;
    v.setUint8(o, (c.grounded ? FLAG_GROUNDED : 0) | (c.jumpHeld ? FLAG_JUMP_HELD : 0) | (p.connected ? FLAG_CONNECTED : 0) | (c.sneak ? FLAG_SNEAK : 0)); o += 1;
    v.setUint8(o, c.mode); o += 1;
    v.setUint8(o, c.vc); o += 1;
    for (const n of [c.px, c.py, c.pz, c.vx, c.vy, c.vz, c.yaw, c.pitch, c.coyote, c.jumpBuffer, c.ax, c.ay, c.az, c.leash, c.ky, c.kb, c.hd, c.bt]) {
      v.setFloat32(o, n, true); o += 4;
    }
  }
  return buf;
}

export function decodeSnapshot(v: DataView): Snapshot {
  const tick = v.getUint32(1, true);
  const count = v.getUint8(5);
  const players: SnapshotPlayer[] = [];
  let o = 6;
  for (let i = 0; i < count; i++) {
    const id = v.getUint8(o); o += 1;
    const ackSeq = v.getUint32(o, true); o += 4;
    const flags = v.getUint8(o); o += 1;
    const mode = v.getUint8(o); o += 1;
    const vc = v.getUint8(o); o += 1;
    const f = () => { const n = v.getFloat32(o, true); o += 4; return n; };
    const state: CharState = {
      px: f(), py: f(), pz: f(), vx: f(), vy: f(), vz: f(), yaw: f(), pitch: f(), coyote: f(), jumpBuffer: f(),
      ax: f(), ay: f(), az: f(), leash: f(), ky: f(), kb: f(), hd: f(), bt: f(), vc,
      grounded: (flags & FLAG_GROUNDED) !== 0,
      jumpHeld: (flags & FLAG_JUMP_HELD) !== 0,
      mode,
      sneak: (flags & FLAG_SNEAK) !== 0,
    };
    players.push({ id, ackSeq, connected: (flags & FLAG_CONNECTED) !== 0, state });
  }
  return { tick, players };
}
