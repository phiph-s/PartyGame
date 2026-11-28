import RAPIER from '@dimforge/rapier3d-compat';
import type { ArenaDef } from './types.ts';

/**
 * Collision for an arena inside an existing Rapier world (server room world and the
 * client prediction world). Objects can be switched off and kinematic ones moved.
 */
export class ArenaColliders {
  private world: RAPIER.World;
  private colliders: (RAPIER.Collider | null)[] = [];
  private off = new Set<number>();

  constructor(world: RAPIER.World, def: ArenaDef) {
    this.world = world;
    for (const o of def.objects) {
      if (o.collide === false) { this.colliders.push(null); continue; }
      const desc = o.kind === 'box'
        ? RAPIER.ColliderDesc.cuboid(o.hx, o.hy, o.hz)
        : RAPIER.ColliderDesc.cylinder(o.hy, o.hx);
      const yaw = o.yaw ?? 0;
      desc.setTranslation(o.x, o.y, o.z).setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
      this.colliders.push(world.createCollider(desc));
    }
    world.step(); // refresh the broad phase so scene queries see the new statics
  }

  /** Sync the set of switched-off objects (idempotent). */
  setOff(off: readonly number[]) {
    const want = new Set(off);
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (!c) continue;
      const isOff = this.off.has(i), shouldOff = want.has(i);
      if (isOff !== shouldOff) c.setEnabled(!shouldOff);
    }
    this.off = want;
  }

  move(index: number, x: number, y: number, z: number, yaw: number) {
    const c = this.colliders[index];
    if (!c) return;
    c.setTranslation({ x, y, z });
    c.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
  }

  /** Call after moving kinematic objects so queries (character controller, rays) see them. */
  refresh() { this.world.step(); }

  dispose() {
    for (const c of this.colliders) if (c) this.world.removeCollider(c, false);
    this.colliders = [];
  }
}
