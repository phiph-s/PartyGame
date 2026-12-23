// Direct hitscan checks: current positions vs. bounded lag compensation and viewTick wire encoding.
import { Guns } from '../packages/server/src/minigames/guns.ts';
import { RIFLE, W_RIFLE } from '@party/shared/minigames/guns.ts';
import { BTN_FIRE, quantizeInput, type InputFrame } from '@party/shared/input.ts';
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

console.log(failures ? `\n${failures} FAILED` : '\nall gun checks passed');
process.exit(failures ? 1 : 0);
