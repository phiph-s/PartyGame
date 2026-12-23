// Kart-vs-kart contact on the real track: separation, damped impulse and feedback event.
import { createKart } from '../packages/server/src/minigames/kart.ts';
import { kart, KART_TRACK } from '@party/shared/minigames/kart.ts';
import { trackAt } from '@party/shared/minigames/timetrial-track.ts';
import { MODE_VEHICLE, newCharState, vehicleSpeed, VEH_KART } from '@party/shared/movement.ts';
import { TICK_DT } from '@party/shared/constants.ts';
import type { InputFrame } from '@party/shared/input.ts';
import type { MinigameContext } from '../packages/server/src/minigames/types.ts';

const chars = new Map([[0, newCharState(0, 0, 0)], [1, newCharState(0, 0, 0)]]);
const events: { k?: string }[] = [];
let syncs = 0;
const ctx = {
  players: [0, 1], arena: kart.buildArena(), rnd: () => 0.5, time: 1,
  viewTime: (f: InputFrame) => (f.viewTick ?? 60) / 60,
  char: (id: number) => chars.get(id), isOut: () => false, alive: () => [0, 1],
  addScore: () => {}, setScore: () => {}, score: () => 0, eliminate: () => {}, setStatus: () => {},
  setObject: () => {}, isObjectOn: () => true, teleport: () => {}, sync: () => { syncs++; }, knockback: () => {},
  vehicle: (id: number, kind: number) => { const c = chars.get(id)!; c.mode = MODE_VEHICLE; c.vc = kind || VEH_KART; }, boost: () => {},
  raycastPlayers: () => null, blockedDistance: (_o: unknown, _d: unknown, max: number) => max,
  setState: () => {}, emit: (e: { k?: string }) => events.push(e), emitTo: () => {},
} as unknown as MinigameContext;

const server = createKart();
server.start(ctx);
for (const [id, d, speed] of [[0, 20, 12], [1, 20.8, -12]] as const) {
  const p = trackAt(KART_TRACK, d);
  const c = chars.get(id)!;
  c.px = p.x; c.py = p.y + 1.1; c.pz = p.z; c.hd = p.h;
  c.vx = Math.sin(p.h) * speed; c.vz = Math.cos(p.h) * speed;
}
const before = Math.hypot(chars.get(0)!.px - chars.get(1)!.px, chars.get(0)!.pz - chars.get(1)!.pz);
server.tick(ctx, TICK_DT);
const after = Math.hypot(chars.get(0)!.px - chars.get(1)!.px, chars.get(0)!.pz - chars.get(1)!.pz);
const va = vehicleSpeed(chars.get(0)!), vb = vehicleSpeed(chars.get(1)!);
let failures = 0;
const check = (name: string, ok: boolean, info: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(34)} ${info}`);
  if (!ok) failures++;
};
check('karts separate on contact', after > before && after >= 1.34, `${before.toFixed(2)} -> ${after.toFixed(2)} m`);
check('head-on speeds are damped', Math.abs(va - 2) < 0.01 && Math.abs(vb + 2) < 0.01, `${va.toFixed(2)} / ${vb.toFixed(2)} m/s`);
check('colliders resynchronized', syncs === 2, `${syncs} syncs`);
check('bump feedback emitted', events.some((e) => e.k === 'bump'), events.map((e) => e.k).join(','));
process.exit(failures ? 1 : 0);
