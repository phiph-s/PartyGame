// Headless check of the vehicle sim (kart / tank / cycle) on a flat floor.
import RAPIER from '@dimforge/rapier3d-compat';
import { initPhysics } from '@party/shared/level.ts';
import { createCharacterBody, isDrifting, MODE_VEHICLE, newCharState, stepCharacter, vehicleSpeed, VEHICLES, VEH_CYCLE, VEH_KART, VEH_TANK } from '@party/shared/movement.ts';
import { BTN_JUMP, quantizeInput } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';

await initPhysics();
let fails = 0;
const check = (ok: boolean, msg: string) => { console.log(ok ? '  ok ' : 'FAIL ', msg); if (!ok) fails++; };

function drive(kind: number, plan: (t: number) => { x: number; y: number; jump?: boolean }, ticks: number, wall = false, hd = 0) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0));
  if (wall) world.createCollider(RAPIER.ColliderDesc.cuboid(500, 2, 0.5).setTranslation(0, 2, 20.5)); // wall across z = 20
  world.step();
  const s = newCharState(0, 1, 0, 0);
  s.hd = hd;
  s.mode = MODE_VEHICLE; s.vc = kind; s.ky = -50;
  const body = createCharacterBody(world, s);
  let seq = 0, maxSpeed = 0, drifted = false;
  for (let t = 0; t < ticks; t++) {
    const p = plan(t);
    const f = quantizeInput({ seq: ++seq, buttons: p.jump ? BTN_JUMP : 0, moveX: p.x, moveY: p.y, yaw: 0, pitch: 0 });
    stepCharacter(body, s, f, TICK_DT, () => {});
    maxSpeed = Math.max(maxSpeed, vehicleSpeed(s));
    drifted ||= isDrifting(s);
  }
  return { s, maxSpeed, drifted };
}

console.log('kart');
let r = drive(VEH_KART, () => ({ x: 0, y: 1 }), 240);
check(r.maxSpeed > 25 && r.maxSpeed < 28, `top speed ${r.maxSpeed.toFixed(1)} (~27)`);
check(Math.abs(r.s.px) < 0.05 && r.s.pz > 50, `straight line z=${r.s.pz.toFixed(1)} x=${r.s.px.toFixed(3)}`);
r = drive(VEH_KART, (t) => ({ x: t > 120 && t <= 150 ? 1 : 0, y: 1 }), 240);
check(r.s.hd > 0.8 && r.s.hd < 1.3 && r.s.px > 5, `steers right: heading ${r.s.hd.toFixed(2)}, x=${r.s.px.toFixed(1)}`);
r = drive(VEH_KART, () => ({ x: 0, y: 0 }), 60);
check(Math.abs(vehicleSpeed(r.s)) < 0.01 && Math.abs(r.s.hd) < 1e-6, 'no throttle: stays, no turning at standstill');
r = drive(VEH_KART, () => ({ x: 0, y: -1 }), 120);
check(vehicleSpeed(r.s) < -5, `reverses ${vehicleSpeed(r.s).toFixed(1)}`);
// drift: accelerate 2 s, drift right 1.6 s holding jump, release -> boost
r = drive(VEH_KART, (t) => ({ x: t >= 120 && t < 216 ? 1 : 0, y: 1, jump: t >= 120 && t < 216 }), 222);
check(r.drifted, 'drift engaged');
check(r.s.bt > 0.9, `mini-turbo after a long drift: ${r.s.bt.toFixed(2)} s`);
// holding the drift button on a straight must not charge or grant a turbo
r = drive(VEH_KART, () => ({ x: 0, y: 1, jump: true }), 240);
check(!r.drifted && r.s.jumpBuffer === 0 && r.s.bt === 0, 'straight-line drift button gives no charge or boost');

// clean corner at full lock and full speed: keeps (nearly) all of its speed
r = drive(VEH_KART, (t) => ({ x: t >= 240 ? 1 : 0, y: 1 }), 420);
check(vehicleSpeed(r.s) > 23.5, `full-lock corner holds speed: ${vehicleSpeed(r.s).toFixed(1)} m/s`);
// half lock: practically no loss
r = drive(VEH_KART, (t) => ({ x: t >= 240 ? 0.5 : 0, y: 1 }), 420);
check(vehicleSpeed(r.s) > 25, `half-lock corner: ${vehicleSpeed(r.s).toFixed(1)} m/s`);
// a key tap steers less than holding it (steering eases in)
const tap = drive(VEH_KART, (t) => ({ x: t >= 120 && t < 123 ? 1 : 0, y: 1 }), 130).s.hd;
const hold = drive(VEH_KART, (t) => ({ x: t >= 120 && t < 150 ? 1 : 0, y: 1 }), 160).s.hd;
check(tap > 0 && tap < 0.06 && hold > 0.6, `tap ${tap.toFixed(3)} rad vs hold ${hold.toFixed(2)} rad`);
// after a boost the speed glides back down instead of dropping
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0));
  world.step();
  const s = newCharState(0, 1, -400, 0); s.mode = MODE_VEHICLE; s.vc = VEH_KART; s.ky = -50;
  const body = createCharacterBody(world, s);
  const speeds: number[] = [];
  for (let t = 0; t < 420; t++) {
    if (t === 240) s.bt = 1;
    stepCharacter(body, s, quantizeInput({ seq: t + 1, buttons: 0, moveX: 0, moveY: 1, yaw: 0, pitch: 0 }), TICK_DT, () => {});
    speeds.push(vehicleSpeed(s));
  }
  let worst = 0;
  for (let i = 1; i < speeds.length; i++) worst = Math.min(worst, speeds[i] - speeds[i - 1]);
  check(worst > -0.15, `no speed cliff after a boost (worst drop per tick ${worst.toFixed(3)})`);
  const t90 = speeds.findIndex((v) => v > VEHICLES[VEH_KART].maxSpeed * 0.9);
  check(t90 > 40 && t90 < 110, `0 -> 90 % in ${(t90 / 60).toFixed(2)} s`);
}

// wall at 30°: slides along it, keeps the parallel part of the speed
r = drive(VEH_KART, () => ({ x: 0, y: 1 }), 150, true, Math.PI / 6);
check(r.s.pz < 20 && r.s.px > 15, `slides along a wall: (${r.s.px.toFixed(1)}, ${r.s.pz.toFixed(1)})`);
check(Math.abs(r.s.vz) < 0.5 && r.s.vx > 5, `velocity along the wall: (${r.s.vx.toFixed(1)}, ${r.s.vz.toFixed(1)})`);
r = drive(VEH_KART, () => ({ x: 0, y: 1 }), 150, true, 0);
check(r.s.pz < 20 && vehicleSpeed(r.s) < 1, `head-on into a wall: stops (${vehicleSpeed(r.s).toFixed(2)})`);

console.log('tank');
r = drive(VEH_TANK, () => ({ x: 1, y: 0 }), 60);
check(r.s.hd > 2 && Math.hypot(r.s.px, r.s.pz) < 0.1, `turns in place: heading ${r.s.hd.toFixed(2)}`);
r = drive(VEH_TANK, () => ({ x: 0, y: 1 }), 120);
check(r.maxSpeed <= 5.01 && r.s.pz > 8, `slow: ${r.maxSpeed.toFixed(1)} m/s`);

console.log('cycle');
r = drive(VEH_CYCLE, () => ({ x: 0, y: 0 }), 120);
check(Math.abs(vehicleSpeed(r.s) - VEHICLES[VEH_CYCLE].cruise) < 0.1, `cruises without throttle: ${vehicleSpeed(r.s).toFixed(1)}`);
r = drive(VEH_CYCLE, (t) => ({ x: t < 30 ? 1 : 0, y: 0 }), 120);
check(Math.abs(r.s.hd - VEHICLES[VEH_CYCLE].steer * 0.5) < 0.1, `turn rate ${r.s.hd.toFixed(2)} rad after 0.5 s`);

console.log('determinism');
const a = drive(VEH_KART, (t) => ({ x: Math.sin(t * 0.05), y: 1, jump: t % 90 > 50 }), 300).s;
const b = drive(VEH_KART, (t) => ({ x: Math.sin(t * 0.05), y: 1, jump: t % 90 > 50 }), 300).s;
check(a.px === b.px && a.pz === b.pz && a.hd === b.hd, 'same inputs -> bit-identical');
if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all vehicle checks passed');
