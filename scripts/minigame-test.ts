// Bots play minigames against the running server: node scripts/minigame-test.ts <minigameId> [bots=3] [abort]
// Bots send real 60 Hz inputs (random walking, jumping, clicking), so falls/eliminations happen for real.
import WebSocket from 'ws';
import { encodeInput, type ServerMsg } from '@party/shared/protocol.ts';
import { BTN_FIRE, BTN_JUMP, quantizeInput } from '@party/shared/input.ts';
import type { GameView } from '@party/shared/game.ts';

const [id = 'crumble', nBots = '3', mode = ''] = process.argv.slice(2);
const port = process.env.PARTY_SERVER_PORT ?? '3001';
const ROOM = 'mgt-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const stages: string[] = [];
let customStates = 0, customEvents = 0, aborted = false;
let last: GameView | null = null;

const result = await new Promise<string>((resolve) => {
  const timer = setTimeout(() => resolve('TIMEOUT'), 420_000);
  for (let b = 0; b < Number(nBots); b++) {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    let me = -1, seq = 0, yaw = Math.random() * 6.28, voted = false;
    const send = (m: object) => ws.send(JSON.stringify(m));
    ws.on('open', () => send({ t: 'hello', name: 'Bot' + b, room: ROOM }));
    const iv = setInterval(() => {
      if (me < 0 || ws.readyState !== ws.OPEN) return;
      if (Math.random() < 0.02) yaw += (Math.random() - 0.5) * 2;
      const f = quantizeInput({ seq: ++seq, buttons: (Math.random() < 0.05 ? BTN_JUMP : 0) | (Math.random() < 0.05 ? BTN_FIRE : 0), moveX: 0, moveY: Math.random() < 0.85 ? 1 : 0, yaw, pitch: 0.1 });
      ws.send(encodeInput(f));
    }, 1000 / 60);
    ws.on('message', (data, bin) => {
      if (bin) return;
      const m = JSON.parse(data.toString()) as ServerMsg;
      if (m.t === 'welcome') me = m.id;
      if (m.t === 'mg' && b === 0) customStates++;
      if (m.t === 'mgEv' && b === 0) customEvents += m.e.length;
      if (m.t === 'events' && m.ev.some((e) => e.k === 'aborted')) aborted = true;
      if (m.t !== 'game') return;
      const g = m.g;
      last = g;
      if (g.phase === 'lobby' && g.hostId === me) {
        if (g.mgPick !== id) send({ t: 'game', act: { a: 'mgPick', id } });
        else if (!g.mgOnly) send({ t: 'game', act: { a: 'mgOnly', on: true } });
        else if (g.rounds !== 3) send({ t: 'game', act: { a: 'rounds', rounds: 3 } });
        else setTimeout(() => send({ t: 'game', act: { a: 'start' } }), 400);
      }
      const key = g.mg ? `${g.mg.stage}` : g.phase;
      if (b === 0 && stages[stages.length - 1] !== key) {
        stages.push(key);
        if (g.mg?.stage === 'results') console.log('  ranking', JSON.stringify(g.mg.ranking), 'scores', JSON.stringify(g.mg.scores), 'out', JSON.stringify(g.mg.out), 'status', JSON.stringify(g.mg.status));
      }
      if (mode === 'abort' && g.mg?.stage === 'play' && !voted) { voted = true; setTimeout(() => send({ t: 'game', act: { a: 'vote' } }), 2000 + b * 300); }
      if (mode === 'abort' && aborted && g.phase === 'board' && !g.mg) { clearTimeout(timer); clearInterval(iv); resolve('ABORTED OK'); }
      if (g.phase === 'end') { clearTimeout(timer); clearInterval(iv); resolve('END'); }
    });
  }
});
console.log(result, '| stages:', stages.join(' > '), `| custom states ${customStates}, events ${customEvents}`);
if (last) console.log('final coins', JSON.stringify((last as GameView).players.map((p) => [p.id, p.coins])));
process.exit(0);
