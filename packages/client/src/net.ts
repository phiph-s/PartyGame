import { decodeSnapshot, encodeInput, MSG_SNAPSHOT, type ClientMsg, type ServerMsg, type Snapshot } from '@party/shared/protocol.ts';
import type { InputFrame } from '@party/shared/input.ts';
import type { GameAction } from '@party/shared/game.ts';
import { SessionStore } from './session.ts';

export type NetStatus = 'connecting' | 'connected' | 'reconnecting' | 'kicked';

export interface NetHandlers {
  onMessage(msg: ServerMsg): void;
  onSnapshot(s: Snapshot): void;
  onStatus(s: NetStatus): void;
}

export class Net {
  private ws: WebSocket | null = null;
  private backoff = 250;
  private handlers: NetHandlers;
  private name: string;
  private room: string;
  private pingTimer = 0;
  private session: SessionStore;
  private sentToken: string | undefined;
  private acquired = false;
  rtt = 0;
  status: NetStatus = 'connecting';

  constructor(handlers: NetHandlers, name: string, room: string) {
    this.handlers = handlers;
    this.name = name;
    this.room = room;
    this.session = new SessionStore(room);
  }

  async connect() {
    if (!this.acquired) {
      // first connect: find a token to rejoin with (closed tab, browser restart); afterwards keep ours
      this.sentToken = await this.session.acquire();
      this.acquired = true;
    } else {
      this.sentToken = this.session.token ?? this.sentToken;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    // ?ws=3002 talks to a game server on another port directly (testing a second server)
    const wsPort = new URLSearchParams(location.search).get('ws');
    const host = wsPort && /^\d+$/.test(wsPort) ? `${location.hostname}:${wsPort}` : location.host;
    const ws = new WebSocket(`${proto}://${host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.backoff = 250;
      this.sendJson({ t: 'hello', name: this.name, token: this.sentToken, room: this.room });
      this.pingTimer = window.setInterval(() => this.sendJson({ t: 'ping', c: performance.now() }), 1000);
    };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        const v = new DataView(e.data);
        if (v.getUint8(0) === MSG_SNAPSHOT) this.handlers.onSnapshot(decodeSnapshot(v));
        return;
      }
      const msg = JSON.parse(e.data) as ServerMsg;
      if (msg.t === 'welcome') { this.session.confirm(this.sentToken, msg.token); this.setStatus('connected'); }
      if (msg.t === 'pong') this.rtt = this.rtt ? this.rtt * 0.8 + (performance.now() - msg.c) * 0.2 : performance.now() - msg.c;
      if (msg.t === 'kicked') this.setStatus('kicked');
      this.handlers.onMessage(msg);
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.status === 'kicked') return;
      this.setStatus('reconnecting');
      setTimeout(() => void this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 5000);
    };
  }

  sendInput(f: InputFrame) {
    if (this.ws?.readyState === WebSocket.OPEN && this.status === 'connected') this.ws.send(encodeInput(f));
  }

  sendGame(act: GameAction) {
    this.sendJson({ t: 'game', act });
  }

  private sendJson(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private setStatus(s: NetStatus) {
    this.status = s;
    this.handlers.onStatus(s);
  }
}
