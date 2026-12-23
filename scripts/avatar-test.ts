// Character looks: validation of untrusted input and unique colors per room, driven through a real Room.
// Exits non-zero if an assertion fails.
import { AVATAR_COLORS, AVATAR_SLOTS, defaultLook, freeColor, partIds, sanitizeLook } from '@party/shared/avatar.ts';
import { MAX_PLAYERS } from '@party/shared/constants.ts';
import { initPhysics } from '@party/shared/level.ts';
import type { ServerMsg } from '@party/shared/protocol.ts';
import { Room } from '../packages/server/src/room.ts';

let failures = 0;
function check(name: string, ok: boolean, info = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(52)} ${info}`);
  if (!ok) failures++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check('enough colors for a full room', AVATAR_COLORS.length > MAX_PLAYERS, `${AVATAR_COLORS.length}`);
check('colors are distinct', new Set(AVATAR_COLORS.map((c) => c.hex)).size === AVATAR_COLORS.length);
check('every slot has a default and choices', AVATAR_SLOTS.every((s) => partIds(s)[0] === defaultLook()[s] && partIds(s).length > 3));

check('garbage is dropped', [null, 7, 'x', [], {}].every((v) => same(sanitizeLook(v), {})));
check('unknown ids and types are dropped', same(sanitizeLook({ color: 99, hat: 'nuke', top: 5, glasses: '__proto__', face: 'toString', back: {}, extra: 1 }), {}));
check('bad color numbers are dropped', [-1, 1.5, AVATAR_COLORS.length, '2', NaN].every((c) => sanitizeLook({ color: c }).color === undefined));
check('valid fields are kept', same(sanitizeLook({ color: 3, hat: 'crown', top: 'suit' }), { color: 3, top: 'suit', hat: 'crown' }));

check('wanted color if free', freeColor(5, new Set([0, 1]), 0) === 5);
check('taken color keeps the old one', freeColor(1, new Set([1]), 0, 4) === 4);
check('taken color, nothing kept: from the slot on', freeColor(2, new Set([2, 3]), 2) === 4);

await initPhysics();

function fakeSocket() {
  const msgs: ServerMsg[] = [];
  return { msgs, readyState: 1, OPEN: 1, bufferedAmount: 0, send(d: unknown) { if (typeof d === 'string') msgs.push(JSON.parse(d)); }, close() {} } as any;
}
const room = new Room('avatar-test');
const join = (name: string, look?: unknown, token?: string) => { const ws = fakeSocket(); return { ws, ...room.join(ws, name, token, look)! }; };
const roster = () => room.infos();
const unique = () => new Set(roster().map((p) => p.color)).size === roster().length;

const a = join('A');
check('default color follows the slot', a.player.look.color === 0 && a.player.color === AVATAR_COLORS[0].hex);
const b = join('B', { color: 0, hat: 'wizard' });
check('wanted but taken color: next free, parts kept', b.player.look.color === 1 && b.player.look.hat === 'wizard', `color ${b.player.look.color}`);
const c = join('C', { color: 9, top: 'dress', hat: 'bogus' });
check('free color and valid parts are taken over', c.player.look.color === 9 && c.player.color === AVATAR_COLORS[9].hex && c.player.look.top === 'dress' && c.player.look.hat === 'none');

room.setLook(b.player, { color: 9, glasses: 'star' });
check('changing to a taken color keeps the own one', b.player.look.color === 1 && b.player.look.glasses === 'star');
room.setLook(b.player, { color: 6 });
check('changing to a free color', b.player.color === AVATAR_COLORS[6].hex && b.player.look.hat === 'wizard');
const last = a.ws.msgs.filter((m: ServerMsg) => m.t === 'roster').at(-1) as Extract<ServerMsg, { t: 'roster' }>;
check('everyone gets the new look with the roster', same(last.players.find((p) => p.id === b.player.id)?.look, b.player.look) && last.players.find((p) => p.id === b.player.id)?.color === AVATAR_COLORS[6].hex);
room.setLook(b.player, null);
check('an empty change changes nothing', b.player.look.color === 6 && b.player.look.hat === 'wizard');

for (let i = 3; i < MAX_PLAYERS; i++) join(`P${i}`, { color: 0 });
check('full room: all colors unique', roster().length === MAX_PLAYERS && unique(), roster().map((p) => p.look.color).join(','));

room.leave(c.player, c.ws);
const back = join('C', { color: 11, back: 'wings' }, c.player.token);
check('rejoin in the lobby applies the saved look', back.rejoined && back.player.look.color === 11 && back.player.look.back === 'wings' && unique());

room.game.handle(a.player.id, { a: 'start' });
check('match running', room.game.phase !== 'lobby', room.game.phase);
room.setLook(b.player, { color: 10, hat: 'crown' });
check('looks are fixed during a match', b.player.look.color === 6 && b.player.look.hat === 'wizard');
room.leave(back.player, back.ws);
const again = join('C', { color: 10 }, c.player.token);
check('rejoin during a match keeps the look', again.rejoined && again.player.look.color === 11);

process.exit(failures ? 1 : 0);
