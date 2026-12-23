// Headless sanity check of the shared character sim (no network).
import RAPIER from '@dimforge/rapier3d-compat';
import { initPhysics, buildLevel, createLevelWorld, spawnPoint, respawnInto } from '@party/shared/level.ts';
import { createCharacterBody, MOVE, newCharState, stepCharacter } from '@party/shared/movement.ts';
import { BTN_JUMP, BTN_SNEAK, BTN_SPRINT, quantizeInput } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';

await initPhysics();
let failures = 0;
const check = (name: string, ok: boolean, info: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(28)} ${info}`);
  if (!ok) failures++;
};
const level = buildLevel();
const world = createLevelWorld(level);
const s = spawnPoint(0);
const body = createCharacterBody(world, s);
let seq = 0;
const run = (ticks: number, moveY: number, jump: (t: number) => boolean, label: string) => {
  for (let t = 0; t < ticks; t++) {
    const f = quantizeInput({ seq: ++seq, buttons: jump(t) ? BTN_JUMP : 0, moveX: 0, moveY, yaw: s.yaw, pitch: 0 });
    stepCharacter(body, s, f, TICK_DT, respawnInto(0));
  }
  console.log(label.padEnd(14), `pos=(${s.px.toFixed(2)}, ${s.py.toFixed(2)}, ${s.pz.toFixed(2)}) v=(${s.vx.toFixed(2)}, ${s.vy.toFixed(2)}, ${s.vz.toFixed(2)}) grounded=${s.grounded}`);
};
console.log('spawn y', s.py.toFixed(2), 'trees', level.trees.length, 'rocks', level.rocks.length, 'boxes', level.boxes.length);
run(60, 0, () => false, 'fall+settle');
run(6, 1, () => false, 'accel 0.1s');
run(30, 1, () => false, 'run 0.5s');
run(4, 0, () => false, 'stop 66ms');
let peak = -1e9; const y0 = s.py;
for (let t = 0; t < 60; t++) { run(1, 0, (tt) => t < 30, ''); peak = Math.max(peak, s.py); }
console.log('jump peak above ground', (peak - y0).toFixed(2));
// walk / sprint / sneak speeds on a clean flat floor (terrain curbs belong to the map tests)
const flatWorld = new RAPIER.World({ x: 0, y: 0, z: 0 });
flatWorld.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.5, 30).setTranslation(0, -0.5, 0));
for (const [name, buttons, want] of [['walk', 0, MOVE.walkSpeed], ['sprint', BTN_SPRINT, MOVE.sprintSpeed], ['sneak', BTN_SNEAK, MOVE.sneakSpeed]] as const) {
  const t = newCharState(0, 1, 0, 0), b = createCharacterBody(flatWorld, t);
  let n = 0;
  for (let i = 0; i < 90; i++) {
    stepCharacter(b, t, quantizeInput({ seq: ++n, buttons, moveX: 0, moveY: 1, yaw: 0, pitch: 0 }), TICK_DT, () => {});
  }
  const speed = Math.hypot(t.vx, t.vz);
  check(`${name} speed`, Math.abs(speed - want) < 0.15, `${speed.toFixed(2)} m/s (target ${want})`);
  flatWorld.removeCharacterController(b.controller); flatWorld.removeCollider(b.collider, false);
}
// standing and walking on flat ground must not bob the body (it shows as camera jitter)
{
  flatWorld.step();
  const t = newCharState(0, 1, 0, 0), b = createCharacterBody(flatWorld, t);
  let n = 0;
  const heights = (moveY: number) => {
    const ys: number[] = [];
    for (let i = 0; i < 90; i++) {
      stepCharacter(b, t, quantizeInput({ seq: ++n, buttons: 0, moveX: 0, moveY, yaw: 0, pitch: 0 }), TICK_DT, () => {});
      if (i >= 45) ys.push(t.py);
    }
    return (Math.max(...ys) - Math.min(...ys)) * 1000;
  };
  for (const [name, moveY, max] of [['height while standing', 0, 1], ['height while walking', 1, 15]] as const) {
    const mm = heights(moveY);
    check(name, t.grounded && mm <= max, `${mm.toFixed(2)} mm (max ${max})`);
  }
  flatWorld.removeCharacterController(b.controller); flatWorld.removeCollider(b.collider, false);
}
process.exit(failures ? 1 : 0);
// determinism: two fresh sims with same inputs -> same result
