import { TILE_RADIUS } from '@party/shared/board.ts';
import type { Level } from '@party/shared/level.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, MODE_SCRIPTED } from '@party/shared/movement.ts';
import type { Audio, Sfx } from './audio.ts';

export type Surface = 'grass' | 'stone' | 'wood' | 'sand' | 'water';

const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
/** Distance between footfalls; at walking speed (7 m/s) that is ~3.2 steps per second. */
const STRIDE = 2.2;
const SFX: Record<Surface, Sfx> = { grass: 'stepGrass', stone: 'stepStone', wood: 'stepWood', sand: 'stepSand', water: 'stepWater' };

/** What is under the feet at (x, feetY, z)? Mirrors how the level is built/colored. */
export function surfaceAt(level: Level, x: number, feetY: number, z: number): Surface {
  for (const n of level.board.nodes) {
    if (Math.abs(feetY - n.y) < 0.35 && Math.hypot(x - n.x, z - n.z) < TILE_RADIUS * 1.05) return 'stone';
  }
  for (const b of level.boxes) {
    if (Math.abs(feetY - (b.y + b.hy)) > 0.35) continue;
    // box footprint in its local frame
    const dx = x - b.x, dz = z - b.z, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    if (Math.abs(lx) <= b.hx + 0.2 && Math.abs(lz) <= b.hz + 0.2) return b.kind === 'wood' || b.kind === 'plank' || b.kind === 'crate' ? 'wood' : 'stone';
  }
  for (const c of level.cyls) {
    if (c.collide === false || Math.abs(feetY - (c.y + c.hh)) > 0.35) continue;
    if (Math.hypot(x - c.x, z - c.z) <= (c.rTop ?? c.r)) return c.kind === 'grass' ? 'grass' : c.kind === 'sand' ? 'sand' : c.kind === 'wood' || c.kind === 'plank' ? 'wood' : 'stone';
  }
  const ground = level.ground;
  const h = ground(x, z);
  if (level.terrain && feetY < 0.05) return 'water';
  if (!level.terrain || Math.abs(feetY - h) > 0.6) return 'wood';
  if (h < 0.75) return 'sand';
  const slope = Math.hypot(ground(x + 0.5, z) - h, ground(x, z + 0.5) - h) / 0.5;
  if (slope > 0.95 || h > 6.8) return 'stone';
  return 'grass';
}

/** Distance-based footfalls (not time-based): steps match the actual ground covered. */
export class Footsteps {
  private acc = new Map<number, number>();
  level: Level;
  private audio: Audio;

  constructor(level: Level, audio: Audio) {
    this.level = level;
    this.audio = audio;
  }

  update(id: number, p: { x: number; y: number; z: number }, v: { vx: number; vz: number; grounded: boolean; mode: number; sneak?: boolean }, dt: number, own: boolean) {
    const speed = Math.hypot(v.vx, v.vz);
    // sneaking is silent for everyone else; you still hear your own steps, barely
    if (!v.grounded || v.mode === MODE_SCRIPTED || speed < 0.8 || (v.sneak && !own)) {
      // first footfall comes quickly after starting to move again
      this.acc.set(id, STRIDE * 0.7);
      return;
    }
    let a = (this.acc.get(id) ?? 0) + speed * dt;
    if (a >= STRIDE) {
      a -= STRIDE;
      const surf = surfaceAt(this.level, p.x, p.y - FOOT, p.z);
      this.audio.play(SFX[surf], {
        at: own ? undefined : p,
        gain: (own ? (v.sneak ? 0.04 : 0.16) : 0.2) * Math.min(1, 0.5 + speed / 10),
        pitch: 0.92 + Math.random() * 0.16,
      });
    }
    this.acc.set(id, a);
  }

  forget(id: number) { this.acc.delete(id); }
}
