// Headless lap on the real Kart-Chaos track with a simple pure-pursuit driver (no items, no pads, no jumps):
// node scripts/kart-lap.ts  -> lap time, min/avg speed, and every tick the speed dropped noticeably.
// Shows where the vehicle sim (not the driver) costs speed: walls, curbs, slopes, collider seams.
import RAPIER from '@dimforge/rapier3d-compat';
import { initPhysics } from '@party/shared/level.ts';
import { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { kart, KART_TRACK } from '@party/shared/minigames/kart.ts';
import { locate, newLoc, trackAt } from '@party/shared/minigames/timetrial-track.ts';
import { createCharacterBody, MODE_VEHICLE, newCharState, stepCharacter, vehicleSpeed, VEH_KART } from '@party/shared/movement.ts';
import { quantizeInput } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';

await initPhysics();
const T = KART_TRACK;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const def = kart.buildArena();
new ArenaColliders(world, def);
const st = trackAt(T, 2);
const s = newCharState(st.x, st.y + 1.1, st.z, st.h);
s.hd = st.h; s.mode = MODE_VEHICLE; s.vc = VEH_KART; s.ky = def.killY;
const body = createCharacterBody(world, s);
const loc = newLoc();
let hint = 0, prev = 0, dist = 0, lastD = 0, minV = 99, sumV = 0, n = 0, drops = 0, falls = 0;
const LOOK = Number(process.argv[2] ?? 9);
for (let t = 0; t < 60 * 40; t++) {
  locate(T, s.px, s.py, s.pz, hint, loc); hint = loc.i;
  let dd = loc.d - lastD; if (dd < -T.length / 2) dd += T.length; dist += dd; lastD = loc.d;
  if (dist >= T.length) { console.log(`lap ${(t / 60).toFixed(2)} s`); break; }
  const v = vehicleSpeed(s);
  const tgt = trackAt(T, loc.d + LOOK + v * 0.15, -loc.lat * 0.3);
  let err = Math.atan2(tgt.x - s.px, tgt.z - s.pz) - s.hd;
  err = Math.atan2(Math.sin(err), Math.cos(err));
  // KEYS=1: a keyboard driver (full lock or nothing)
  const steer = process.env.KEYS ? (Math.abs(err) > 0.04 ? Math.sign(err) : 0) : Math.max(-1, Math.min(1, err * 3));
  stepCharacter(body, s, quantizeInput({ seq: t + 1, buttons: 0, moveX: steer, moveY: 1, yaw: s.hd, pitch: 0 }), TICK_DT, () => { falls++; const r = trackAt(T, loc.d); s.px = r.x; s.py = r.y + 1.1; s.pz = r.z; s.vx = s.vz = s.vy = 0; s.hd = r.h; });
  const nv = vehicleSpeed(s);
  if (t > 90) { minV = Math.min(minV, nv); sumV += nv; n++; }
  if (t > 90 && prev - nv > 0.6) { drops++; if (drops < 25) console.log(`drop ${(prev).toFixed(1)} -> ${nv.toFixed(1)} at d=${loc.d.toFixed(0)} lat=${loc.lat.toFixed(1)} steer=${steer.toFixed(2)} grounded=${s.grounded}`); }
  if (process.env.LOW && t > 90 && nv < 21.5 && t % 6 === 0) console.log(`low ${nv.toFixed(1)} d=${loc.d.toFixed(0)} steer=${steer.toFixed(2)} g=${s.grounded} up=${loc.up.toFixed(1)}`);
  prev = nv;
}
console.log(`min ${minV.toFixed(1)} avg ${(sumV / n).toFixed(1)} m/s, ${drops} drops > 0.6 m/s per tick, ${falls} falls, track ${T.length.toFixed(0)} m`);
