import { decodeSnapshot, encodeInput, MSG_SNAPSHOT, type ClientMsg, type ServerMsg, type Snapshot } from '@party/shared/protocol.ts';
import type { InputFrame } from '@party/shared/input.ts';
import type { AvatarLook } from '@party/shared/avatar.ts';
import type { GameAction } from '@party/shared/game.ts';
import { SessionStore } from './session.ts';

export type NetStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'kicked';

export interface NetHandlers {
  onMessage(msg: ServerMsg): void;
  onSnapshot(s: Snapshot): void;
  onStatus(s: NetStatus): void;
}

/** ?ws=3002 talks to a game server on another port directly (testing a second server) */
function serverHost(): string {
  const wsPort = new URLSearchParams(location.search).get('ws');
  return wsPort && /^\d+$/.test(wsPort) ? `${location.hostname}:${wsPort}` : location.host;
}

export interface RoomSummary { name: string; players: number; max: number; phase: string; host: string; round: number; rounds: number; map?: string }

/** Lobby browser: open rooms on the server. */
export async function listRooms(): Promise<RoomSummary[]> {
  const res = await fetch(`${location.protocol}//${serverHost()}/api/rooms`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`rooms: ${res.status}`);
  return res.json();
}

export class Net {
  private ws: WebSocket | null = null;
  private backoff = 250;
  private handlers: NetHandlers;
  private name = '';
  room = '';
  private pingTimer = 0;
  private session: SessionStore | null = null;
  private sentToken: string | undefined;
  private acquired = false;
  /** bumped on every join/leave so callbacks of an old socket are ignored */
  private generation = 0;
  rtt = 0;
  /** the saved figure, sent along when (re)joining */
  look: () => Partial<AvatarLook> | undefined = () => undefined;
  /** server-side input diagnostics from the last pong */
  serverDiag: { fi: number; fu: number; dr: number; q: number } | null = null;
  status: NetStatus = 'idle';

  constructor(handlers: NetHandlers) {
    this.handlers = handlers;
  }

  /**
   * Join (or switch to) a room. `sessionKey` names the stored session token (default: the room);
   * extra split-screen players use their own key so each comes back to its own slot.
   */
  join(room: string, name: string, sessionKey = room) {
    this.leave();
    this.room = room;
    this.name = name;
    this.session = new SessionStore(sessionKey);
    this.acquired = false;
    this.backoff = 250;
    this.setStatus('connecting');
    void this.connect();
  }

  /** Leave the room (no reconnect). The server keeps the slot for a short grace period. */
  leave() {
    this.generation++;
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.close(); }
    if (this.status !== 'idle') this.setStatus('idle');
  }

  private async connect() {
    const gen = this.generation;
    const session = this.session!;
    if (!this.acquired) {
      // first connect: find a token to rejoin with (closed tab, browser restart); afterwards keep ours
      this.sentToken = await session.acquire();
      this.acquired = true;
    } else {
      this.sentToken = session.token ?? this.sentToken;
    }
    if (gen !== this.generation) return; // left/switched meanwhile
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${serverHost()}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (gen !== this.generation) return;
      this.backoff = 250;
      this.sendJson({ t: 'hello', name: this.name, token: this.sentToken, room: this.room, look: this.look() });
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.sendJson({ t: 'ping', c: performance.now() }), 1000);
    };
    ws.onmessage = (e) => {
      if (gen !== this.generation) return;
      if (e.data instanceof ArrayBuffer) {
        const v = new DataView(e.data);
        if (v.getUint8(0) === MSG_SNAPSHOT) this.handlers.onSnapshot(decodeSnapshot(v));
        return;
      }
      const msg = JSON.parse(e.data) as ServerMsg;
      if (msg.t === 'welcome') { session.confirm(this.sentToken, msg.token); this.setStatus('connected'); }
      if (msg.t === 'pong') {
        this.rtt = this.rtt ? this.rtt * 0.8 + (performance.now() - msg.c) * 0.2 : performance.now() - msg.c;
        if (msg.diag) this.serverDiag = msg.diag;
      }
      if (msg.t === 'kicked') this.setStatus('kicked');
      this.handlers.onMessage(msg);
    };
    ws.onclose = () => {
      if (gen !== this.generation) return;
      clearInterval(this.pingTimer);
      if (this.status === 'kicked' || this.status === 'idle') return;
      this.setStatus('reconnecting');
      setTimeout(() => { if (gen === this.generation) void this.connect(); }, this.backoff);
      this.backoff = Math.min(this.backoff * 2, 5000);
    };
  }

  sendInput(f: InputFrame) {
    if (this.ws?.readyState === WebSocket.OPEN && this.status === 'connected') this.ws.send(encodeInput(f));
  }

  sendGame(act: GameAction) {
    this.sendJson({ t: 'game', act });
  }

  sendLook(look: Partial<AvatarLook>) {
    this.sendJson({ t: 'look', look });
  }

  sendRadioDead(id: string) {
    this.sendJson({ t: 'radioDead', id });
  }

  private sendJson(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private setStatus(s: NetStatus) {
    this.status = s;
    this.handlers.onStatus(s);
  }
}
