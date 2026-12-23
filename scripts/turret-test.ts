// Deathmatch arenas (spawns, turrets, walkability) and mounted gun rules: node scripts/turret-test.ts
import RAPIER from '@dimforge/rapier3d-compat';
import { initPhysics } from '@party/shared/level.ts';
import { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { dm } from '@party/shared/minigames/dm.ts';
import { dmMapOf, DM_MAPS } from '@party/shared/minigames/dm-maps.ts';
import { TURRET } from '@party/shared/minigames/turrets.ts';
import type { ArenaDef, TurretSpot } from '@party/shared/minigames/types.ts';
import { createCharacterBody, MODE_FREE, MODE_SCRIPTED, newCharState, stepCharacter, syncBody, type CharState } from '@party/shared/movement.ts';
import { BTN_FIRE, BTN_HOLD, BTN_JUMP, BTN_RELOAD, quantizeInput, type InputFrame } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { createDm } from '../packages/server/src/minigames/dm.ts';
import type { MinigameContext } from '../packages/server/src/minigames/types.ts';

await initPhysics();
let failures = 0;
const check = (name: string, ok: boolean, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(44)} ${info}`);
  if (!ok) failures++;
};

// ---------------------------------------------------------------- arenas

const fmt = (p: Vec3) => `(${p.x.toFixed(1)}, ${(p.y - 70.4).toFixed(1)}, ${p.z.toFixed(1)})`;
const still: InputFrame = { seq: 0, buttons: 0, moveX: 0, moveY: 0, yaw: 0, pitch: 0 };

/** every place a walking player can get to from spawn 0 (real movement: steps, ramps, drops; no jumps) */
function walkable(arena: ArenaDef, world: RAPIER.World): Vec3[] {
  const CELL = 0.7;
  const s = newCharState(arena.spawns[0].x, arena.spawns[0].y, arena.spawns[0].z);
  const body = createCharacterBody(world, s);
  const none = () => {};
  const settle = () => { for (let i = 0; i < 90; i++) { stepCharacter(body, s, still, TICK_DT, none); if (s.grounded && i > 2) break; } };
  const put = (p: Vec3) => { s.px = p.x; s.py = p.y; s.pz = p.z; s.vx = s.vy = s.vz = 0; s.grounded = true; syncBody(body, s); };
  const key = () => `${Math.round(s.px / CELL)}:${Math.round(s.py / 0.8)}:${Math.round(s.pz / CELL)}`;
  settle();
  const seen = new Set([key()]);
  const found: Vec3[] = [{ x: s.px, y: s.py, z: s.pz }];
  for (let i = 0; i < found.length && found.length < 40000; i++) {
    for (let d = 0; d < 8; d++) {
      put(found[i]);
      const f = { ...still, moveY: 1, yaw: d * Math.PI / 4 };
      for (let t = 0; t < 10; t++) stepCharacter(body, s, f, TICK_DT, none);
      settle();
      if (!s.grounded || s.py < arena.killY) continue;
      const k = key();
      if (!seen.has(k)) { seen.add(k); found.push({ x: s.px, y: s.py, z: s.pz }); }
    }
  }
  world.removeCharacterController(body.controller);
  world.removeCollider(body.collider, false);
  return found;
}

const seeds = new Map<string, number>();
for (let seed = 1; seeds.size < DM_MAPS.length && seed < 100; seed++) {
  const map = dmMapOf(dm.buildArena(seed));
  if (!seeds.has(map)) seeds.set(map, seed);
}
check('both maps come up', seeds.size === DM_MAPS.length, [...seeds].map(([m, s]) => `${m}=${s}`).join(' '));

for (let seed = 1; seed <= 12; seed++) {
  const arena = dm.buildArena(seed);
  const name = `${dmMapOf(arena)}#${seed}`;
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  new ArenaColliders(world, arena);
  const capsule = new RAPIER.Capsule(0.5, 0.39);
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const inside = (p: Vec3) => !!world.intersectionWithShape(p, q, capsule);
  const floorBelow = (p: Vec3) => world.castRay(new RAPIER.Ray(p, { x: 0, y: -1, z: 0 }), 5, true)?.timeOfImpact ?? 99;
  const bad = arena.spawns.filter((p) => inside(p) || floorBelow(p) > 1.15 || floorBelow(p) < 0.85);
  check(`${name} spawns free and on the ground`, arena.spawns.length >= 16 && !bad.length, `${arena.spawns.length} spawns ${bad.map(fmt).join(' ')}`);
  const stand = (t: TurretSpot) => ({ x: t.x, y: t.y + TURRET.standY + 0.02, z: t.z });
  const badT = (arena.turrets ?? []).filter((t) => inside(stand(t)) || floorBelow(stand(t)) > 1.0);
  check(`${name} turret spots free`, (arena.turrets?.length ?? 0) >= 3 && !badT.length, `${arena.turrets?.length} turrets ${badT.map((t) => fmt(stand(t))).join(' ')}`);
  if (seed !== seeds.get(dmMapOf(arena)) && seed > 4) continue;
  const spots = walkable(arena, world);
  const reached = (p: Vec3) => spots.some((s) => Math.hypot(s.x - p.x, s.z - p.z) < 1.1 && Math.abs(s.y - p.y) < 0.8);
  const lost = [...arena.spawns, ...(arena.turrets ?? []).map(stand)].filter((p) => !reached(p));
  check(`${name} all spawns + turrets walkable`, !lost.length, `${spots.length} places ${lost.map(fmt).join(' ')}`);
}

// ---------------------------------------------------------------- turret rules (through the dm server)

function game(seed: number) {
  const arena = dm.buildArena(seed);
  const chars = new Map<number, CharState>(arena.spawns.slice(0, 3).map((p, i) => [i, newCharState(p.x, p.y, p.z)]));
  let time = 0, state: any = null;
  const events: any[] = [];
  const ctx = {
    players: [0, 1, 2], arena, rnd: () => 0.5,
    get time() { return time; },
    viewTime: () => time,
    char: (id: number) => chars.get(id), isOut: () => false, alive: () => [0, 1, 2],
    addScore: () => {}, setScore: () => {}, score: () => 0, eliminate: () => {}, setStatus: () => {},
    setObject: () => {}, isObjectOn: () => true, knockback: () => {}, vehicle: () => {}, boost: () => {}, sync: () => {},
    teleport: (id: number, p: Vec3) => { const c = chars.get(id)!; c.px = p.x; c.py = p.y; c.pz = p.z; c.grounded = false; },
    raycastPlayers: () => null, blockedDistance: (_o: unknown, _d: unknown, max: number) => max,
    setState: (s: unknown) => { state = s; }, emit: (e: unknown) => events.push(e), emitTo: () => {},
  } as unknown as MinigameContext;
  const srv = createDm();
  srv.start(ctx);
  const prev = new Map<number, InputFrame>();
  const api = {
    arena, chars, events,
    state: () => state,
    time: () => time,
    use: (id: number) => srv.message!(ctx, id, { use: 1 }),
    input(id: number, buttons: number, yaw = 0, pitch = 0) {
      const f = quantizeInput({ seq: 1, buttons, moveX: 0, moveY: 0, yaw, pitch });
      chars.get(id)!.yaw = f.yaw;
      chars.get(id)!.pitch = f.pitch;
      srv.input!(ctx, id, f, prev.get(id));
      prev.set(id, f);
    },
    /** run for `seconds`, calling `each` every tick */
    run(seconds: number, each?: () => void) {
      for (let i = 0; i < Math.round(seconds * 60); i++) { time += TICK_DT; each?.(); srv.tick(ctx, TICK_DT); }
    },
    place(id: number, x: number, y: number, z: number) {
      const c = chars.get(id)!;
      c.px = x; c.py = y; c.pz = z;
    },
    shots: (id: number) => events.filter((e) => e.k === 's' && e.id === id).length,
    hp: (id: number) => state.hp[id] as number,
  };
  api.run(0.1);
  return api;
}

{
  const g = game(seeds.get('festung')!);
  const t = g.arena.turrets![0];
  const me = g.chars.get(0)!;
  // far away: nothing happens
  g.place(0, t.x + 5, t.y + 0.9, t.z);
  g.use(0); g.run(0.2);
  check('cannot mount from 5 m', me.mode === MODE_FREE && g.state().tu[0][0] === -1);
  g.place(0, t.x + 1.5, t.y + 0.9, t.z + 0.5);
  g.use(0); g.run(0.2);
  check('mount moves to the gunner spot', me.mode === MODE_SCRIPTED && me.px === t.x && me.pz === t.z && g.state().tu[0][0] === 0);
  g.place(1, t.x + 1.2, t.y + 0.9, t.z);
  g.use(1); g.run(0.2);
  check('an occupied turret is taken', g.chars.get(1)!.mode === MODE_FREE && g.state().tu[0][0] === 0);

  // targets on the turret floor 12 m ahead (+x), shooter aims at chest height
  const aim = Math.PI / 2, chest = Math.atan2(0.62, 12);
  g.place(1, t.x + 12, t.y + 0.9, t.z);
  g.place(2, t.x - 40, t.y + 0.9, t.z);
  g.run(0.4);
  g.input(0, BTN_HOLD, aim, chest);
  g.run(0.05);
  check('turret shot hits and turns the gun', g.hp(1) < 100 && Math.abs(g.state().tu[0][1] - aim) < 0.02, `hp ${g.hp(1)}`);
  check('own weapon is off while mounted', g.events.filter((e) => e.k === 's').every((e) => e.w === 3), `weapons ${[...new Set(g.events.filter((e) => e.k === 's').map((e) => e.w))]}`);
  let before = g.shots(0);
  g.run(1, () => g.input(0, BTN_HOLD, aim, chest));
  const rate = g.shots(0) - before;
  check('held fire is full auto', rate >= 10 && rate <= 13, `${rate} shots/s`);
  for (let i = 0; i < 300 && !g.state().tu[0][4]; i++) g.run(1 / 60, () => g.input(0, BTN_HOLD, aim, -0.8));
  g.run(0.15, () => g.input(0, BTN_HOLD, aim, -0.8));
  check('sustained fire overheats', g.state().tu[0][4] === 1, `heat ${g.state().tu[0][3]} after ${g.shots(0)} shots`);
  before = g.shots(0);
  g.run(0.8, () => g.input(0, BTN_HOLD, aim, -0.8));
  check('overheated gun is silent', g.shots(0) === before);
  g.run(2);
  g.input(0, 0, aim);
  g.input(0, BTN_FIRE, aim, -0.8);
  g.run(0.1);
  check('cools down and fires again', g.state().tu[0][4] === 0 && g.shots(0) === before + 1, `heat ${g.state().tu[0][3]}`);
  check('kill by turret is credited', g.events.some((e) => e.k === 'k' && e.by === 0 && e.v === 1 && e.w === 3) && g.state().k[0] === 1);

  g.input(0, 0, aim);
  g.input(0, BTN_JUMP, aim);
  g.run(0.1);
  check('jump leaves the turret, one step back', me.mode === MODE_FREE && g.state().tu[0][0] === -1 && Math.hypot(me.px - t.x, me.pz - t.z) > 1);
  g.use(0);
  check('short pause before mounting again', me.mode === MODE_FREE);
  g.run(0.5);
  g.use(0);
  check('mount again', me.mode === MODE_SCRIPTED);
  g.use(0); g.run(0.6);
  check('use leaves the turret', me.mode === MODE_FREE && g.state().tu[0][0] === -1);

  // the rifle's magazine: mounting drops a reload, and the pad's X (use + reload) never reloads
  g.input(0, 0, aim);
  g.input(0, BTN_FIRE, aim);
  g.input(0, 0, aim);
  g.input(0, BTN_RELOAD, aim);
  g.run(0.2);
  check('reload runs on foot', g.state().rl[0] > 0);
  g.place(0, t.x + 1.2, t.y + 0.9, t.z);
  g.use(0);
  g.input(0, 0, aim);
  g.input(0, BTN_RELOAD, aim);
  g.run(0.2);
  check('mounting drops the reload, X does not restart it', !g.state().rl[0] && g.state().a[0][0] === 7, `ammo ${g.state().a[0][0]}`);
  g.run(0.5);
  g.use(0);
  g.input(0, 0, aim);
  g.input(0, BTN_RELOAD, aim);
  g.run(0.2);
  check('leaving with X does not reload either', !g.state().rl[0] && me.mode === MODE_FREE);

  // the armor plate: from the front a body shot is stopped, from behind it is not
  g.run(3);
  g.use(0); g.input(0, 0, aim); g.run(2);
  g.place(2, t.x + 8, t.y + 0.9, t.z);
  g.run(0.4);
  const plate = Math.atan2(0.62, 8) + 0.012;
  g.input(2, 0, -aim, plate);
  g.input(2, BTN_FIRE, -aim, plate + 0.0);
  g.run(0.1);
  check('plate stops a frontal body shot', g.hp(0) === 100, `hp ${g.hp(0)}`);
  g.place(2, t.x - 8, t.y + 0.9, t.z);
  g.run(1);
  g.input(2, 0, aim, plate);
  g.input(2, BTN_FIRE, aim, plate);
  g.run(0.1);
  check('shot from behind hits the gunner', g.hp(0) < 100, `hp ${g.hp(0)}`);

  g.run(3, () => { g.input(2, 0, aim, plate); if (Math.round(g.time() * 60) % 40 === 0) g.input(2, BTN_FIRE, aim, plate); });
  check('a dead gunner frees the turret', g.state().tu[0][0] === -1 && g.state().x[0] >= 1, `deaths ${g.state().x[0]}`);
  g.run(2.5);
  check('respawned gunner walks again', me.mode === MODE_FREE);
}

console.log(failures ? `\n${failures} FAILED` : '\nall turret checks passed');
process.exit(failures ? 1 : 0);
