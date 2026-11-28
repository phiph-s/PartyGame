// Bot test: two websocket clients play a full short match against the running dev server.
import WebSocket from 'ws';
import type { GameView } from '@party/shared/game.ts';
import { decodeSnapshot, type ServerMsg } from '@party/shared/protocol.ts';
import { EYE_OFFSET } from '@party/shared/movement.ts';
import { ITEMS } from '@party/shared/items.ts';

const pos = new Map<number, { x: number; y: number; z: number }>();

const ROOM = 'bots-' + Date.now().toString(36);
const URL = `ws://localhost:${process.env.PARTY_SERVER_PORT || 3001}/ws`;
let host = -1;
const counts: Record<string, number> = {};
const done = new Promise<GameView>((resolve, reject) => {
  setTimeout(() => reject(new Error('timeout')), 600_000);
  for (const name of ['BotA', 'BotB']) {
    const ws = new WebSocket(URL);
    let me = -1;
    let lastStep = '';
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', name, room: ROOM })));
    let usedTurn = -1, turnNo = 0;
    ws.on('message', (data, bin) => {
      if (bin) {
        const b = data as Buffer;
        const snap = decodeSnapshot(new DataView(b.buffer, b.byteOffset, b.byteLength));
        for (const p of snap.players) pos.set(p.id, { x: p.state.px, y: p.state.py, z: p.state.pz });
        return;
      }
      const m = JSON.parse(data.toString()) as ServerMsg;
      const act = (a: object) => ws.send(JSON.stringify({ t: 'game', act: a }));
      if (m.t === 'welcome') me = m.id;
      if (m.t === 'events') for (const e of m.ev) {
        if (e.k === 'turn' && e.id === me) turnNo++;
        counts[e.k] = (counts[e.k] ?? 0) + 1;
        if (name === 'BotA') console.log('  event', JSON.stringify(e));
      }
      if (m.t !== 'game') return;
      const g = m.g;
      host = g.hostId;
      if (g.phase === 'lobby' && me === g.hostId && g.players.length === 0) {
        const want = Number(process.argv[2] ?? 3);
        if (g.rounds !== want) act({ a: 'rounds', rounds: want });
        else setTimeout(() => act({ a: 'start' }), 300);
      }
      const key = `${g.phase}/${g.step}/${g.activeId}`;
      if (key !== lastStep && name === 'BotA') console.log(`[r${g.round}] ${key} order=${g.order.join(",")} dice=${g.dice} moves=${g.movesLeft} trophy@${g.trophyTile} ` + g.players.map(p => `#${p.id}:${p.coins}c/${p.trophies}t/${p.hp}hp@${p.tile}`).join(' '));
      lastStep = key;
      if (g.activeId === me) {
        const mine = g.players.find((p) => p.id === me)!;
        if (g.step === 'roll' && mine.items.length && !g.itemUsed && usedTurn !== turnNo) {
          usedTurn = turnNo;
          const item = mine.items[0];
          const a = pos.get(me)!, other = [...pos.entries()].find(([id]) => id !== me)?.[1];
          if (ITEMS[item].aim === 'ray' && other) {
            const o = { x: a.x, y: a.y + EYE_OFFSET, z: a.z };
            const d = { x: other.x - o.x, y: other.y - o.y, z: other.z - o.z };
            act({ a: 'useItem', slot: 0, aim: { o, d } });
          } else if (ITEMS[item].aim === 'tile') {
            act({ a: 'useItem', slot: 0, tile: (mine.tile + 2) % 26 });
          } else act({ a: 'useItem', slot: 0 });
        } else if (g.step === 'roll' && (g.itemUsed || !mine.items.length || usedTurn === turnNo)) act({ a: 'roll' });
        if (g.step === 'itemShop') act({ a: 'shopBuy', item: g.shopOffers[0] });
        if (g.step === 'choosePath') act({ a: 'choose', tile: process.argv[3] === 'loop' ? g.choices[0] : g.choices[g.choices.length - 1] });
        if (g.step === 'shop') act({ a: 'shop', buy: true });
      }
      if (g.phase === 'end') { resolve(g); setTimeout(() => ws.close(), 100); }
    });
  }
});
const end = await done;
console.log('END ranking', end.ranking, 'players', JSON.stringify(end.players));
console.log('event counts', counts, 'host', host);
process.exit(0);
