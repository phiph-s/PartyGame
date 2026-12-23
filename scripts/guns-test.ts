// Direct hitscan checks: current positions vs. bounded lag compensation and viewTick wire encoding.
import { Guns } from '../packages/server/src/minigames/guns.ts';
import { GUN, MG, RIFLE, SHOTGUN, stdWeapon, STD_LOADOUT, W_MG, W_RIFLE, W_SHOTGUN } from '@party/shared/minigames/guns.ts';
import { BTN_FIRE, BTN_HOLD, BTN_RELOAD, quantizeInput, type InputFrame } from '@party/shared/input.ts';
import { TICK_DT } from '@party/shared/constants.ts';
import { newCharState, type CharState } from '@party/shared/movement.ts';
import { decodeInput, decodeSnapshot, encodeInput, encodeSnapshot, INPUT_BYTES } from '@party/shared/protocol.ts';
import type { MinigameContext } from '../packages/server/src/minigames/types.ts';

let failures = 0;
const check = (name: string, ok: boolean, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(36)} ${info}`);
  if (!ok) failures++;
};

function setup(lagCompensated: boolean, place?: (shooter: CharState, target: CharState) => void) {
  const chars = new Map([[0, newCharState(0, 2.5, 0)], [1, newCharState(10, 3, 0)]]);
  let time = 0;
  const ctx = {
    players: [0, 1], arena: {}, rnd: () => 0.5,
    get time() { return time; },
    viewTime: (f: InputFrame) => (f.viewTick ?? Math.round(time * 60)) / 60,
    char: (id: number) => chars.get(id), isOut: () => false, alive: () => [0, 1],
    addScore: () => {}, setScore: () => {}, score: () => 0, eliminate: () => {}, setStatus: () => {},
    setObject: () => {}, isObjectOn: () => true, teleport: () => {}, knockback: () => {}, vehicle: () => {}, boost: () => {},
    raycastPlayers: () => null, blockedDistance: (_o: unknown, _d: unknown, max: number) => max,
    setState: () => {}, emit: () => {}, emitTo: () => {},
  } as unknown as MinigameContext;
  const guns = new Guns({ weapon: () => RIFLE, loadout: [W_RIFLE], respawn: null, protect: 0, duration: 60 });
  guns.start(ctx, () => 30);
  place?.(chars.get(0)!, chars.get(1)!);
  for (let i = 0; i < 18; i++) {
    time += TICK_DT;
    if (!place) chars.get(1)!.pz = time * 5;
    guns.tick(ctx);
  }
  const f = quantizeInput({ seq: 1, buttons: BTN_FIRE, moveX: 0, moveY: 0, yaw: Math.PI / 2, pitch: 0, ...(lagCompensated ? { viewTick: 6 } : {}) });
  guns.input(ctx, 0, f, undefined);
  return { hp: guns.ps.get(1)!.hp, time, targetZ: chars.get(1)!.pz };
}

const withoutLag = setup(false);
check('current-position shot misses moved target', withoutLag.hp === 30, `hp ${withoutLag.hp}, target z ${withoutLag.targetZ.toFixed(2)}`);
const withLag = setup(true);
check('rewound shot hits displayed target', withLag.hp === 4, `hp ${withLag.hp}, server time ${withLag.time.toFixed(2)}`);

const wire = quantizeInput({ seq: 42, buttons: BTN_FIRE, moveX: 0.5, moveY: -0.5, yaw: 1.25, pitch: -0.25, viewTick: 12345 });
const decoded = decodeInput(new DataView(encodeInput(wire)));
check('viewTick survives input encoding', encodeInput(wire).byteLength === INPUT_BYTES && decoded.viewTick === 12345 && decoded.seq === 42, `bytes ${INPUT_BYTES}, tick ${decoded.viewTick}`);

// a shot just above a sneaking head: hits the standing target, passes over the sneaking one
const overHead = (sneak: boolean) => setup(false, (a, b) => { a.py = b.py + 0.75 - 0.62; b.sneak = sneak; });
check('head-high shot hits standing target', overHead(false).hp < 30, `hp ${overHead(false).hp}`);
check('head-high shot misses sneaking target', overHead(true).hp === 30, `hp ${overHead(true).hp}`);

const sneaking = newCharState(1, 3, 2);
sneaking.sneak = true;
const snap = decodeSnapshot(new DataView(encodeSnapshot({ tick: 7, players: [{ id: 1, ackSeq: 3, connected: true, state: sneaking }] })));
check('sneak survives snapshot encoding', snap.players[0].state.sneak === true && snap.players[0].connected, `sneak ${snap.players[0].state.sneak}`);

// ---- magazines, reload, damage direction ----
function range(secret = false) {
  const chars = new Map([[0, newCharState(0, 2.5, 0)], [1, newCharState(10, 2.5, 0)]]);
  let time = 0, seq = 0, prev: InputFrame | undefined;
  const events: { k: string; to?: number; [key: string]: unknown }[] = [];
  const ctx = {
    players: [0, 1], arena: {}, rnd: () => 0.5,
    get time() { return time; },
    viewTime: () => time,
    char: (id: number) => chars.get(id), isOut: () => false, setScore: () => {}, teleport: () => {},
    blockedDistance: (_o: unknown, _d: unknown, max: number) => max,
    emit: (e: { k: string }) => events.push(e), emitTo: (to: number, e: { k: string }) => events.push({ ...e, to }),
  } as unknown as MinigameContext;
  const guns = new Guns({ weapon: stdWeapon, loadout: STD_LOADOUT, respawn: 2, protect: 0, duration: 600, secret });
  guns.start(ctx, () => 1e6);
  const me = guns.ps.get(0)!;
  /** run `seconds` of ticks while holding `buttons` */
  const run = (seconds: number, buttons = 0) => {
    for (let i = 0; i < Math.round(seconds / TICK_DT); i++) {
      time += TICK_DT;
      guns.tick(ctx);
      const f = quantizeInput({ seq: ++seq, buttons, moveX: 0, moveY: 0, yaw: Math.PI / 2, pitch: 0 });
      guns.input(ctx, 0, f, prev);
      prev = f;
    }
  };
  const shots = () => events.filter((e) => e.k === 's').length;
  /** one trigger pull, then wait out the cooldown */
  const pull = (cooldown: number) => { run(TICK_DT, BTN_FIRE); run(cooldown); };
  return { guns, ctx, me, run, pull, shots, events, ammo: () => guns.ammoOf(me, me.weapon) };
}

{
  const r = range();
  for (let i = 0; i < RIFLE.mag!; i++) r.pull(RIFLE.cooldown);
  check('magazine empties, reload starts itself', r.shots() === RIFLE.mag && r.ammo() === 0 && r.me.reloadUntil > 0, `shots ${r.shots()}, ammo ${r.ammo()}`);
  r.pull(RIFLE.cooldown);
  check('no shot while reloading', r.shots() === RIFLE.mag, `shots ${r.shots()}`);
  r.run(RIFLE.reload!);
  check('full magazine after the reload time', r.ammo() === RIFLE.mag && r.me.reloadUntil === 0, `ammo ${r.ammo()}`);
}
{
  const r = range();
  r.pull(RIFLE.cooldown);
  r.run(TICK_DT, BTN_RELOAD);
  check('reload button starts a reload', r.me.reloadUntil > 0 && r.ammo() === RIFLE.mag! - 1);
  r.run(RIFLE.reload! - GUN.reloadSlack / 2);
  r.pull(0);
  check('shot just before the end is accepted', r.shots() === 2 && r.ammo() === RIFLE.mag! - 1, `shots ${r.shots()}, ammo ${r.ammo()}`);
  r.run(0.5);
  r.run(TICK_DT, BTN_RELOAD);
  r.guns.message(r.ctx, 0, { w: W_SHOTGUN });
  check('switching weapons cancels the reload', r.me.reloadUntil === 0 && r.guns.ammoOf(r.me, W_RIFLE) === RIFLE.mag! - 1 && r.ammo() === SHOTGUN.mag);
}
{
  const r = range();
  r.run(TICK_DT, BTN_RELOAD);
  check('full magazine: reload does nothing', r.me.reloadUntil === 0);
  r.guns.message(r.ctx, 0, { w: W_MG });
  r.run(0.4);
  r.run(MG.mag! * MG.cooldown + 0.5, BTN_HOLD);
  check('held MG stops at an empty magazine', r.shots() === MG.mag && r.me.reloadUntil > 0, `shots ${r.shots()}`);
  r.run(MG.reload!, BTN_HOLD);
  check('held MG fires again after reloading', r.shots() > MG.mag!, `shots ${r.shots()}`);
  r.guns.kill(r.ctx, 0, 1, false, W_RIFLE);
  r.run(2.1);
  check('respawn refills every magazine', r.guns.ammoOf(r.me, W_MG) === MG.mag && r.me.reloadUntil === 0);
}
for (const secret of [false, true]) {
  const r = range(secret);
  r.pull(RIFLE.cooldown);
  const dmg = r.events.filter((e) => e.k === 'dmg');
  const leaks = r.events.some((e) => e.k === 'h' && e.to === undefined && e.by !== undefined);
  check(`hit direction goes to the victim only${secret ? ' (ttt)' : ''}`,
    dmg.length === 1 && dmg[0].to === 1 && dmg[0].x === 0 && dmg[0].by === undefined && leaks === !secret, `events ${dmg.length}, to ${dmg[0]?.to}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall gun checks passed');
process.exit(failures ? 1 : 0);
