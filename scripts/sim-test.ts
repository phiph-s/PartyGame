// Headless sanity check of the shared character sim (no network).
import { initPhysics, buildLevel, createLevelWorld, spawnPoint, respawnInto } from '@party/shared/level.ts';
import { createCharacterBody, stepCharacter } from '@party/shared/movement.ts';
import { BTN_JUMP, quantizeInput } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';

await initPhysics();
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
// determinism: two fresh sims with same inputs -> same result
