import type RAPIER from '@dimforge/rapier3d-compat';
import { TICK_DT } from '@party/shared/constants.ts';
import type { InputFrame } from '@party/shared/input.ts';
import { respawnInto } from '@party/shared/level.ts';
import { copyCharState, createCharacterBody, MOVE, newCharState, stepCharacter, syncBody, type CharacterBody, type CharState } from '@party/shared/movement.ts';
import type { SnapshotPlayer } from '@party/shared/protocol.ts';

const MAX_PENDING = 180;
const SNAP_THRESHOLD = 2.5; // larger corrections teleport instead of smoothing

/**
 * Client-side prediction for the local player.
 * Every tick: apply input locally right away, remember it.
 * Every snapshot: reset to the server state, drop acked inputs, replay the rest.
 * Since sim + inputs are bit-identical, corrections only happen on real
 * divergence (packet loss, other players blocking, server-side events).
 */
export class LocalPlayer {
  readonly id: number;
  state: CharState;
  prev: CharState;
  private body: CharacterBody;
  private pending: InputFrame[] = [];
  private respawn: (s: CharState) => void;
  /** Visual-only offset that absorbs reconciliation error and decays to zero. */
  errX = 0; errY = 0; errZ = 0;
  initialized = false;
  lastCorrection = 0;

  constructor(world: RAPIER.World, id: number, spawn?: (id: number) => CharState) {
    this.id = id;
    this.state = newCharState(0, 5, 0);
    this.prev = newCharState(0, 5, 0);
    this.body = createCharacterBody(world, this.state);
    const fallback = respawnInto(id, spawn);
    // In a minigame arena the server decides what falling means (eliminated/respawn): don't guess.
    this.respawn = (s) => { if (s.ky <= MOVE.killY + 0.01) fallback(s); };
  }

  /** Remove our collider/controller from the prediction world (leaving a room). */
  dispose(world: RAPIER.World) {
    world.removeCharacterController(this.body.controller);
    world.removeCollider(this.body.collider, false);
  }

  /** One fixed tick with a fresh (already quantized) input. */
  tick(f: InputFrame) {
    copyCharState(this.prev, this.state);
    stepCharacter(this.body, this.state, f, TICK_DT, this.respawn);
    this.pending.push(f);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
  }

  reconcile(sp: SnapshotPlayer) {
    if (!this.initialized) {
      copyCharState(this.state, sp.state);
      copyCharState(this.prev, sp.state);
      syncBody(this.body, this.state);
      this.initialized = true;
      return;
    }
    while (this.pending.length && this.pending[0].seq <= sp.ackSeq) this.pending.shift();

    const bx = this.state.px, by = this.state.py, bz = this.state.pz;
    // Keep the predicted look (yaw/pitch are client-owned for the camera).
    const yaw = this.state.yaw, pitch = this.state.pitch;
    copyCharState(this.state, sp.state);
    syncBody(this.body, this.state);
    for (const f of this.pending) stepCharacter(this.body, this.state, f, TICK_DT, this.respawn);
    this.state.yaw = yaw; this.state.pitch = pitch;

    const dx = bx - this.state.px, dy = by - this.state.py, dz = bz - this.state.pz;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-4) return;
    this.lastCorrection = d;
    // Shift prev too, so render interpolation stays continuous.
    this.prev.px -= dx; this.prev.py -= dy; this.prev.pz -= dz;
    if (d > SNAP_THRESHOLD) { this.errX = this.errY = this.errZ = 0; return; }
    this.errX += dx; this.errY += dy; this.errZ += dz;
  }

  /** Interpolated render position (between last two ticks) plus decaying error. */
  renderPos(alpha: number, dt: number, out: { x: number; y: number; z: number }) {
    const k = Math.exp(-18 * dt);
    this.errX *= k; this.errY *= k; this.errZ *= k;
    out.x = this.prev.px + (this.state.px - this.prev.px) * alpha + this.errX;
    out.y = this.prev.py + (this.state.py - this.prev.py) * alpha + this.errY;
    out.z = this.prev.pz + (this.state.pz - this.prev.pz) * alpha + this.errZ;
    return out;
  }

  get pendingCount() { return this.pending.length; }
}
