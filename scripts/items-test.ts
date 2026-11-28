// Deterministic item checks: drives the server Game directly with a fake host and fixed positions.
import { Game } from '../packages/server/src/game.ts';
import { buildTestBoard } from '@party/shared/board.ts';
import { newCharState, EYE_OFFSET } from '@party/shared/movement.ts';
import type { GameEvent } from '@party/shared/game.ts';
import type { ItemId } from '@party/shared/items.ts';

const board = buildTestBoard();
function setup(dist: number) {
  const chars = new Map([[0, newCharState(0, 3, 0)], [1, newCharState(dist, 3, 0)]]);
  const events: GameEvent[] = [];
  const g: any = new Game({
    connectedIds: () => [0, 1], isConnected: () => true, char: (id) => chars.get(id), syncChar: () => {},
    broadcast: (m) => { if (m.t === 'events') events.push(...m.ev); }, blockedDistance: (_o, _d, max) => max,
  }, board);
  g.onRosterChanged(); g.handle(0, { a: 'start' });
  for (let i = 0; i < 400 && g.view.step !== 'roll'; i++) g.tick();
  const shooter = g.view.activeId as number, target = 1 - shooter;
  // place shooter at x=0 and target at x=dist regardless of turn order
  chars.set(shooter, Object.assign(chars.get(shooter)!, { px: 0, py: 3, pz: 0 }));
  chars.set(target, Object.assign(chars.get(target)!, { px: dist, py: 3, pz: 0 }));
  const run = (n: number) => { for (let i = 0; i < n; i++) g.tick(); };
  const give = (item: ItemId) => g.players.get(shooter).items.push(item);
  const aim = { o: { x: 0, y: 3 + EYE_OFFSET, z: 0 }, d: { x: dist, y: -EYE_OFFSET, z: 0 } };
  return { g, events, shooter, target, run, give, aim, P: (id: number) => g.players.get(id) };
}
const pick = (ev: GameEvent[], k: string) => ev.filter((e) => e.k === k).map((e) => JSON.stringify(e).replace(/"rays":\[.*?\]\]?/, '"rays":…'));

{ const t = setup(3); t.give('shotgun'); t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(300);
  console.log('shotgun @3m  -> target hp', t.P(t.target).hp, 'tile', t.P(t.target).tile, '(graveyard', board.graveyard + ')', pick(t.events, 'kill'), 'shooter coins', t.P(t.shooter).coins); }
{ const t = setup(80); t.give('rifle'); t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(120);
  console.log('rifle @80m   -> target hp', t.P(t.target).hp); }
{ const t = setup(10); t.give('magnet'); t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(120);
  console.log('magnet @10m  ->', pick(t.events, 'steal')); }
{ const t = setup(60); t.give('magnet'); t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(120);
  console.log('magnet @60m  ->', pick(t.events, 'steal')); }
{ const t = setup(5); t.give('trap'); const tile = board.nodes.find((n) => n.type === 'coins')!.id;
  t.g.handle(t.shooter, { a: 'useItem', slot: 0, tile }); t.run(60);
  console.log('trap         ->', pick(t.events, 'trapSet'), 'view traps', JSON.stringify(t.g.currentView().traps)); }
{ const t = setup(5); t.give('doubleDice'); t.g.handle(t.shooter, { a: 'useItem', slot: 0 }); t.run(60);
  t.g.handle(t.shooter, { a: 'roll' }); t.run(5);
  console.log('doubleDice   ->', pick(t.events, 'roll').map((s) => s.replace(/,"thrs":.*$/, '}')), 'moves', t.g.view.movesLeft); }
{ const t = setup(5); t.give('rifle'); t.give('rifle'); t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(120);
  t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: t.aim }); t.run(120);
  console.log('2nd item     -> itemUse events', pick(t.events, 'itemUse').length, '(max 1 per turn)'); }
