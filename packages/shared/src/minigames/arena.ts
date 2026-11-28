import RAPIER from '@dimforge/rapier3d-compat';
import type { ArenaDef } from './types.ts';

/** Convex prism with `n` corners, matching Babylon's CreateCylinder(tessellation n). */
function prismHull(r: number, hh: number, n: number): RAPIER.ColliderDesc {
  const pts = new Float32Array(n * 2 * 3);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = Math.cos(a) * r, z = -Math.sin(a) * r;
    pts.set([x, -hh, z, x, hh, z], i * 6);
  }
  return RAPIER.ColliderDesc.convexHull(pts) ?? RAPIER.ColliderDesc.cylinder(hh, r);
}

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
        : (o.tess ?? 12) <= 12
          ? prismHull(o.hx, o.hy, o.tess ?? 12) // match the low-poly mesh (hexagons collide as hexagons)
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
    let changed = false;
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (!c) continue;
      const isOff = this.off.has(i), shouldOff = want.has(i);
      if (isOff !== shouldOff) { c.setEnabled(!shouldOff); changed = true; }
    }
    this.off = want;
    // enabling/disabling only reaches scene queries (character controller, rays) after a step
    if (changed) this.world.step();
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
