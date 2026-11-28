import { TICK_RATE } from '@party/shared/constants.ts';
import { LEASH_RADIUS, type BoardDef, type BoardNode } from '@party/shared/board.ts';
import { makeThrow, RULES, TIMEOUTS, type BoardPlayer, type DiceThrow, type GameAction, type GameEvent, type GameView } from '@party/shared/game.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, EYE_OFFSET, MODE_FREE, MODE_LEASHED, MODE_SCRIPTED, MODE_SPECTATE, MOVE, type CharState } from '@party/shared/movement.ts';
import type { ServerMsg } from '@party/shared/protocol.ts';
import type { InputFrame } from '@party/shared/input.ts';
import type { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { getMinigame, MINIGAMES } from '@party/shared/minigames/index.ts';
import type { ArenaDef } from '@party/shared/minigames/types.ts';
import { MINIGAME_SERVERS } from './minigames/index.ts';
import { MinigameRunner } from './minigames/runner.ts';
import { podiumSpot } from '@party/shared/ceremony.ts';
import { spawnPoint } from '@party/shared/level.ts';
import { coneDir, ITEM_IDS, ITEM_RULES, ITEMS, magnetSteal, randomItem, rayCapsule, type ItemId, type Vec3 } from '@party/shared/items.ts';

/** What the game needs from the room (keeps Game testable and transport-agnostic). */
export interface GameHost {
  connectedIds(): number[];
  isConnected(id: number): boolean;
  char(id: number): CharState | undefined;
  /** call after teleporting a character so its collider follows */
  syncChar(id: number): void;
  broadcast(msg: ServerMsg): void;
  /** distance along a ray until static world geometry blocks it (maxDist if nothing) */
  blockedDistance(o: Vec3, d: Vec3, maxDist: number): number;
  /** add minigame arena colliders to the room's physics world */
  addArena(def: ArenaDef): ArenaColliders;
}

interface UseRequest { slot: number; aim?: { o: Vec3; d: Vec3 }; tile?: number }

/** A flow step waits for ticks to pass, optionally ending early when a condition is met. */
interface Wait {
  ticks: number;
  until?: () => boolean;
  /** if this player is disconnected, give up after TIMEOUTS.afk */
  actor?: number;
}
type Flow = Generator<Wait, void, void>;

const STAND_HEIGHT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS + 0.02;
const HOP_TICKS = 16; // ~0.27 s per tile: rhythmic, not floaty
const sec = (s: number) => Math.round(s * TICK_RATE);

/** Dev convenience: PARTY_START_ITEMS=shotgun,trap gives every player these items at match start. */
const START_ITEMS = (process.env.PARTY_START_ITEMS ?? '').split(',').filter((i): i is ItemId => i in ITEMS).slice(0, ITEM_RULES.maxItems);

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Server-side board game. The whole match is one generator (`matchFlow`),
 * so turn logic reads top to bottom like a script; `tick()` advances it.
 */
export class Game {
  private host: GameHost;
  private board: BoardDef;
  private nodes: BoardNode[];
  private players = new Map<number, BoardPlayer>();
  private view: GameView;
  private flow: Flow | null = null;
  private wait: Wait | null = null;
  private waitStart = 0;
  private tickNo = 0;
  private events: GameEvent[] = [];
  private dirty = false;
  private pending: {
    roll?: boolean; thr?: DiceThrow[]; choose?: number; shop?: boolean;
    use?: UseRequest; shopAnswered?: boolean; shopBuy?: ItemId | null;
  } = {};
  private traps = new Map<number, number>(); // tile -> owner
  private runner: MinigameRunner | null = null;
  private recentMinigames: string[] = [];
  private abortRequested = false;
  private voteEnd = 0;

  constructor(host: GameHost, board: BoardDef) {
    this.host = host;
    this.board = board;
    this.nodes = board.nodes;
    this.view = this.lobbyView(RULES.defaultRounds);
  }

  get phase() { return this.view.phase; }
  isInGame(id: number) { return this.players.has(id); }

  private lobbyView(rounds: number): GameView {
    return {
      phase: 'lobby', hostId: -1, rounds, round: 0, order: [], activeId: -1, step: 'none', timeLeftMs: 0,
      dice: 0, movesLeft: 0, trophyTile: -1, choices: [], players: [], ranking: [],
      itemUsed: false, diceCount: 1, traps: [], shopOffers: [],
      mg: null, vote: null, mgPick: '', mgOnly: false,
    };
  }

  // ---------------- external hooks ----------------

  onRosterChanged() {
    const ids = this.host.connectedIds().sort((a, b) => a - b);
    this.view.hostId = ids[0] ?? -1;
    this.dirty = true;
  }

  /** Full state for a (re)joining client. */
  snapshotMsg(): ServerMsg {
    return { t: 'game', g: this.currentView() };
  }

  /** A newly joined player: in the lobby they roam; mid-match they spectate. */
  placeNewPlayer(id: number) {
    const c = this.host.char(id);
    if (!c || this.players.has(id)) return;
    if (this.view.phase === 'lobby') { c.mode = MODE_FREE; return; }
    // joined during a match: watch as an invisible flying spectator, high above the island
    c.mode = MODE_SPECTATE;
    c.px = 0; c.py = 40; c.pz = -45; c.yaw = 0; c.pitch = 0.45;
    c.vx = c.vy = c.vz = 0;
    this.host.syncChar(id);
  }

  handle(id: number, act: GameAction) {
    const v = this.view;
    switch (act.a) {
      case 'rounds':
        if (v.phase === 'lobby' && id === v.hostId && (RULES.roundsOptions as readonly number[]).includes(act.rounds)) {
          v.rounds = act.rounds;
          this.dirty = true;
        }
        break;
      case 'start':
        if (v.phase === 'lobby' && id === v.hostId) this.startMatch();
        break;
      case 'toLobby':
        if (v.phase === 'end' && id === v.hostId) this.toLobby();
        break;
      case 'mgPick':
        if (v.phase === 'lobby' && id === v.hostId && (act.id === '' || getMinigame(act.id))) { v.mgPick = act.id; this.sync(); }
        break;
      case 'mgOnly':
        if (v.phase === 'lobby' && id === v.hostId) { v.mgOnly = !!act.on; this.sync(); }
        break;
      case 'vote':
        this.vote(id);
        break;
      case 'roll':
        if (v.step === 'roll' && id === v.activeId) {
          this.pending.roll = true;
          this.pending.thr = this.validThrows(id, act.thr);
        }
        break;
      case 'useItem':
        if (v.step === 'roll' && id === v.activeId && !v.itemUsed && !this.pending.use && !this.pending.roll && Number.isInteger(act.slot)) {
          this.pending.use = { slot: act.slot, aim: act.aim, tile: act.tile };
        }
        break;
      case 'shopBuy':
        if (v.step === 'itemShop' && id === v.activeId) {
          this.pending.shopAnswered = true;
          this.pending.shopBuy = act.item && v.shopOffers.includes(act.item) ? act.item : null;
        }
        break;
      case 'choose':
        if (v.step === 'choosePath' && id === v.activeId && v.choices.includes(act.tile)) this.pending.choose = act.tile;
        break;
      case 'shop':
        if (v.step === 'shop' && id === v.activeId) this.pending.shop = act.buy;
        break;
    }
  }

  // ---------------- minigame hooks (called by the room) ----------------

  /** every processed player input */
  onInput(id: number, f: InputFrame) { this.runner?.input(id, f); }

  /** a character fell below its kill height; true = handled by the minigame */
  onFall(id: number): boolean { return this.runner ? this.runner.fell(id) : false; }

  // ---------------- temporary abort vote ----------------

  private voters(): number[] { return this.host.connectedIds(); }

  private vote(id: number) {
    const v = this.view;
    if (v.phase !== 'board' && v.phase !== 'minigame') return;
    if (!v.vote) {
      v.vote = { by: id, yes: [id], needed: Math.floor(this.voters().length / 2) + 1, timeLeftMs: 0 };
      this.voteEnd = this.tickNo + sec(TIMEOUTS.vote);
    } else if (!v.vote.yes.includes(id)) {
      v.vote.yes.push(id);
    }
    this.sync();
  }

  private updateVote() {
    const vt = this.view.vote;
    if (!vt) return;
    vt.needed = Math.floor(this.voters().length / 2) + 1;
    vt.yes = vt.yes.filter((id) => this.host.isConnected(id));
    if (vt.yes.length >= vt.needed) {
      this.abortRequested = true;
      this.view.vote = null;
      this.sync();
    } else if (this.tickNo >= this.voteEnd) {
      this.view.vote = null;
      this.sync();
    }
  }

  /**
   * Run a sub-flow that a successful abort vote can cut short. Cleanup lives in the
   * sub-flow's `finally` blocks (generator.return() runs them).
   */
  private *abortable(gen: Flow, what: 'turn' | 'minigame'): Flow {
    this.abortRequested = false;
    try {
      for (;;) {
        const r = gen.next();
        if (r.done) return;
        const w = r.value;
        yield { ...w, until: () => (w.until?.() ?? false) || this.abortRequested };
        if (this.abortRequested) {
          this.abortRequested = false;
          gen.return();
          this.emit({ k: 'aborted', what });
          this.sync();
          yield { ticks: sec(0.5) };
          return;
        }
      }
    } finally {
      gen.return(); // also clean up if the whole match is torn down
    }
  }

  tick() {
    this.tickNo++;
    this.updateVote();
    if (this.flow) {
      // Advance as long as waits are satisfied (several zero-length steps can chain in one tick).
      for (let guard = 0; guard < 32; guard++) {
        if (this.wait && !this.waitDone(this.wait)) break;
        const r = this.flow.next();
        if (r.done) { this.flow = null; this.wait = null; break; }
        this.wait = r.value;
        this.waitStart = this.tickNo;
      }
    }
    // minigame meta (scores, eliminations, ...) changes often: re-send the view at most ~10 Hz
    if (this.runner?.metaDirty && this.tickNo % 6 === 0) { this.runner.metaDirty = false; this.dirty = true; }
    if (this.events.length) {
      this.host.broadcast({ t: 'events', ev: this.events });
      this.events = [];
    }
    if (this.dirty) {
      this.host.broadcast(this.snapshotMsg());
      this.dirty = false;
    }
  }

  /** Accept the client's cosmetic throws if sane (one per die), otherwise the server makes them. */
  private validThrows(id: number, arr: DiceThrow[] | undefined): DiceThrow[] | undefined {
    if (!Array.isArray(arr) || arr.length < 1 || arr.length > 2) return undefined;
    const out: DiceThrow[] = [];
    for (const t of arr) { const ok = this.validThrow(id, t); if (!ok) return undefined; out.push(ok); }
    return out;
  }

  private validThrow(id: number, t: DiceThrow | undefined): DiceThrow | undefined {
    const c = this.host.char(id);
    if (!t || !c || typeof t !== 'object') return undefined;
    const vals = [t.ox, t.oy, t.oz, t.vx, t.vy, t.vz, t.wx, t.wy, t.wz];
    if (!vals.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
    if (Math.hypot(t.ox - c.px, t.oy - c.py, t.oz - c.pz) > 3) return undefined;
    if (Math.hypot(t.vx, t.vy, t.vz) > 15 || Math.hypot(t.wx, t.wy, t.wz) > 40) return undefined;
    return { ox: t.ox, oy: t.oy, oz: t.oz, vx: t.vx, vy: t.vy, vz: t.vz, wx: t.wx, wy: t.wy, wz: t.wz };
  }

  private serverThrow(id: number): DiceThrow {
    const c = this.host.char(id);
    const eye = c ? { x: c.px, y: c.py + EYE_OFFSET, z: c.pz } : { x: 0, y: 5, z: 0 };
    return makeThrow(eye, (c?.yaw ?? 0) + (Math.random() - 0.5) * 0.4, c?.pitch ?? 0, Math.random);
  }

  // ---------------- flow helpers ----------------

  private waitDone(w: Wait): boolean {
    const elapsed = this.tickNo - this.waitStart;
    if (elapsed >= w.ticks) return true;
    if (w.until?.()) return true;
    if (w.actor !== undefined && !this.host.isConnected(w.actor) && elapsed >= sec(TIMEOUTS.afk)) return true;
    return false;
  }

  private currentView(): GameView {
    const v = this.view;
    let timeLeftMs = 0;
    if (this.wait && (v.step === 'roll' || v.step === 'choosePath' || v.step === 'shop' || v.step === 'itemShop')) {
      timeLeftMs = Math.max(0, ((this.waitStart + this.wait.ticks - this.tickNo) / TICK_RATE) * 1000);
    }
    if (v.mg && this.runner) {
      const left = v.mg.stage === 'play'
        ? (this.runner.def.info.duration - this.runner.playTime) * 1000
        : this.wait ? ((this.waitStart + this.wait.ticks - this.tickNo) / TICK_RATE) * 1000 : 0;
      v.mg.timeLeftMs = Math.max(0, left);
    }
    if (v.vote) v.vote.timeLeftMs = Math.max(0, ((this.voteEnd - this.tickNo) / TICK_RATE) * 1000);
    return {
      ...v, timeLeftMs,
      mg: v.mg ? { ...v.mg, scores: { ...v.mg.scores }, out: [...v.mg.out], off: [...v.mg.off] } : null,
      players: [...this.players.values()].map((p) => ({ ...p, items: [...p.items] })),
      traps: [...this.traps].map(([tile, owner]) => ({ tile, owner })),
    };
  }

  private emit(e: GameEvent) { this.events.push(e); }
  private sync() { this.dirty = true; }

  private waitFor(until: () => boolean, seconds: number, actor: number): Wait {
    return { ticks: sec(seconds), until, actor };
  }

  /** Put a player on a tile: leashed there; optionally teleport (spread out if shared). */
  private anchorTo(id: number, tileId: number, teleport: boolean) {
    const c = this.host.char(id);
    if (!c) return;
    const n = this.nodes[tileId];
    c.mode = MODE_LEASHED;
    c.ax = n.x; c.ay = n.y; c.az = n.z; c.leash = LEASH_RADIUS;
    if (teleport) {
      const a = (id / 8) * Math.PI * 2;
      c.px = n.x + Math.cos(a) * 0.7; c.py = n.y + STAND_HEIGHT + 0.3; c.pz = n.z + Math.sin(a) * 0.7;
      c.vx = c.vy = c.vz = 0;
      c.grounded = false;
      this.host.syncChar(id);
    }
  }

  // ---------------- match ----------------

  private startMatch() {
    const ids = this.host.connectedIds().sort((a, b) => a - b);
    if (ids.length === 0) return;
    this.players.clear();
    for (const id of ids) {
      this.players.set(id, { id, coins: RULES.startCoins, trophies: 0, hp: RULES.maxHp, tile: this.board.start, items: [...START_ITEMS] });
      this.anchorTo(id, this.board.start, true);
    }
    const v = this.view;
    v.phase = 'board';
    v.order = shuffle([...ids]); // round 1: random; afterwards: minigame placement (see minigame())
    v.round = 0;
    v.ranking = [];
    v.trophyTile = this.pickTrophyTile(-1);
    this.traps.clear();
    this.recentMinigames = [];
    this.flow = this.matchFlow();
    this.wait = null;
    this.sync();
  }

  private toLobby() {
    this.runner?.dispose();
    this.runner = null;
    // everyone (players and spectators) back to the island, walking
    for (const id of new Set([...this.players.keys(), ...this.host.connectedIds()])) {
      const c = this.host.char(id);
      if (!c) continue;
      // back to the island (e.g. from the ceremony stage)
      const sp = spawnPoint(id);
      c.mode = MODE_FREE;
      c.ky = MOVE.killY;
      c.px = sp.px; c.py = sp.py; c.pz = sp.pz;
      c.vx = c.vy = c.vz = 0;
      this.host.syncChar(id);
    }
    this.players.clear();
    this.flow = null;
    this.wait = null;
    const { rounds, mgPick, mgOnly } = this.view;
    this.view = this.lobbyView(rounds);
    this.view.mgPick = mgPick;
    this.view.mgOnly = mgOnly;
    this.onRosterChanged();
  }

  private pickTrophyTile(exclude: number): number {
    const c = this.board.trophyCandidates.filter((t) => t !== exclude);
    return c[Math.floor(Math.random() * c.length)];
  }

  private *matchFlow(): Flow {
    const v = this.view;
    yield { ticks: sec(1) };
    for (let r = 1; r <= v.rounds; r++) {
      v.round = r;
      this.emit({ k: 'round', round: r });
      this.sync();
      yield { ticks: sec(1.2) };
      if (!v.mgOnly) {
        for (const id of v.order) {
          if (this.players.has(id)) yield* this.abortable(this.turn(id), 'turn');
        }
      }
      yield* this.abortable(this.minigame(), 'minigame');
    }
    v.phase = 'end';
    v.step = 'none';
    v.activeId = -1;
    v.ranking = [...this.players.values()]
      .sort((a, b) => b.trophies - a.trophies || b.coins - a.coins)
      .map((p) => p.id);
    // award ceremony: everyone on the floating podium stage, frozen, facing the camera
    v.ranking.forEach((id, place) => {
      const c = this.host.char(id);
      if (!c) return;
      const s = podiumSpot(place);
      c.mode = MODE_SCRIPTED;
      c.ky = s.y - 30;
      c.px = s.x; c.py = s.y; c.pz = s.z;
      c.vx = c.vy = c.vz = 0;
      c.yaw = 0;
      c.grounded = true;
      this.host.syncChar(id);
    });
    this.sync();
  }

  private *turn(id: number): Flow {
    const p = this.players.get(id)!;
    try {
      yield* this.turnBody(id, p);
    } finally {
      // normal end or aborted: player back on their tile, nothing left dangling
      const c = this.host.char(id);
      this.anchorTo(id, p.tile, c?.mode === MODE_SCRIPTED);
      const v = this.view;
      v.step = 'none'; v.activeId = -1; v.choices = []; v.shopOffers = [];
      this.sync();
    }
  }

  private *turnBody(id: number, p: BoardPlayer): Flow {
    const v = this.view;
    v.activeId = id;
    v.dice = 0;
    v.movesLeft = 0;
    v.step = 'roll';
    v.itemUsed = false;
    v.diceCount = 1;
    this.pending = {};
    this.emit({ k: 'turn', id });
    this.sync();
    // Before rolling, the player may use one item (aiming happens client-side, resolution here).
    for (;;) {
      yield this.waitFor(() => this.pending.roll === true || this.pending.use !== undefined, TIMEOUTS.roll, id);
      const use = this.pending.use;
      if (!use || this.pending.roll) break;
      this.pending.use = undefined;
      yield* this.useItem(p, use);
      if (p.hp <= 0) break; // can't happen to self today, but keep the turn sane
      v.step = 'roll';
      this.sync();
    }

    const values = Array.from({ length: v.diceCount }, () => 1 + Math.floor(Math.random() * RULES.diceSides));
    v.dice = values.reduce((a, b) => a + b, 0);
    v.movesLeft = v.dice;
    v.step = 'rolling';
    const thrs = this.pending.thr?.length === values.length ? this.pending.thr : values.map(() => this.serverThrow(id));
    this.emit({ k: 'roll', id, values, thrs });
    this.sync();
    yield { ticks: sec(TIMEOUTS.diceSettle) };
    v.step = 'moving';
    this.sync();

    while (v.movesLeft > 0) {
      const node = this.nodes[p.tile];
      let nextId = node.next[0];
      if (node.next.length > 1) {
        v.step = 'choosePath';
        v.choices = [...node.next];
        this.pending.choose = undefined;
        this.sync();
        yield this.waitFor(() => this.pending.choose !== undefined, TIMEOUTS.choosePath, id);
        nextId = this.pending.choose ?? node.next[0];
        v.choices = [];
        v.step = 'moving';
        this.sync();
      }
      yield* this.hop(id, this.nodes[nextId]);
      p.tile = nextId;
      v.movesLeft--;
      this.sync();
      if (nextId === v.trophyTile) yield* this.shop(p);
      if (this.nodes[nextId].type === 'shop') yield* this.itemShop(p);
    }

    v.step = 'landed';
    this.sync();
    yield { ticks: sec(0.25) };
    this.applyTile(p);
    const trapOwner = this.traps.get(p.tile);
    if (trapOwner !== undefined && trapOwner !== p.id) {
      this.traps.delete(p.tile);
      this.emit({ k: 'trapHit', tile: p.tile, id: p.id, owner: trapOwner });
      this.damage(p, ITEM_RULES.trap.damage);
      const owner = this.players.get(trapOwner);
      if (owner) this.addCoins(owner, ITEM_RULES.trap.ownerReward);
    }
    this.sync();
    yield { ticks: sec(1.1) };
    if (p.hp <= 0) yield* this.die(p, trapOwner ?? -1);
    this.anchorTo(id, p.tile, false);
    v.step = 'none';
    v.activeId = -1;
    this.sync();
    yield { ticks: sec(0.3) };
  }

  /** Scripted hop to the next tile. Positions are computed per tick and sent via snapshots. */
  private *hop(id: number, to: BoardNode): Flow {
    const c = this.host.char(id);
    if (!c) return;
    c.mode = MODE_SCRIPTED;
    const sx = c.px, sy = c.py, sz = c.pz;
    const ex = to.x, ey = to.y + STAND_HEIGHT, ez = to.z;
    const arc = 0.8 + Math.max(0, ey - sy);
    const dur = HOP_TICKS / TICK_RATE;
    for (let t = 1; t <= HOP_TICKS; t++) {
      const u = t / HOP_TICKS;
      c.px = sx + (ex - sx) * u;
      c.pz = sz + (ez - sz) * u;
      c.py = sy + (ey - sy) * u + 4 * arc * u * (1 - u);
      c.vx = (ex - sx) / dur;
      c.vz = (ez - sz) / dur;
      c.vy = ((ey - sy) + 4 * arc * (1 - 2 * u)) / dur;
      c.grounded = false;
      this.host.syncChar(id);
      yield { ticks: 1 };
    }
    c.vx = c.vy = c.vz = 0;
    c.grounded = true;
    // keep the anchor in sync so a leash/respawn would use the right tile
    c.ax = to.x; c.ay = to.y; c.az = to.z;
    yield { ticks: 3 };
  }

  private *shop(p: BoardPlayer): Flow {
    const v = this.view;
    if (p.coins < RULES.trophyCost) return;
    v.step = 'shop';
    this.pending.shop = undefined;
    this.sync();
    yield this.waitFor(() => this.pending.shop !== undefined, TIMEOUTS.shop, p.id);
    if (this.pending.shop) {
      p.coins -= RULES.trophyCost;
      p.trophies++;
      this.emit({ k: 'coins', id: p.id, delta: -RULES.trophyCost });
      this.emit({ k: 'trophy', id: p.id });
      v.trophyTile = this.pickTrophyTile(v.trophyTile);
      this.emit({ k: 'trophyMoved', tile: v.trophyTile });
    }
    v.step = 'moving';
    this.sync();
    yield { ticks: sec(0.6) };
  }

  private applyTile(p: BoardPlayer) {
    const coins = (d: number) => {
      const before = p.coins;
      p.coins = Math.max(0, p.coins + d);
      if (p.coins !== before) this.emit({ k: 'coins', id: p.id, delta: p.coins - before });
    };
    const hp = (d: number) => {
      const before = p.hp;
      p.hp = Math.max(0, Math.min(RULES.maxHp, p.hp + d));
      if (p.hp !== before) this.emit({ k: 'hp', id: p.id, delta: p.hp - before });
    };
    switch (this.nodes[p.tile].type) {
      case 'coins': coins(RULES.tileCoins); break;
      case 'bad': coins(-RULES.tileBadCoins); break;
      case 'damage': hp(-RULES.trapDamage); break;
      case 'heal': hp(RULES.heal); break;
      case 'item': this.giveItem(p, randomItem(Math.random), 'tile'); break;
      case 'start': case 'graveyard': case 'shop': break;
      case 'special': break; // TODO(items agent): hand out this tile's special item
    }
  }

  private addCoins(p: BoardPlayer, d: number) {
    const before = p.coins;
    p.coins = Math.max(0, p.coins + d);
    if (p.coins !== before) this.emit({ k: 'coins', id: p.id, delta: p.coins - before });
  }

  private damage(p: BoardPlayer, dmg: number) {
    const before = p.hp;
    p.hp = Math.max(0, p.hp - dmg);
    if (p.hp !== before) this.emit({ k: 'hp', id: p.id, delta: p.hp - before });
  }

  private giveItem(p: BoardPlayer, item: ItemId, from: 'tile' | 'shop' | 'minigame' | 'special') {
    if (p.items.length >= ITEM_RULES.maxItems) { this.emit({ k: 'itemLost', id: p.id, item }); return; }
    p.items.push(item);
    this.emit({ k: 'item', id: p.id, item, from });
  }

  /** Item shop tile: pick one of a few random offers (or leave). */
  private *itemShop(p: BoardPlayer): Flow {
    const v = this.view;
    const cheapest = Math.min(...ITEM_IDS.map((i) => ITEMS[i].price));
    if (p.items.length >= ITEM_RULES.maxItems || p.coins < cheapest) return;
    v.shopOffers = shuffle([...ITEM_IDS]).slice(0, ITEM_RULES.shopOffers);
    v.step = 'itemShop';
    this.pending.shopAnswered = false;
    this.pending.shopBuy = null;
    this.sync();
    yield this.waitFor(() => this.pending.shopAnswered === true, TIMEOUTS.itemShop, p.id);
    const item = this.pending.shopBuy as ItemId | null | undefined; // set by handle() while we waited
    if (item && p.coins >= ITEMS[item].price) {
      this.addCoins(p, -ITEMS[item].price);
      this.giveItem(p, item, 'shop');
    }
    v.shopOffers = [];
    v.step = 'moving';
    this.sync();
    yield { ticks: sec(0.5) };
  }

  /** Resolve an item. Aim comes from the client, but every hit is computed here. */
  private *useItem(p: BoardPlayer, use: UseRequest): Flow {
    const v = this.view;
    const item = p.items[use.slot];
    if (!item) return;
    const c = this.host.char(p.id);
    if (!c) return;
    const eye = { x: c.px, y: c.py + EYE_OFFSET, z: c.pz };
    const def = ITEMS[item];

    let aim: { o: Vec3; d: Vec3 } | null = null;
    if (def.aim === 'ray') {
      const a = use.aim;
      if (!a || ![a.o.x, a.o.y, a.o.z, a.d.x, a.d.y, a.d.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return;
      const dl = Math.hypot(a.d.x, a.d.y, a.d.z);
      if (dl < 1e-3 || Math.hypot(a.o.x - eye.x, a.o.y - eye.y, a.o.z - eye.z) > 2.5) return;
      aim = { o: { ...a.o }, d: { x: a.d.x / dl, y: a.d.y / dl, z: a.d.z / dl } };
    }
    if (def.aim === 'tile') {
      const n = typeof use.tile === 'number' ? this.nodes[use.tile] : undefined;
      if (!n || n.type === 'start' || n.type === 'graveyard' || this.traps.has(n.id)) return;
      if (Math.hypot(n.x - eye.x, n.y - eye.y, n.z - eye.z) > ITEM_RULES.trap.range) return;
    }

    p.items.splice(use.slot, 1);
    v.itemUsed = true;
    this.emit({ k: 'itemUse', id: p.id, item });
    const killed: BoardPlayer[] = [];

    if (item === 'doubleDice') {
      v.diceCount = 2;
    } else if (item === 'trap') {
      this.traps.set(use.tile!, p.id);
      this.emit({ k: 'trapSet', tile: use.tile!, owner: p.id });
    } else if (aim) {
      const range = item === 'shotgun' ? ITEM_RULES.shotgun.range : item === 'rifle' ? ITEM_RULES.rifle.range : ITEM_RULES.magnet.range;
      const dirs = item === 'shotgun'
        ? Array.from({ length: ITEM_RULES.shotgun.pellets }, () => coneDir(aim!.d, ITEM_RULES.shotgun.spreadRad, Math.random))
        : [aim.d];
      const rays = dirs.map((d) => this.traceShot(p.id, aim!.o, d, range));
      this.emit({ k: 'shot', id: p.id, item, o: aim.o, rays });
      // apply effects per target
      const hitsBy = new Map<number, { count: number; dist: number }>();
      for (const r of rays) if (r.hit >= 0) {
        const h = hitsBy.get(r.hit) ?? { count: 0, dist: r.len };
        h.count++; h.dist = Math.min(h.dist, r.len);
        hitsBy.set(r.hit, h);
      }
      for (const [tid, h] of hitsBy) {
        const t = this.players.get(tid);
        if (!t) continue;
        if (item === 'magnet') {
          const amount = Math.min(t.coins, magnetSteal(h.dist));
          if (amount > 0) {
            this.emit({ k: 'steal', from: tid, to: p.id, amount });
            this.addCoins(t, -amount);
            this.addCoins(p, amount);
          }
        } else {
          this.damage(t, item === 'shotgun' ? h.count * ITEM_RULES.shotgun.damagePerPellet : ITEM_RULES.rifle.damage);
          if (t.hp <= 0) killed.push(t);
        }
      }
    }
    this.sync();
    yield { ticks: sec(item === 'doubleDice' ? 0.6 : 1.2) };
    for (const t of killed) yield* this.die(t, p.id);
  }

  /** One ray: nearest other player in front of the first wall. */
  private traceShot(shooter: number, o: Vec3, d: Vec3, range: number) {
    const wall = this.host.blockedDistance(o, d, range);
    let best = wall, hit = -1;
    for (const id of this.players.keys()) {
      if (id === shooter) continue;
      const c = this.host.char(id);
      if (!c) continue;
      const t = rayCapsule(o, d, { x: c.px, y: c.py, z: c.pz });
      if (t >= 0 && t < best) { best = t; hit = id; }
    }
    return { d, len: best, hit };
  }

  /** Death: coins lost go to the killer (if any), respawn on the graveyard with full HP. */
  private *die(p: BoardPlayer, killer = -1): Flow {
    this.emit({ k: 'death', id: p.id });
    if (killer >= 0 && killer !== p.id) this.emit({ k: 'kill', id: p.id, by: killer });
    this.sync();
    yield { ticks: sec(0.8) };
    const lost = Math.min(p.coins, RULES.deathCoinLoss);
    if (lost) {
      p.coins -= lost;
      this.emit({ k: 'coins', id: p.id, delta: -lost });
      const k = this.players.get(killer);
      if (k && k !== p) this.addCoins(k, lost);
    }
    p.hp = RULES.maxHp;
    p.tile = this.board.graveyard;
    this.anchorTo(p.id, p.tile, true);
    this.sync();
    yield { ticks: sec(0.8) };
  }

  private pickMinigame(): string {
    const v = this.view;
    if (v.mgPick && getMinigame(v.mgPick)) return v.mgPick;
    const all = MINIGAMES.map((m) => m.info.id);
    const fresh = all.filter((id) => !this.recentMinigames.includes(id));
    const pool = fresh.length ? fresh : all;
    const id = pool[Math.floor(Math.random() * pool.length)];
    this.recentMinigames = [...this.recentMinigames, id].slice(-Math.floor(all.length / 2));
    return id;
  }

  /** Intro card -> play in the sky arena -> results; rewards and next turn order from the ranking. */
  private *minigame(): Flow {
    const v = this.view;
    const def = getMinigame(this.pickMinigame())!;
    const players = [...this.players.keys()].filter((id) => this.host.isConnected(id));
    const seed = Math.floor(Math.random() * 0x7fffffff);
    const host = this.host;
    const runner = new MinigameRunner(def, MINIGAME_SERVERS[def.info.id](), seed, players, {
      char: (id) => host.char(id),
      syncChar: (id) => host.syncChar(id),
      isConnected: (id) => host.isConnected(id),
      blockedDistance: (o, d, m) => host.blockedDistance(o, d, m),
      addArena: (a) => host.addArena(a),
      sendState: (st) => host.broadcast({ t: 'mg', s: st }),
      sendEvents: (e) => host.broadcast({ t: 'mgEv', e }),
    });
    this.runner = runner;
    let completed = false;
    try {
      v.phase = 'minigame';
      v.step = 'none';
      v.activeId = -1;
      v.mg = runner.meta;
      runner.placePlayers();
      this.sync();
      yield { ticks: sec(TIMEOUTS.mgIntro) };

      runner.start(this.tickNo);
      this.sync();
      while (!runner.done()) {
        yield { ticks: 1 };
        runner.tick();
      }
      runner.flush(true);

      const ranking = runner.ranking();
      // players without a place (e.g. disconnected before the start) come last
      const ranked = new Set(ranking.flat());
      const missing = [...this.players.keys()].filter((id) => !ranked.has(id));
      if (missing.length) ranking.push(missing);
      runner.meta.ranking = ranking;
      runner.meta.stage = 'results';
      // rewards by place; tied players share the better place
      let place = 0;
      for (const group of ranking) {
        const reward = RULES.minigameRewards[place] ?? 0;
        for (const id of group) {
          const p = this.players.get(id);
          if (p && reward) this.addCoins(p, reward);
        }
        place += group.length;
      }
      // the winners also get an item
      for (const id of ranking[0] ?? []) {
        const p = this.players.get(id);
        if (p) this.giveItem(p, randomItem(Math.random), 'minigame');
      }
      this.emit({ k: 'minigame', ranking });
      // next round: winners roll first (ties in random order)
      v.order = ranking.flatMap((g) => shuffle([...g]));
      for (const id of v.order) {
        const c = host.char(id);
        if (c) c.mode = MODE_SCRIPTED; // freeze while the results show
      }
      this.sync();
      completed = true;
      yield { ticks: sec(TIMEOUTS.mgResults) };
    } finally {
      runner.dispose();
      this.runner = null;
      v.mg = null;
      v.phase = 'board';
      for (const [id, p] of this.players) this.anchorTo(id, p.tile, true);
      if (!completed) this.sync();
      this.sync();
    }
  }
}
