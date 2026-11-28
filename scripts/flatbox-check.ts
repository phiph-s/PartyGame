// Walk across flat colliders and count ticks where horizontal speed collapses (KCC stall check).
import RAPIER from '@dimforge/rapier3d-compat';
import { initPhysics } from '@party/shared/level.ts';
import { createCharacterBody, newCharState, stepCharacter, type CharacterBody } from '@party/shared/movement.ts';
import { quantizeInput } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';
await initPhysics();
type Tweak = [string, (b: CharacterBody) => void];
const tweaks: Tweak[] = [
  ['shipped', () => {}], // whatever createCharacterBody configures
];
for (const [label, tweak] of tweaks) {
  const res: string[] = [];
  for (const kind of ['box', 'hull', 'terrain-like']) {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    if (kind === 'box') world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.4, 20).setTranslation(0, 70, 0));
    else if (kind === 'hull') {
      const n = 6, r = 25, hh = 0.4, pts = new Float32Array(n * 6);
      for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; pts.set([Math.cos(a) * r, -hh, -Math.sin(a) * r, Math.cos(a) * r, hh, -Math.sin(a) * r], i * 6); }
      world.createCollider(RAPIER.ColliderDesc.convexHull(pts)!.setTranslation(0, 70, 0));
    } else {
      // flat trimesh grid like the island terrain
      const n = 20, cell = 2, v: number[] = [], idx: number[] = [];
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) v.push(-20 + i * cell, 70.4, -20 + j * cell);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
      world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(idx)));
    }
    world.step();
    const s = newCharState(-15, 71.5, 0, Math.PI / 2);
    s.ky = 60;
    const body = createCharacterBody(world, s);
    tweak(body);
    let drops = 0, seq = 0;
    for (let t = 0; t < 300; t++) {
      const yaw = Math.PI / 2 + Math.sin(t / 40) * 0.6;
      stepCharacter(body, s, quantizeInput({ seq: ++seq, buttons: 0, moveX: 0, moveY: 1, yaw, pitch: 0 }), TICK_DT, () => {});
      if (t > 20 && Math.hypot(s.vx, s.vz) < 3) drops++;
    }
    res.push(`${kind}:${drops}`);
  }
  console.log(label.padEnd(14), res.join('  '));
}
