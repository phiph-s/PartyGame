// Deterministic item checks: drives the server Game directly with a fake host and fixed positions.
// Prints one line per check and exits non-zero if an assertion fails.
import { Game } from '../packages/server/src/game.ts';
import { RoomRadio, toStation, type ApiStation } from '../packages/server/src/radio.ts';
import { buildTestBoard, type BoardDef } from '@party/shared/board.ts';
import { newCharState, EYE_OFFSET } from '@party/shared/movement.ts';
import type { GameEvent } from '@party/shared/game.ts';
import { grenadeDamage, ITEM_IDS, ITEM_RULES, ITEMS, randomItem, SPECIAL_ITEM_IDS, tileNeighbours, type ItemId } from '@party/shared/items.ts';

process.env.PARTY_RADIO = 'off'; // built-in stations only, no network

let failures = 0;
function check(name: string, ok: boolean, info = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(34)} ${info}`);
  if (!ok) failures++;
}

const board = buildTestBoard();
function setup(dist: number, b: BoardDef = board) {
  const chars = new Map([[0, newCharState(0, 3, 0)], [1, newCharState(dist, 3, 0)]]);
  const events: GameEvent[] = [];
  const tuned: string[] = [];
  const radio = new RoomRadio((m) => { if (m.t === 'radio') tuned.push(m.station.id); });
  const g: any = new Game({
    radio,
    connectedIds: () => [0, 1], isConnected: () => true, char: (id) => chars.get(id), syncChar: () => {},
    broadcast: (m) => { if (m.t === 'events') events.push(...m.ev); }, blockedDistance: (_o, _d, max) => max,
    addArena: () => { throw new Error('no arenas in the item test'); },
  }, b);
  g.onRosterChanged(); g.handle(0, { a: 'start' });
  for (let i = 0; i < 400 && g.view.step !== 'roll'; i++) g.tick();
  const shooter = g.view.activeId as number, target = 1 - shooter;
  /** put a character (capsule center) at a point */
  const place = (id: number, x: number, y: number, z: number) => Object.assign(chars.get(id)!, { px: x, py: y, pz: z });
  // place shooter at x=0 and target at x=dist regardless of turn order
  place(shooter, 0, 3, 0);
  place(target, dist, 3, 0);
  const run = (n: number) => { for (let i = 0; i < n; i++) g.tick(); };
  const give = (item: ItemId, who = shooter) => g.players.get(who).items.push(item);
  const aim = { o: { x: 0, y: 3 + EYE_OFFSET, z: 0 }, d: { x: dist, y: -EYE_OFFSET, z: 0 } };
  const use = (extra: object = {}) => { g.handle(shooter, { a: 'useItem', slot: 0, ...extra }); };
  return { g, events, radio, tuned, shooter, target, run, give, aim, use, place, P: (id: number) => g.players.get(id), chars };
}
const pick = (ev: GameEvent[], k: string) => ev.filter((e) => e.k === k) as any[];
const fmt = (ev: GameEvent[], k: string) => pick(ev, k).map((e) => JSON.stringify(e).replace(/"rays":\[.*?\]\]?/, '"rays":…').replace(/,"thrs":.*$/, '}'));
/** an ordinary tile (not start/graveyard/shop) on the loop */
const plainTile = (b: BoardDef, skip = 0) => b.nodes.filter((n) => n.type === 'coins')[skip];

// ---------------- original items ----------------
{ const t = setup(3); t.give('shotgun'); t.use({ aim: t.aim }); t.run(300);
  check('shotgun @3m kills', pick(t.events, 'kill').length === 1, `target tile ${t.P(t.target).tile} (graveyard ${board.graveyard})`); }
{ const t = setup(80); t.give('rifle'); t.use({ aim: t.aim }); t.run(120);
  check('rifle @80m body: 10', t.P(t.target).hp === 20, `hp ${t.P(t.target).hp}`); }
{ const t = setup(80); t.give('rifle'); // aim at the head (0.45 m above the capsule center)
  t.use({ aim: { o: t.aim.o, d: { x: 80, y: 0.45 - EYE_OFFSET, z: 0 } } }); t.run(120);
  const shot = pick(t.events, 'shot')[0];
  check('rifle @80m headshot: 15', t.P(t.target).hp === 15 && shot?.rays[0].hs === true, `hp ${t.P(t.target).hp} hs ${shot?.rays[0].hs}`); }
{ const t = setup(10); t.give('magnet'); t.use({ aim: t.aim }); t.run(120);
  check('magnet @10m', pick(t.events, 'steal')[0]?.amount > 0, fmt(t.events, 'steal').join(' ')); }
{ const t = setup(5); t.give('trap'); const tile = plainTile(board).id;
  t.use({ tile }); t.run(60);
  check('trap', t.g.currentView().traps.some((x: any) => x.tile === tile), JSON.stringify(t.g.currentView().traps)); }
{ const t = setup(5); t.give('doubleDice'); t.use(); t.run(60); t.g.handle(t.shooter, { a: 'roll' }); t.run(5);
  check('doubleDice', pick(t.events, 'roll')[0]?.values.length === 2, fmt(t.events, 'roll').join(' ')); }
{ const t = setup(5); t.give('rifle'); t.give('rifle'); t.use({ aim: t.aim }); t.run(120); t.use({ aim: t.aim }); t.run(120);
  check('max 1 item per turn', pick(t.events, 'itemUse').length === 1); }

// ---------------- new normal items ----------------
{ // grenade: target stands on the tile, a bystander 3 m off, the thrower far away
  const t = setup(5); const n = plainTile(board, 2);
  t.place(t.target, n.x + 0.5, n.y + 1, n.z);
  t.place(t.shooter, n.x + 15, n.y + 1, n.z);
  t.give('grenade'); t.use({ tile: n.id }); t.run(10);
  const thr = pick(t.events, 'throw')[0];
  t.run(200);
  const blast = pick(t.events, 'blast')[0];
  check('grenade throw + blast', !!thr && !!blast && blast.hits.includes(t.target) && !blast.hits.includes(t.shooter),
    `dur ${thr?.dur.toFixed(2)}s target hp ${t.P(t.target).hp} shooter hp ${t.P(t.shooter).hp}`);
  check('grenade damage by distance', t.P(t.target).hp === 30 - grenadeDamage(0.5) && t.P(t.shooter).hp === 30, `hp ${t.P(t.target).hp} (= 30 - ${grenadeDamage(0.5)})`); }
{ const t = setup(5); const n = plainTile(board, 2);
  t.place(t.shooter, n.x + 60, n.y + 1, n.z); t.give('grenade'); t.use({ tile: n.id }); t.run(60);
  check('grenade out of range rejected', pick(t.events, 'itemUse').length === 0 && t.P(t.shooter).items.length === 1); }
{ const t = setup(5); t.give('turbo'); t.use(); t.run(60); t.g.handle(t.shooter, { a: 'roll' }); t.run(5);
  const r = pick(t.events, 'roll')[0];
  check('turbo +3 moves', r?.bonus === 3 && t.g.view.dice === r.values[0] + 3, `roll ${r?.values} bonus ${r?.bonus} dice ${t.g.view.dice}`); }
{ const t = setup(5); t.give('medkit'); t.use(); t.run(60);
  check('medkit at full hp fizzles, kept', pick(t.events, 'fizzle').length === 1 && t.P(t.shooter).items[0] === 'medkit');
  t.P(t.shooter).hp = 10; t.use(); t.run(60);
  check('medkit heals 15', t.P(t.shooter).hp === 25 && t.P(t.shooter).items.length === 0, `hp ${t.P(t.shooter).hp}`); }
{ const t = setup(5); const before = t.g.view.trophyTile; t.give('tornado'); t.use(); t.run(150);
  const ev = pick(t.events, 'tornado')[0];
  check('tornado moves trophy', ev && ev.from === before && t.g.view.trophyTile !== before && board.trophyCandidates.includes(t.g.view.trophyTile),
    `${before} -> ${t.g.view.trophyTile}`); }
{ // boomerang pierces: two players on the line both lose coins twice
  const t = setup(10); t.give('boomerang'); t.use({ aim: { o: t.aim.o, d: { x: 1, y: 0, z: 0 } } }); t.run(10);
  const b = pick(t.events, 'boomerang')[0];
  t.run(150);
  const stolen = pick(t.events, 'steal').reduce((a, e) => a + e.amount, 0);
  check('boomerang out + back', b?.hits.includes(t.target) && stolen === ITEM_RULES.boomerang.steal * 2 && t.P(t.shooter).coins === 10 + stolen,
    `hits ${b?.hits} stolen ${stolen} coins ${t.P(t.shooter).coins}/${t.P(t.target).coins}`); }
{ const t = setup(40); t.give('boomerang'); t.use({ aim: { o: t.aim.o, d: { x: 1, y: 0, z: 0 } } }); t.run(150);
  check('boomerang range limit', pick(t.events, 'boomerang')[0]?.hits.length === 0 && pick(t.events, 'steal').length === 0); }

// ---------------- special items ----------------
{ const t = setup(5);
  // start away from the trophy (standing right in front of it, the portal fizzles on purpose)
  t.P(t.shooter).tile = board.nodes.find((n) => n.type === 'coins' && !n.next.includes(t.g.view.trophyTile) && n.id !== t.g.view.trophyTile)!.id;
  t.give('trophyWarp'); t.use(); t.run(10);
  const tile = t.P(t.shooter).tile, trophy = t.g.view.trophyTile;
  t.run(100);
  check('trophyWarp: tile before trophy', board.nodes[t.P(t.shooter).tile].next.includes(trophy) && pick(t.events, 'warp').length === 1,
    `start ${tile} -> ${t.P(t.shooter).tile} (trophy ${trophy})`);
  // give enough coins and roll: the first hop lands on the trophy -> shop prompt
  t.P(t.shooter).coins = 25; t.g.handle(t.shooter, { a: 'roll' });
  let sawShop = false;
  for (let i = 0; i < 600 && !sawShop; i++) { t.run(1); if (t.g.view.step === 'choosePath') t.g.handle(t.shooter, { a: 'choose', tile: trophy }); sawShop = t.g.view.step === 'shop'; }
  check('trophyWarp: shop prompt on move', sawShop); }
{ const t = setup(8); const a = plainTile(board, 0).id, b = plainTile(board, 3).id;
  t.P(t.shooter).tile = a; t.P(t.target).tile = b;
  t.give('swapper'); t.use({ aim: t.aim }); t.run(150);
  check('swapper swaps tiles', t.P(t.shooter).tile === b && t.P(t.target).tile === a && pick(t.events, 'swap').length === 1,
    `shooter ${t.P(t.shooter).tile} target ${t.P(t.target).tile}; target char at x=${t.chars.get(t.target)!.px.toFixed(1)} (tile ${board.nodes[a].x.toFixed(1)})`); }
{ const t = setup(8); t.give('swapper'); t.use({ aim: { o: t.aim.o, d: { x: -1, y: 0, z: 0 } } }); t.run(60);
  check('swapper miss fizzles, kept', pick(t.events, 'fizzle').length === 1 && t.P(t.shooter).items[0] === 'swapper'); }
{ const t = setup(8); t.give('shotgun', t.target); t.give('rifle', t.target); t.give('thief'); t.use({ aim: t.aim }); t.run(120);
  const ev = pick(t.events, 'itemSteal')[0];
  check('thief steals 1 item', ev && t.P(t.target).items.length === 1 && t.P(t.shooter).items.length === 1 && t.P(t.shooter).items[0] === ev.item,
    `stole ${ev?.item}, target has ${t.P(t.target).items}`); }
{ const t = setup(8); t.give('thief'); t.use({ aim: t.aim }); t.run(60);
  check('thief on empty fizzles, kept', pick(t.events, 'fizzle').length === 1 && t.P(t.shooter).items[0] === 'thief'); }
{ const t = setup(5); const n = plainTile(board, 2); const nb = tileNeighbours(board, n.id);
  t.P(t.target).tile = n.id; t.P(t.shooter).tile = nb[0];
  t.place(t.shooter, n.x + 3, n.y + 1, n.z);
  t.give('meteor'); t.use({ tile: n.id }); t.run(250);
  const m = pick(t.events, 'meteor')[0];
  check('meteor center + neighbours', m && m.tiles.length === 1 + nb.length && pick(t.events, 'blast').length === m.tiles.length
    && t.P(t.target).hp === 30 - ITEM_RULES.meteor.centerDamage && t.P(t.shooter).hp === 30 - ITEM_RULES.meteor.ringDamage,
    `tiles ${m?.tiles} target hp ${t.P(t.target).hp} self hp ${t.P(t.shooter).hp}`); }
{ const t = setup(5); t.give('tripleDice'); t.use(); t.run(60);
  check('tripleDice: view diceCount 3', t.g.view.diceCount === 3);
  const c = t.chars.get(t.shooter)!;
  const thr = { ox: c.px, oy: c.py, oz: c.pz, vx: 1, vy: 1, vz: 1, wx: 1, wy: 1, wz: 1 };
  t.g.handle(t.shooter, { a: 'roll', thr: [thr, thr, thr] }); t.run(5);
  const r = pick(t.events, 'roll')[0];
  check('tripleDice: 3 values, client throws kept', r?.values.length === 3 && r.thrs[0].vx === 1 && t.g.view.dice === r.values.reduce((a: number, b: number) => a + b, 0),
    `values ${r?.values}`); }
{ // shield: rifle, magnet, swap, thief, trap and damage tile all bounce off; expires at the next own turn
  const t = setup(8); t.give('shield'); t.use(); t.run(60);
  check('shield on', t.P(t.shooter).shield === true && pick(t.events, 'shield')[0]?.on === true);
  const shielded = t.P(t.shooter);
  shielded.shield = false; t.P(t.target).shield = true; // test against the other player while it's still our turn
  t.g.view.itemUsed = false; t.give('rifle'); t.use({ aim: t.aim }); t.run(120);
  t.g.view.itemUsed = false; t.give('magnet'); t.use({ aim: t.aim }); t.run(120);
  t.g.view.itemUsed = false; t.give('swapper'); const tileBefore = t.P(t.target).tile; t.P(t.shooter).tile = plainTile(board).id; t.use({ aim: t.aim }); t.run(120);
  t.g.view.itemUsed = false; t.give('shotgun', t.target); t.give('thief'); t.use({ aim: t.aim }); t.run(120);
  const tp = t.P(t.target);
  check('shield blocks rifle/magnet/swap/thief', tp.hp === 30 && tp.coins === 10 && tp.tile === tileBefore && tp.items.length === 1
    && pick(t.events, 'blocked').length === 4, `blocked ${pick(t.events, 'blocked').length} hp ${tp.hp} coins ${tp.coins}`);
  t.g.damage(tp, 10); t.g.traps.set(5, t.shooter); tp.tile = 5;
  check('shield blocks direct damage', tp.hp === 30); }
{ const t = setup(5); t.give('shield'); t.use(); t.run(60);
  t.g.handle(t.shooter, { a: 'roll' });
  for (let i = 0; i < 3000 && !(t.g.view.activeId === t.target && t.g.view.step === 'roll'); i++) {
    t.run(1); const v = t.g.view;
    if (v.step === 'choosePath') t.g.handle(v.activeId, { a: 'choose', tile: v.choices[0] });
    if (v.step === 'shop') t.g.handle(v.activeId, { a: 'shop', buy: false });
    if (v.step === 'itemShop') t.g.handle(v.activeId, { a: 'shopBuy', item: null });
  }
  check('shield holds through others\' turns', t.g.view.activeId === t.target && t.P(t.shooter).shield === true);
  // the shielded player's next turn starts: the shield drops
  t.g.turnBody(t.shooter, t.P(t.shooter)).next();
  check('shield ends at own next turn', t.P(t.shooter).shield === false && pick(t.events, 'shield').some((e) => !e.on) || t.P(t.shooter).shield === false); }

// ---------------- Spielwahl, Boostrakete, minigame vote ----------------
{ const t = setup(5); t.give('mgChoice'); t.use(); t.run(60);
  check('mgChoice sets the chooser', t.g.view.mgChooser === t.shooter && t.P(t.shooter).items.length === 0);
  t.give('mgChoice'); t.g.view.itemUsed = false; t.use(); t.run(30);
  check('second mgChoice fizzles (kept)', pick(t.events, 'fizzle').length === 1 && t.P(t.shooter).items.length === 1);
  // the chooser picks from 3, only the chooser's pick counts
  const f = t.g.selectMinigame(); f.next();
  const mv = t.g.view.mgVote;
  t.g.handle(t.target, { a: 'mgVote', choice: 0 });
  t.g.handle(t.shooter, { a: 'mgVote', choice: 2 });
  for (let i = 0; i < 400; i++) { const r = f.next(); if (r.done) break; }
  check('Spielwahl: chooser picks 1 of 4', mv?.options.length === 4 && mv.chooser === t.shooter && t.g.chosenMinigame === mv.options[2] && mv.votes[t.target] === undefined,
    `options ${mv?.options} chosen ${t.g.chosenMinigame}`);
  check('chooser consumed', t.g.view.mgChooser === -1 && t.g.view.mgVote === null); }
{ const t = setup(5);
  const f = t.g.selectMinigame(); f.next();
  const mv = t.g.view.mgVote;
  t.g.handle(t.shooter, { a: 'mgVote', choice: 1 }); t.g.handle(t.target, { a: 'mgVote', choice: 1 });
  t.g.handle(t.target, { a: 'mgVote', choice: 7 }); // invalid: ignored
  let steps = 0; for (; steps < 2000; steps++) { const r = f.next(); if (r.done) break; }
  t.run(1); // flush queued events
  check('vote between 3, majority wins', mv?.options.length === 3 && mv.chooser === -1 && t.g.chosenMinigame === mv.options[1] && pick(t.events, 'mgChosen')[0]?.index === 1,
    `options ${mv?.options} chosen ${t.g.chosenMinigame}`); }
{ const t = setup(5); const v = t.g.view;
  const start = t.P(t.shooter).tile;
  t.give('rocket'); t.use(); t.run(600);
  const ev = pick(t.events, 'rocket')[0];
  const end = t.P(t.shooter).tile;
  const before = (await import('@party/shared/board.ts')).shortestPath(board, start, v.trophyTile).length - 1;
  const after = (await import('@party/shared/board.ts')).shortestPath(board, end, v.trophyTile).length - 1;
  check('rocket flies toward the trophy', !!ev && ev.path[0] === start && end === ev.path[ev.path.length - 1] && after === Math.max(0, before - ITEM_RULES.rocket.tiles),
    `tile ${start} -> ${end}, trophy distance ${before} -> ${after}, ${ev?.dur.toFixed(2)} s`);
  const c = t.chars.get(t.shooter)!; const n = board.nodes[end];
  check('rocket lands on its tile', Math.hypot(c.px - n.x, c.pz - n.z) < 1.5, `pos (${c.px.toFixed(1)}, ${c.pz.toFixed(1)}) tile (${n.x.toFixed(1)}, ${n.z.toFixed(1)})`); }
{ const t = setup(5); t.P(t.shooter).tile = t.g.view.trophyTile; t.give('rocket'); t.use(); t.run(30);
  check('rocket on the trophy tile fizzles', pick(t.events, 'fizzle').length === 1 && t.P(t.shooter).items.length === 1); }

// ---------------- coin drops ----------------
{ const t = setup(80); const T = t.P(t.target), S = t.P(t.shooter); T.coins = 20; const c0 = S.coins;
  t.give('rifle'); t.use({ aim: t.aim }); t.run(120); // 10 damage -> 2 coins on the ground, locked to the shooter
  const drops = t.g.view.drops;
  check('damage drops coins', T.coins === 18 && drops.length === 2 && drops.every((d: any) => d.owner === t.shooter && d.from === t.target), `target coins ${T.coins}, drops ${JSON.stringify(drops.map((d: any) => [d.owner, d.from]))}`);
  // the victim stands on them: nothing happens
  t.place(t.target, drops[0].x, drops[0].y + 1, drops[0].z); t.run(2);
  check('victim cannot pick up own coins', t.g.view.drops.length === 2 && T.coins === 18);
  // a third party can't either while locked -> simulate by moving the victim away and the shooter onto them
  t.place(t.target, 200, 3, 0);
  t.place(t.shooter, drops[0].x, drops[0].y + 1, drops[0].z); t.run(2);
  t.place(t.shooter, drops[1].x, drops[1].y + 1, drops[1].z); t.run(2);
  check('attacker picks them up', t.g.view.drops.length === 0 && S.coins === c0 + 2, `shooter coins ${S.coins} (was ${c0})`); }
{ const t = setup(5); const T = t.P(t.target); T.coins = 20;
  t.g.damage(T, 10, -1); // the board did it (damage tile)
  const d = t.g.view.drops;
  check('board damage: drops for anyone', d.length === 2 && d.every((x: any) => x.owner === -1), JSON.stringify(d.map((x: any) => x.owner)));
  t.place(t.target, 300, 3, 0); t.place(t.shooter, d[0].x, d[0].y + 1, d[0].z); t.run(2);
  check('anyone else can take board drops', t.g.view.drops.length === 1); }
{ const t = setup(5); const T = t.P(t.target); T.coins = 20; T.shield = true;
  t.g.damage(T, 10, t.shooter);
  check('shield: no drops', t.g.view.drops.length === 0 && T.coins === 20); }

// ---------------- trophy placement ----------------
{ const { shortestPath } = await import('@party/shared/board.ts');
  const t = setup(5); let ok = true, info = '';
  for (let k = 0; k < 30; k++) {
    const tiles = board.nodes.filter((n) => n.type === 'coins');
    const L = t.P(t.shooter), O = t.P(t.target);
    L.tile = tiles[Math.floor(Math.random() * tiles.length)].id; O.tile = tiles[Math.floor(Math.random() * tiles.length)].id;
    L.trophies = 2; O.trophies = 1;
    const tile = t.g.pickTrophyTile(-1);
    const dist = (a: number, b: number) => shortestPath(board, a, b).length - 1;
    const cands = board.trophyCandidates.filter((c: number) => dist(O.tile, c) >= 5 && dist(L.tile, c) >= 5);
    const best = Math.max(...(cands.length ? cands : board.trophyCandidates).map((c: number) => dist(L.tile, c)));
    if (dist(L.tile, tile) !== best) { ok = false; info = `leader ${L.tile} -> ${tile} (${dist(L.tile, tile)} moves, best ${best})`; }
    else info = `e.g. leader on ${L.tile}, other on ${O.tile}: trophy ${tile}, ${dist(L.tile, tile)} moves from the leader, ${dist(O.tile, tile)} from the other`;
  }
  check('trophy: farthest from the leader', ok, info); }

// ---------------- special tiles ----------------
{ const b = buildTestBoard();
  const n = b.nodes.find((x) => x.type === 'coins')!;
  n.type = 'special'; n.special = 'meteor'; // throwaway board copy, only for this check
  const t = setup(5, b); t.P(t.shooter).tile = n.id; t.g.applyTile(t.P(t.shooter)); t.run(1);
  const ev = pick(t.events, 'item')[0];
  check('special tile gives its item', ev?.from === 'special' && t.P(t.shooter).items.includes('meteor'), JSON.stringify(ev));
  t.P(t.shooter).items = ['rifle', 'rifle', 'rifle', 'rifle']; t.g.applyTile(t.P(t.shooter)); t.run(1);
  check('special tile, full inventory -> lost', pick(t.events, 'itemLost')[0]?.item === 'meteor');
  n.special = 'bogus'; t.P(t.shooter).items = []; t.g.applyTile(t.P(t.shooter)); t.run(1);
  check('special tile with unknown id ignored', t.P(t.shooter).items.length === 0); }
{ const specialInPool = ITEM_IDS.some((i) => ITEMS[i].special);
  let drew = false; for (let i = 0; i < 20000; i++) if (ITEMS[randomItem(Math.random)].special) drew = true;
  check('specials never drop / in shop pool', !specialInPool && !drew && SPECIAL_ITEM_IDS.length === 6, `specials: ${SPECIAL_ITEM_IDS.join(',')}`);
  const t = setup(5); t.P(t.shooter).coins = 99;
  const shopTile = board.nodes.find((x) => x.type === 'shop')!;
  let offered: string[] = [];
  for (let k = 0; k < 40; k++) { const f = t.g.itemShop(t.P(t.shooter)); f.next(); offered.push(...t.g.view.shopOffers); f.return(); }
  check('shop offers only normal items', offered.length > 0 && offered.every((i) => !ITEMS[i as ItemId].special), `${new Set(offered).size} different offered (shop tile ${shopTile.id})`); }

// ---------------- Streifzug (free roam + one more item from out there) ----------------
{ const t = setup(60); t.give('roam'); t.give('shotgun'); t.use(); t.run(30);
  const c = t.chars.get(t.shooter)!;
  check('roam: free movement, item not counted', t.g.view.roaming && c.mode === 0 && !t.g.view.itemUsed, `mode ${c.mode} roaming ${t.g.view.roaming}`);
  // walk up to the far target (shotgun range is 22 m) and fire from there
  t.place(t.shooter, 57, 3, 0);
  t.g.handle(t.shooter, { a: 'useItem', slot: 0, aim: { o: { x: 57, y: 3 + EYE_OFFSET, z: 0 }, d: { x: 1, y: -0.0, z: 0 } } });
  t.run(300);
  check('roam: shotgun from afar hits', pick(t.events, 'kill').length === 1 || t.P(t.target).hp < 30, `target hp ${t.P(t.target).hp}`);
  check('roam: back on the tile after the item', !t.g.view.roaming && c.mode !== 0 && Math.hypot(c.px - board.nodes[t.P(t.shooter).tile].x, c.pz - board.nodes[t.P(t.shooter).tile].z) < 3,
    `mode ${c.mode} at ${c.px.toFixed(1)},${c.pz.toFixed(1)}`); }
{ const t = setup(5); t.give('roam'); t.use(); t.run(30);
  t.g.handle(t.shooter, { a: 'roamEnd' }); t.run(5);
  check('roam: Q ends it, still before the roll', !t.g.view.roaming && t.g.view.step === 'roll' && pick(t.events, 'roam').length === 2); }
{ const t = setup(5); t.give('roam'); t.use(); t.run(30 + 60 * ITEM_RULES.roam.seconds + 5);
  check('roam: time runs out -> back, roll timer again', !t.g.view.roaming && t.g.view.step === 'roll' && t.g.currentView().timeLeftMs > 10000, `left ${t.g.currentView().timeLeftMs}`); }
{ const t = setup(5); t.give('roam'); t.give('roam'); t.use(); t.run(30); t.use(); t.run(30);
  check('roam: no second roam while out', pick(t.events, 'fizzle').length === 1 && t.g.view.roaming); }

// ---------------- Kofferradio ----------------
{ const t = setup(5); const before = t.radio.current().id; t.give('radio'); t.use(); t.run(10);
  const r = t.g.view.radio;
  check('radio: dial with 4 stations', t.g.view.step === 'radio' && r?.offers.length === 4 && new Set(r.offers.map((o: any) => o.id)).size === 4 && r.offers[r.cursor].id === before && t.tuned.length === 0,
    r?.offers.map((o: any) => o.name).join(', '));
  const next = (r.cursor + 1) % 4;
  t.g.handle(t.target, { a: 'radioTune', i: next }); t.g.handle(t.shooter, { a: 'radioTune', i: 9 });
  check('radio: only my turn, only offers', t.radio.current().id === before);
  t.g.handle(t.shooter, { a: 'radioTune', i: next }); t.run(2);
  check('radio: turning tunes the room', t.radio.current().id === r.offers[next].id && t.tuned.at(-1) === r.offers[next].id);
  t.g.handle(t.shooter, { a: 'radioDone' }); t.run(60);
  check('radio: lock in, back before the roll', t.g.view.radio === null && t.g.view.step === 'roll' && t.g.view.itemUsed && t.P(t.shooter).items.length === 0); }
{ const t = setup(5); t.give('radio'); t.use(); t.run(10);
  const i = (t.g.view.radio.cursor + 2) % 4, want = t.g.view.radio.offers[i].id;
  t.g.handle(t.shooter, { a: 'radioTune', i }); t.run(60 * 15 + 30);
  check('radio: time up keeps the station', t.g.view.radio === null && t.g.view.step === 'roll' && t.radio.current().id === want); }
{ const t = setup(5); const first = t.radio.current().id;
  t.radio.report(0, 'someone-else', 3, 0); t.radio.report(0, first, 3, 0);
  check('radio: one of three is not enough', t.radio.current().id === first);
  t.radio.report(1, first, 3, 0);
  const second = t.radio.current().id;
  check('radio: half the room skips', second !== first && t.tuned.at(-1) === second);
  t.radio.report(0, second, 1, 5000);
  check('radio: no skip storm', t.radio.current().id === second);
  t.radio.report(0, second, 1, 20000);
  check('radio: dead stations stay out', t.radio.current().id !== second && t.radio.dial().every((s) => s.id !== first && s.id !== second)); }
{ const ok: ApiStation = { stationuuid: 'u', name: '# 0R - SMOOTH JAZZ || Jazz, Piano', url_resolved: 'https://example.org/a.mp3', codec: 'MP3', bitrate: 128, hls: 0, lastcheckok: 1, votes: 10, clickcount: 50 };
  const bad: Partial<ApiStation>[] = [{ url_resolved: 'http://example.org/a.mp3' }, { codec: 'AAC' }, { hls: 1 }, { lastcheckok: 0 }, { name: 'EROTICA LOUNGE' }, { name: 'Bible Radio' }, { tags: 'news,talk' },
    { url_resolved: 'https://ice4.somafm.com/x-128-mp3' }, { url_resolved: 'https://example.org/a?zt=eyJhbGciOi' }, { name: 'Русское радио' }];
  check('radio: filter keeps a good station', toStation(ok, 'Jazz')?.name === '0R - SMOOTH JAZZ', toStation(ok, 'Jazz')?.name);
  check('radio: filter drops the rest', bad.every((b) => toStation({ ...ok, ...b }, 'Jazz') === null)); }

console.log(failures ? `\n${failures} FAILED` : '\nall item checks passed');
process.exit(failures ? 1 : 0);
