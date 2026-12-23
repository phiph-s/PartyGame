import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { AVATAR_COLORS, defaultLook, freeColor, sanitizeLook, type AvatarLook } from '@party/shared/avatar.ts';
import { LOBBY_GRACE_MS, MAX_PLAYERS, REJOIN_GRACE_MS, SNAPSHOT_EVERY, TICK_DT } from '@party/shared/constants.ts';
import { BTN_FIRE, type InputFrame } from '@party/shared/input.ts';
import { addLevelColliders, buildLevel, levelSpawn, respawnInto, type Level, type LevelColliders } from '@party/shared/level.ts';
import { getMap } from '@party/shared/maps/index.ts';
import { createCharacterBody, stepCharacter, syncBody, type CharacterBody, type CharState } from '@party/shared/movement.ts';
import { encodeSnapshot, type PlayerInfo, type RoomPhase, type ServerMsg } from '@party/shared/protocol.ts';
import RAPIER from '@dimforge/rapier3d-compat';
import { Game } from './game.ts';
import { RoomRadio } from './radio.ts';
import { ArenaColliders } from '@party/shared/minigames/arena.ts';

const MAX_QUEUED_INPUTS = 30;

export interface Player {
  id: number;
  token: string;
  name: string;
  color: string;
  look: AvatarLook;
  socket: WebSocket | null;
  disconnectedAt: number;
  state: CharState;
  body: CharacterBody;
  inputs: InputFrame[];
  ackSeq: number;
  /** diagnostics: fire presses (rising edges) received / processed, plus inputs dropped from a full queue */
  diag: { fireIn: number; fireUsed: number; dropped: number; lastIn: number; lastUsed: number };
  respawn: (s: CharState) => void;
}

/**
 * One game session. Server-authoritative: clients only send inputs.
 * The phase decides what reconnecting players get: during a minigame they
 * would come back as spectators until the next board phase (not built yet).
 */
export class Room {
  readonly name: string;
  readonly game: Game;
  readonly radio: RoomRadio;
  tick = 0;
  private players = new Map<number, Player>();
  private byToken = new Map<string, Player>();
  private world: RAPIER.World;
  private level: Level;
  private statics: LevelColliders;

  constructor(name: string) {
    this.name = name;
    this.level = buildLevel();
    this.world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // gravity handled by the controller
    this.statics = addLevelColliders(this.world, this.level);
    this.radio = new RoomRadio((msg) => { for (const p of this.players.values()) if (p.socket) send(p.socket, msg); });
    this.game = new Game({
      radio: this.radio,
      connectedIds: () => [...this.players.values()].filter((p) => p.socket).map((p) => p.id),
      isConnected: (id) => !!this.players.get(id)?.socket,
      char: (id) => this.players.get(id)?.state,
      syncChar: (id) => { const p = this.players.get(id); if (p) syncBody(p.body, p.state); },
      broadcast: (msg) => { for (const p of this.players.values()) if (p.socket) send(p.socket, msg); },
      sendTo: (id, msg) => { const p = this.players.get(id); if (p?.socket) send(p.socket, msg); },
      blockedDistance: (o, d, max) => {
        // query group: member 1, filter 1 -> sees static world only, never characters (member 2)
        const hit = this.world.castRay(new RAPIER.Ray(o, d), max, true, undefined, (0x0001 << 16) | 0x0001);
        return hit ? hit.timeOfImpact : max;
      },
      addArena: (def) => new ArenaColliders(this.world, def),
      spawn: (id) => levelSpawn(this.level, id),
      loadMap: (id) => this.loadMap(id),
      setGates: (blocked) => this.statics.setGates(blocked),
    }, this.level.board);
  }

  get phase(): RoomPhase {
    const g = this.game.phase;
    return g === 'lobby' ? 'freeroam' : g === 'minigame' ? 'minigame' : 'board';
  }

  get size() { return this.players.size; }

  /**
   * Switch maps (lobby): swap the static colliders of the shared physics world (characters and
   * their controllers stay valid) and put everyone onto the new map's spawn.
   */
  private loadMap(id: string) {
    this.level = buildLevel(id);
    this.statics.dispose();
    this.statics = addLevelColliders(this.world, this.level);
    for (const p of this.players.values()) {
      const sp = levelSpawn(this.level, p.id);
      Object.assign(p.state, { px: sp.px, py: sp.py, pz: sp.pz, vx: 0, vy: 0, vz: 0, yaw: sp.yaw, grounded: false, ky: sp.ky });
      syncBody(p.body, p.state);
    }
    console.log(`[room] "${this.name}" map -> ${id}`);
    return this.level.board;
  }

  /** public summary for the lobby browser */
  summary() {
    const v = this.game.snapshotMsg();
    const g = v.t === 'game' ? v.g : null;
    const host = g ? this.players.get(g.hostId)?.name ?? '' : '';
    return { name: this.name, players: this.connectedCount, max: MAX_PLAYERS, phase: this.game.phase, host, round: g?.round ?? 0, rounds: g?.rounds ?? 0, map: getMap(g?.mapId ?? '').name };
  }
  get connectedCount() { let n = 0; for (const p of this.players.values()) if (p.socket) n++; return n; }

  /** Join or rejoin. Returns null if the room is full. */
  join(socket: WebSocket, name: string, token?: string, look?: unknown): { player: Player; rejoined: boolean } | null {
    const existing = token ? this.byToken.get(token) : undefined;
    if (existing) {
      if (existing.socket) {
        // Same session opened elsewhere (second tab / reconnect before close was seen): newest wins.
        send(existing.socket, { t: 'kicked', reason: 'session_taken' });
        existing.socket.close(4000, 'session_taken');
      }
      existing.socket = socket;
      existing.name = sanitizeName(name) || existing.name;
      existing.inputs.length = 0;
      existing.ackSeq = 0; // a fresh client (e.g. after reload) restarts its input sequence
      if (this.game.phase === 'lobby') this.applyLook(existing, look);
      this.game.onRosterChanged();
      this.broadcastRoster();
      return { player: existing, rejoined: true };
    }

    const id = this.freeSlot();
    if (id === -1) return null;
    const state = levelSpawn(this.level, id);
    const player: Player = {
      id,
      token: randomBytes(18).toString('base64url'),
      name: sanitizeName(name) || `Spieler ${id + 1}`,
      color: '',
      look: defaultLook(),
      socket,
      disconnectedAt: 0,
      state,
      body: createCharacterBody(this.world, state),
      inputs: [],
      ackSeq: 0,
      diag: { fireIn: 0, fireUsed: 0, dropped: 0, lastIn: 0, lastUsed: 0 },
      respawn: (() => {
        const fallback = respawnInto(id, (i) => levelSpawn(this.level, i));
        // minigames decide what falling into the void means (eliminated / respawn point)
        return (s: CharState) => { if (!this.game.onFall(id)) fallback(s); };
      })(),
    };
    this.applyLook(player, look, true);
    this.players.set(id, player);
    this.byToken.set(player.token, player);
    this.game.placeNewPlayer(id);
    this.game.onRosterChanged();
    this.broadcastRoster();
    return { player, rejoined: false };
  }

  /** Lobby character editor: looks are fixed while a match runs (colors mark players everywhere). */
  setLook(player: Player, look: unknown) {
    if (this.game.phase !== 'lobby') return;
    this.applyLook(player, look);
    this.broadcastRoster();
  }

  private applyLook(player: Player, raw: unknown, fresh = false) {
    const want = sanitizeLook(raw);
    const taken = new Set([...this.players.values()].filter((p) => p !== player).map((p) => p.look.color));
    const color = freeColor(want.color, taken, player.id, fresh ? undefined : player.look.color);
    player.look = { ...player.look, ...want, color };
    player.color = AVATAR_COLORS[color].hex;
  }

  leave(player: Player, socket: WebSocket) {
    if (player.socket !== socket) return; // already replaced by a newer connection
    player.socket = null;
    player.disconnectedAt = Date.now();
    player.inputs.length = 0;
    this.game.onRosterChanged();
    this.broadcastRoster();
  }

  pushInput(player: Player, f: InputFrame) {
    if (f.seq <= player.ackSeq) return; // old/duplicate
    const last = player.inputs[player.inputs.length - 1];
    if (last && f.seq <= last.seq) return;
    const d = player.diag;
    if (f.buttons & BTN_FIRE && !(d.lastIn & BTN_FIRE)) d.fireIn++;
    d.lastIn = f.buttons;
    if (player.inputs.length >= MAX_QUEUED_INPUTS) { player.inputs.shift(); d.dropped++; }
    player.inputs.push(f);
  }

  step() {
    this.tick++;
    for (const p of this.players.values()) {
      // One input per tick; catch up a little if the client's clock ran fast.
      const n = p.inputs.length > 4 ? 2 : p.inputs.length > 0 ? 1 : 0;
      for (let i = 0; i < n; i++) {
        const f = p.inputs.shift()!;
        stepCharacter(p.body, p.state, f, TICK_DT, p.respawn);
        p.ackSeq = f.seq;
        if (f.buttons & BTN_FIRE && !(p.diag.lastUsed & BTN_FIRE)) p.diag.fireUsed++;
        p.diag.lastUsed = f.buttons;
        this.game.onInput(p.id, f);
      }
    }
    this.game.tick();
    if (this.tick % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    if (this.tick % 60 === 0) this.reapDisconnected();
  }

  infos(): PlayerInfo[] {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, look: p.look, connected: p.socket !== null }));
  }

  private broadcastSnapshot() {
    const buf = encodeSnapshot({
      tick: this.tick,
      players: [...this.players.values()].map((p) => ({ id: p.id, ackSeq: p.ackSeq, connected: p.socket !== null, state: p.state })),
    });
    for (const p of this.players.values()) {
      if (p.socket && p.socket.readyState === p.socket.OPEN && p.socket.bufferedAmount < 64 * 1024) p.socket.send(buf);
    }
  }

  broadcastRoster() {
    const msg: ServerMsg = { t: 'roster', players: this.infos() };
    for (const p of this.players.values()) if (p.socket) send(p.socket, msg);
  }

  private reapDisconnected() {
    const now = Date.now();
    let changed = false;
    for (const p of this.players.values()) {
      // Players in a running match keep their slot for a while; lobby players/spectators don't linger.
      const inMatch = this.game.phase !== 'lobby' && this.game.isInGame(p.id);
      const grace = inMatch ? REJOIN_GRACE_MS : LOBBY_GRACE_MS;
      if (!p.socket && now - p.disconnectedAt > grace) {
        this.world.removeCharacterController(p.body.controller);
        this.world.removeCollider(p.body.collider, false);
        this.players.delete(p.id);
        this.byToken.delete(p.token);
        changed = true;
      }
    }
    if (changed) { this.game.onRosterChanged(); this.broadcastRoster(); }
  }

  private freeSlot(): number {
    for (let i = 0; i < MAX_PLAYERS; i++) if (!this.players.has(i)) return i;
    return -1;
  }
}

export function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function sanitizeName(n: unknown): string {
  return typeof n === 'string' ? n.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16) : '';
}
