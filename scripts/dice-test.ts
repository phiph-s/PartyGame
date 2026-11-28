// Checks that the physical die always shows the server's value on top (200 random throws, no rendering).
import { NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { initPhysics, buildLevel } from '@party/shared/level.ts';
import { makeThrow } from '@party/shared/game.ts';
import { DiceRoller } from '../packages/client/src/world/dice.ts';
await initPhysics();
const scene = new Scene(new NullEngine());
const level = buildLevel();
let settled = 0;
const dice = new DiceRoller(scene, level, { addShadowCaster() {} } as any, { onImpact() {}, onSettle() { settled++; } });
const FACES: Record<number, Vector3> = { 1: new Vector3(0,0,1), 6: new Vector3(0,0,-1), 2: new Vector3(1,0,0), 5: new Vector3(-1,0,0), 3: new Vector3(0,1,0), 4: new Vector3(0,-1,0) };
let ok = 0, bad = 0, minUp = 1, frames = 0;
for (let i = 0; i < 200; i++) {
  const value = 1 + (i % 6);
  const n = level.board.nodes[i % level.board.nodes.length];
  const thr = makeThrow({ x: n.x, y: n.y + 1.6, z: n.z }, Math.random() * 6.28, Math.random() - 0.5, Math.random);
  const late = i % 2 === 1; // half: value arrives after the throw started (local throw path)
  dice.throw([thr], late ? null : [value]);
  if (late) dice.setValues([value]);
  for (let t = 0; t < 200; t++) dice.update(1 / 60);
  const m = dice.mesh; m.computeWorldMatrix(true);
  let top = 0, best = -9;
  for (const v of [1, 2, 3, 4, 5, 6]) { const y = Vector3.TransformNormal(FACES[v], m.getWorldMatrix()).normalize().y; if (y > best) { best = y; top = v; } }
  if (top === value) ok++; else bad++;
  minUp = Math.min(minUp, best);
  frames += dice.dice[0].frameCount;
}
console.log({ ok, bad, settled, minUpness: minUp.toFixed(3), avgSimSeconds: (frames / 200 / 60).toFixed(2) });

// two dice thrown together (Doppelwürfel): both must show their value
let ok2 = 0, bad2 = 0;
for (let i = 0; i < 100; i++) {
  const n = level.board.nodes[i % level.board.nodes.length];
  const yaw = Math.random() * 6.28;
  const thrs = [makeThrow({ x: n.x, y: n.y + 1.6, z: n.z }, yaw - 0.12, 0, Math.random), makeThrow({ x: n.x, y: n.y + 1.6, z: n.z }, yaw + 0.12, 0, Math.random)];
  thrs[1].ox += Math.cos(yaw) * 0.5; thrs[1].oz -= Math.sin(yaw) * 0.5;
  const values = [1 + (i % 6), 1 + ((i * 5) % 6)];
  dice.throw(thrs, null);
  dice.setValues(values);
  for (let t = 0; t < 200; t++) dice.update(1 / 60);
  dice.dice.slice(0, 2).forEach((d, k) => {
    d.mesh.computeWorldMatrix(true);
    let top = 0, best = -9;
    for (const v of [1, 2, 3, 4, 5, 6]) { const y = Vector3.TransformNormal(FACES[v], d.mesh.getWorldMatrix()).normalize().y; if (y > best) { best = y; top = v; } }
    if (top === values[k]) ok2++; else bad2++;
  });
}
console.log({ twoDice: { ok: ok2, bad: bad2 } });
