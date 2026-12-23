import { INTERP_DELAY_TICKS, TICK_RATE } from '@party/shared/constants.ts';
import type { Snapshot } from '@party/shared/protocol.ts';
import { lerp, lerpAngle } from '@party/shared/spring.ts';

export interface RemoteView {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  grounded: boolean;
  sneak: boolean;
  connected: boolean;
  /** movement mode (MODE_SCRIPTED = board hop) */
  mode: number;
  /** vehicle (MODE_VEHICLE): heading, class (0 = on foot), boosting */
  hd: number; vc: number; bt: number;
}

const BUFFER_SIZE = 32;

/**
 * Snapshot interpolation for other players: render them slightly in the past
 * (INTERP_DELAY_TICKS) between two known server states. Smooth regardless of
 * network jitter, at the cost of ~100 ms visual delay for others only.
 */
export class RemoteBuffer {
  private snaps: Snapshot[] = [];
  /** Estimated (serverTick - localTimeInTicks), smoothed. */
  private offset: number | null = null;

  push(s: Snapshot) {
    const localTicks = (performance.now() / 1000) * TICK_RATE;
    const sample = s.tick - localTicks;
    // Fast to catch up when we're behind, slow to drift back (jitter makes samples look late).
    if (this.offset === null || Math.abs(sample - this.offset) > TICK_RATE) this.offset = sample;
    else this.offset += (sample - this.offset) * (sample > this.offset ? 0.2 : 0.02);
    this.snaps.push(s);
    if (this.snaps.length > BUFFER_SIZE) this.snaps.shift();
  }

  clear() { this.snaps = []; this.offset = null; }

  /** Estimated current server tick (no interpolation delay). */
  serverTick(): number {
    return this.offset === null ? 0 : (performance.now() / 1000) * TICK_RATE + this.offset;
  }

  get latest(): Snapshot | undefined { return this.snaps[this.snaps.length - 1]; }

  /** Interpolated state of every player except `exclude`. */
  sample(exclude: number, out: Map<number, RemoteView>) {
    out.clear();
    if (this.offset === null || this.snaps.length === 0) return;
    const renderTick = (performance.now() / 1000) * TICK_RATE + this.offset - INTERP_DELAY_TICKS;

    let a = this.snaps[0], b = this.snaps[0];
    for (let i = this.snaps.length - 1; i >= 0; i--) {
      if (this.snaps[i].tick <= renderTick) { a = this.snaps[i]; b = this.snaps[Math.min(i + 1, this.snaps.length - 1)]; break; }
    }
    const span = b.tick - a.tick;
    const t = span > 0 ? Math.min(1, Math.max(0, (renderTick - a.tick) / span)) : 0;

    for (const pb of b.players) {
      if (pb.id === exclude) continue;
      const pa = a.players.find((p) => p.id === pb.id) ?? pb;
      const sa = pa.state, sb = pb.state;
      // Respawn/teleport: don't interpolate across it.
      const jump = Math.hypot(sb.px - sa.px, sb.pz - sa.pz) > 4;
      const tt = jump ? 1 : t;
      out.set(pb.id, {
        x: lerp(sa.px, sb.px, tt), y: lerp(sa.py, sb.py, tt), z: lerp(sa.pz, sb.pz, tt),
        vx: lerp(sa.vx, sb.vx, tt), vy: lerp(sa.vy, sb.vy, tt), vz: lerp(sa.vz, sb.vz, tt),
        yaw: lerpAngle(sa.yaw, sb.yaw, tt), pitch: lerp(sa.pitch, sb.pitch, tt),
        grounded: tt < 0.5 ? sa.grounded : sb.grounded,
        sneak: sb.sneak,
        connected: pb.connected,
        mode: sb.mode,
        hd: lerpAngle(sa.hd, sb.hd, tt), vc: sb.vc, bt: sb.bt,
      });
    }
  }
}
