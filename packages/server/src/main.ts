import { createServer } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { SERVER_PORT, TICK_DT } from '@party/shared/constants.ts';
import { initPhysics } from '@party/shared/level.ts';
import { decodeInput, MSG_INPUT, type ClientMsg } from '@party/shared/protocol.ts';
import { Room, send, type Player } from './room.ts';
import { directory } from './radio.ts';

await initPhysics();

const rooms = new Map<string, Room>();
function getRoom(name: string): Room {
  let r = rooms.get(name);
  if (!r) { r = new Room(name); rooms.set(name, r); console.log(`[room] created "${name}"`); }
  return r;
}

// Room names are what players see in the lobby browser.
const ROOM_NAME = /^[\p{L}\p{N} _'-]{1,24}$/u;

const http = createServer((req, res) => {
  // lobby browser: list of open rooms (CORS open so a client served elsewhere can ask)
  if (req.url?.startsWith('/api/rooms')) {
    const list = [...rooms.values()].filter((r) => r.connectedCount > 0).map((r) => r.summary())
      .sort((a, b) => Number(a.phase !== 'lobby') - Number(b.phase !== 'lobby') || b.players - a.players);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    res.end(JSON.stringify(list));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('party server ok');
});
const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 4096, perMessageDeflate: false });

wss.on('connection', (ws: WebSocket) => {
  ws.binaryType = 'nodebuffer';
  let room: Room | null = null;
  let player: Player | null = null;
  const helloTimeout = setTimeout(() => { if (!player) ws.close(4001, 'no hello'); }, 5000);

  ws.on('message', (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      if (!room || !player) return;
      const buf = data as Buffer;
      if (buf.length < 1) return;
      const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      if (v.getUint8(0) === MSG_INPUT && buf.length >= 16) room.pushInput(player, decodeInput(v));
      return;
    }
    let msg: ClientMsg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    switch (msg.t) {
      case 'hello': {
        if (player) return;
        const wanted = typeof msg.room === 'string' ? msg.room.trim() : '';
        const roomName = ROOM_NAME.test(wanted) ? wanted : 'main';
        room = getRoom(roomName);
        const res = room.join(ws, msg.name, msg.token, msg.look);
        if (!res) { send(ws, { t: 'kicked', reason: 'room_full' }); ws.close(4002, 'room full'); return; }
        player = res.player;
        clearTimeout(helloTimeout);
        send(ws, { t: 'welcome', id: player.id, token: player.token, rejoined: res.rejoined, room: room.name, phase: room.phase, players: room.infos() });
        send(ws, room.game.snapshotMsg());
        send(ws, room.radio.msg());
        console.log(`[room ${room.name}] ${res.rejoined ? 'rejoined' : 'joined'}: #${player.id} ${player.name}`);
        break;
      }
      case 'game':
        if (room && player && msg.act && typeof msg.act === 'object') room.game.handle(player.id, msg.act);
        break;
      case 'look':
        if (room && player) room.setLook(player, msg.look);
        break;
      case 'radioDead':
        if (room && player) room.radio.report(player.id, msg.id, room.connectedCount);
        break;
      case 'ping':
        send(ws, { t: 'pong', c: msg.c, tick: room?.tick ?? 0, diag: player ? { fi: player.diag.fireIn, fu: player.diag.fireUsed, dr: player.diag.dropped, q: player.inputs.length } : undefined });
        break;
    }
  });

  ws.on('close', () => {
    clearTimeout(helloTimeout);
    if (room && player) { room.leave(player, ws); console.log(`[room ${room.name}] left: #${player.id} ${player.name}`); }
  });
});

// Fixed-rate tick loop with drift compensation (setInterval alone jitters).
const tickMs = TICK_DT * 1000;
let next = performance.now();
// drop rooms nobody is in anymore (players are reaped after their rejoin grace)
setInterval(() => {
  for (const [name, r] of rooms) if (r.size === 0) { rooms.delete(name); console.log(`[room] closed "${name}"`); }
}, 5000);

function loop() {
  const now = performance.now();
  let guard = 0;
  while (now >= next && guard++ < 5) {
    for (const r of rooms.values()) r.step();
    next += tickMs;
  }
  if (now - next > 250) next = now; // way behind (debugger/suspend): drop ticks instead of spiraling
  setTimeout(loop, Math.max(0, next - performance.now() - 1));
}
loop();
void directory.refill(); // have random stations ready for the first room

// PARTY_SERVER_PORT (not PORT: tools like preview launchers set PORT for the web server)
const port = Number(process.env.PARTY_SERVER_PORT) || SERVER_PORT;
http.listen(port, () => console.log(`[server] listening on :${port} (ws path /ws)`));
