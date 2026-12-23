import { TICK_RATE } from '@party/shared/constants.ts';
import { LEASH_RADIUS, shortestPath, usableNext, type BoardDef, type BoardNode } from '@party/shared/board.ts';
import { DEFAULT_MAP, getMap, isMapId } from '@party/shared/maps/index.ts';
import { makeThrow, RULES, TIMEOUTS, type BoardPlayer, type CoinDrop, type DiceThrow, type GameAction, type GameEvent, type GameView } from '@party/shared/game.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, eyeHeight, MODE_FREE, MODE_LEASHED, MODE_SCRIPTED, MODE_SPECTATE, MOVE, type CharState } from '@party/shared/movement.ts';
import type { ServerMsg } from '@party/shared/protocol.ts';
import type { InputFrame } from '@party/shared/input.ts';
import type { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { getMinigame, MINIGAMES } from '@party/shared/minigames/index.ts';
import type { ArenaDef } from '@party/shared/minigames/types.ts';
import { MINIGAME_SERVERS } from './minigames/index.ts';
import { MinigameRunner } from './minigames/runner.ts';
import type { Station } from '@party/shared/radio.ts';
import { podiumSpot } from '@party/shared/ceremony.ts';
import { spawnPoint } from '@party/shared/level.ts';
import { coneDir, grenadeDamage, isSpecialItem, ITEM_IDS, ITEM_RULES, itemRange, ITEMS, magnetSteal, randomItem, headLine, rayCharacter, throwArc, tileNeighbours, type ItemId, type Vec3 } from '@party/shared/items.ts';

/** What the game needs from the room (keeps Game testable and transport-agnostic). */
export interface GameHost {
  connectedIds(): number[];
  isConnected(id: number): boolean;
  char(id: number): CharState | undefined;
  /** call after teleporting a character so its collider follows */
  syncChar(id: number): void;
  broadcast(msg: ServerMsg): void;
  /** to one player only (if connected) */
  sendTo?(id: number, msg: ServerMsg): void;
  /** distance along a ray until static world geometry blocks it (maxDist if nothing) */
  blockedDistance(o: Vec3, d: Vec3, maxDist: number): number;
  /** add minigame arena colliders to the room's physics world */
  addArena(def: ArenaDef): ArenaColliders;
  /** lobby spawn (capsule center) of a player slot on the current map */
  spawn?(id: number): { px: number; py: number; pz: number };
  /** switch the room to another map (rebuild static world, move players); returns the new board */
  loadMap?(id: string): BoardDef;
  /** map gates closed (drawbridge raised, ...): toggle their colliders */
  setGates?(blocked: readonly string[]): void;
  /** the room's music (see radio.ts) */
  radio?: { current(): Station; dial(): Station[]; tune(s: Station): void; keep(): void };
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

/** the trophy never appears closer than this many moves to any player (if the board allows) */
const TROPHY_MIN_DIST = 5;
const STAND_HEIGHT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS + 0.02;
const HOP_TICKS = 16; // ~0.27 s per tile: rhythmic, not floaty
const hopTicks = (dist: number) => Math.max(HOP_TICKS, Math.round(dist * 2.6)); // long hops (bridges) take a bit longer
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
    roll?: boolean; thr?: DiceThrow[]; choose?: number; shop?: boolean; roamEnd?: boolean;
    use?: UseRequest; shopAnswered?: boolean; shopBuy?: ItemId | null; radioDone?: boolean;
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
      itemUsed: false, roaming: false, diceCount: 1, bonusMoves: 0, traps: [], shopOffers: [],
      mg: null, vote: null, mgPick: '', mgOnly: false, mgVote: null, mgChooser: -1, aim: null, drops: [],
      mapId: this.view?.mapId ?? DEFAULT_MAP, blocked: [], radio: null,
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
      case 'map':
        if (v.phase === 'lobby' && id === v.hostId && isMapId(act.id) && act.id !== v.mapId && this.host.loadMap) {
          this.setBoard(this.host.loadMap(act.id));
          v.mapId = act.id;
          v.blocked = [];
          this.sync();
        }
        break;
      case 'aim': {
        // the active player's held item + aiming, so spectators can see it in first person
        if (v.phase !== 'board' || id !== v.activeId) break;
        const holder = this.players.get(id);
        const item = act.item && holder?.items.includes(act.item) ? act.item : null;
        const ads = !!act.ads && !!item;
        if (v.aim?.item !== item || v.aim?.ads !== ads) { v.aim = item ? { item, ads } : null; this.sync(); }
        break;
      }
      case 'vote':
        this.vote(id);
        break;
      case 'mgMsg':
        if (v.phase === 'minigame' && this.runner) this.runner.message(id, act.d);
        break;
      case 'mgVote': {
        const mv = v.mgVote;
        if (!mv || typeof act.choice !== 'number' || act.choice < 0 || act.choice >= mv.options.length || !Number.isInteger(act.choice)) break;
        if (mv.chooser >= 0 ? id !== mv.chooser : !this.players.has(id)) break;
        mv.votes[id] = act.choice;
        this.sync();
        break;
      }
      case 'radioTune': {
        const r = v.radio;
        if (v.step !== 'radio' || id !== v.activeId || !r || !Number.isInteger(act.i) || !r.offers[act.i] || act.i === r.cursor) break;
        r.cursor = act.i;
        this.host.radio?.tune(r.offers[act.i]);
        this.sync();
        break;
      }
      case 'radioDone':
        if (v.step === 'radio' && id === v.activeId) this.pending.radioDone = true;
        break;
      case 'roamEnd':
        if (v.roaming && id === v.activeId) this.pending.roamEnd = true;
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
    this.pickUpCoins();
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
    if (!Array.isArray(arr) || arr.length < 1 || arr.length > 3) return undefined;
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
    const eye = c ? { x: c.px, y: c.py + eyeHeight(c), z: c.pz } : { x: 0, y: 5, z: 0 };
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
    if (this.wait && (v.step === 'roll' || v.step === 'choosePath' || v.step === 'shop' || v.step === 'itemShop' || v.step === 'radio' || v.mgVote)) {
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
      this.players.set(id, { id, coins: RULES.startCoins, trophies: 0, hp: RULES.maxHp, tile: this.board.start, items: [...START_ITEMS], shield: false });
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
    v.drops = [];
    v.mgChooser = -1;
    v.mgVote = null;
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
      const sp = this.host.spawn?.(id) ?? spawnPoint(id);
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
    this.host.setGates?.([]);
    this.view.mgPick = mgPick;
    this.view.mgOnly = mgOnly;
    this.onRosterChanged();
  }

  /**
   * Where the trophy goes next: as many moves as possible away from the leading player (most
   * trophies, then coins), and if possible at least TROPHY_MIN_DIST moves from everyone else.
   * Ties are random.
   */
  private pickTrophyTile(exclude: number): number {
    const all = this.board.trophyCandidates.filter((t) => t !== exclude);
    if (!all.length) return exclude;
    const players = [...this.players.values()];
    if (!players.length) return all[Math.floor(Math.random() * all.length)];
    const moves = (from: number, to: number) => {
      let p = shortestPath(this.board, from, to, this.view.blocked);
      if (!p.length) p = shortestPath(this.board, from, to); // gate closed right now: ignore it
      return p.length ? p.length - 1 : 999;
    };
    const leader = players.reduce((a, b) => (b.trophies > a.trophies || (b.trophies === a.trophies && b.coins > a.coins) ? b : a));
    const roomy = all.filter((t) => players.every((p) => moves(p.tile, t) >= TROPHY_MIN_DIST));
    const pool = roomy.length ? roomy : all;
    const d = pool.map((t) => moves(leader.tile, t));
    const best = Math.max(...d);
    const top = pool.filter((_, i) => d[i] === best);
    return top[Math.floor(Math.random() * top.length)];
  }

  private *matchFlow(): Flow {
    const v = this.view;
    yield { ticks: sec(1) };
    for (let r = 1; r <= v.rounds; r++) {
      v.round = r;
      this.emit({ k: 'round', round: r });
      this.sync();
      yield { ticks: sec(1.2) };
      yield* this.mapRound(r);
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
      v.step = 'none'; v.activeId = -1; v.choices = []; v.shopOffers = []; v.aim = null;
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
    v.roaming = false;
    v.diceCount = 1;
    v.bonusMoves = 0;
    this.pending = {};
    this.emit({ k: 'turn', id });
    if (p.shield) { p.shield = false; this.emit({ k: 'shield', id, on: false }); } // lasts until your next turn
    this.sync();
    // Before rolling, the player may use one item (aiming happens client-side, resolution here).
    // Streifzug: walk freely until roamEnd (tick); one more item may be used from wherever you are
    let roamEnd = -1;
    const endRoam = () => {
      roamEnd = -1;
      v.roaming = false;
      this.pending.roamEnd = false;
      this.anchorTo(id, p.tile, true);
      this.emit({ k: 'roam', id, on: false });
      this.sync();
    };
    for (;;) {
      const roaming = roamEnd >= 0;
      const secs = roaming ? Math.max(0, (roamEnd - this.tickNo) / TICK_RATE) : TIMEOUTS.roll;
      yield this.waitFor(() => this.pending.roll === true || this.pending.use !== undefined || this.pending.roamEnd === true, secs, id);
      if (roaming) {
        // time up, Q / B, or a roll request: back to the tile first (a pending item still goes off from out there)
        const over = this.tickNo >= roamEnd || this.pending.roamEnd || this.pending.roll || !this.pending.use;
        if (over) {
          this.pending.use = undefined;
          this.pending.roll = false;
          endRoam();
          continue; // fresh roll timer on the tile
        }
      }
      const use = this.pending.use;
      if (!use || this.pending.roll) break;
      this.pending.use = undefined;
      const isRoam = p.items[use.slot] === 'roam';
      yield* this.useItem(p, use);
      if (isRoam && v.itemUsed) {
        // started: free movement, and the item doesn't count as this turn's one item
        roamEnd = this.tickNo + sec(ITEM_RULES.roam.seconds);
        v.roaming = true;
        v.itemUsed = false;
        const c = this.host.char(id);
        if (c) c.mode = MODE_FREE;
        this.emit({ k: 'roam', id, on: true });
      } else if (roaming && v.itemUsed) endRoam(); // the one item went off: back to the tile
      if (p.hp <= 0) break; // can't happen to self today, but keep the turn sane
      v.step = 'roll';
      this.sync();
    }

    const values = Array.from({ length: v.diceCount }, () => 1 + Math.floor(Math.random() * RULES.diceSides));
    v.dice = values.reduce((a, b) => a + b, 0) + v.bonusMoves;
    v.movesLeft = v.dice;
    v.step = 'rolling';
    const thrs = this.pending.thr?.length === values.length ? this.pending.thr : values.map(() => this.serverThrow(id));
    this.emit({ k: 'roll', id, values, thrs, ...(v.bonusMoves ? { bonus: v.bonusMoves } : {}) });
    this.sync();
    yield { ticks: sec(TIMEOUTS.diceSettle) };
    v.step = 'moving';
    this.sync();

    while (v.movesLeft > 0) {
      const next = usableNext(this.board, p.tile, v.blocked); // map gates (drawbridge, ...) may close edges
      let nextId = next[0];
      if (next.length > 1) {
        v.step = 'choosePath';
        v.choices = [...next];
        this.pending.choose = undefined;
        this.sync();
        yield this.waitFor(() => this.pending.choose !== undefined, TIMEOUTS.choosePath, id);
        nextId = this.pending.choose !== undefined && next.includes(this.pending.choose) ? this.pending.choose : next[0];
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
    if (this.nodes[p.tile].type === 'cannon') yield* this.fireCannon(p);
    this.applyTile(p);
    const trapOwner = this.traps.get(p.tile);
    if (trapOwner !== undefined && trapOwner !== p.id) {
      this.traps.delete(p.tile);
      this.emit({ k: 'trapHit', tile: p.tile, id: p.id, owner: trapOwner });
      this.damage(p, ITEM_RULES.trap.damage, trapOwner); // the shield absorbs it (and the owner gets nothing)
      const owner = this.players.get(trapOwner);
      if (owner && !p.shield) this.addCoins(owner, ITEM_RULES.trap.ownerReward);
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
    const ticks = hopTicks(Math.hypot(ex - sx, ez - sz));
    const dur = ticks / TICK_RATE;
    for (let t = 1; t <= ticks; t++) {
      const u = t / ticks;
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

  // ---------------- map specials (see shared/src/maps) ----------------

  /** New board after a map switch (lobby only). */
  private setBoard(board: BoardDef) {
    this.board = board;
    this.nodes = board.nodes;
  }

  /** Start of a round: the map may close/open gates (drawbridge, walkway) or blow a wind gust. */
  private *mapRound(round: number): Flow {
    const v = this.view;
    const map = getMap(v.mapId);
    if (!map.onRound) return;
    const fx = map.onRound(round, v.blocked, Math.random);
    const gates = this.board.gates ?? [];
    const blocked = fx.blocked.filter((g) => gates.some((x) => x.id === g));
    const changed = gates.filter((g) => blocked.includes(g.id) !== v.blocked.includes(g.id));
    if (changed.length) {
      v.blocked = blocked;
      this.host.setGates?.(blocked);
      for (const g of changed) this.emit({ k: 'mapFx', fx: blocked.includes(g.id) ? 'gateClosed' : 'gateOpen', gate: g.id });
      this.sync();
      yield { ticks: sec(1.6) };
    }
    if (fx.wind && this.players.size) {
      this.emit({ k: 'mapFx', fx: 'wind' });
      this.sync();
      yield { ticks: sec(0.9) };
      // everyone gets pushed one tile forward at the same time (random branch at forks)
      const hops: Flow[] = [];
      for (const p of this.players.values()) {
        if (!this.host.isConnected(p.id)) continue;
        const next = usableNext(this.board, p.tile, v.blocked);
        const to = next[Math.floor(Math.random() * next.length)];
        if (to === undefined) continue;
        p.tile = to;
        hops.push(this.hop(p.id, this.nodes[to]));
      }
      while (hops.length) {
        for (let i = hops.length - 1; i >= 0; i--) if (hops[i].next().done) hops.splice(i, 1);
        if (hops.length) yield { ticks: 1 };
      }
      for (const p of this.players.values()) this.anchorTo(p.id, p.tile, false);
      this.sync();
      yield { ticks: sec(0.6) };
    }
  }

  /** Cannon tile: a big scripted flight in a high arc to the cannon's target tile. */
  private *fireCannon(p: BoardPlayer): Flow {
    const from = this.nodes[p.tile];
    const to = from.cannon !== undefined ? this.nodes[from.cannon] : undefined;
    const c = this.host.char(p.id);
    if (!to || !c) return;
    this.emit({ k: 'mapFx', fx: 'cannon', id: p.id, from: from.id, to: to.id });
    this.sync();
    yield { ticks: sec(0.9) }; // fuse
    c.mode = MODE_SCRIPTED;
    const sx = c.px, sy = c.py, sz = c.pz;
    const ex = to.x, ey = to.y + STAND_HEIGHT, ez = to.z;
    const dist = Math.hypot(ex - sx, ez - sz);
    const apex = Math.max(sy, ey) + 12 + dist * 0.25;
    const ticks = Math.round(sec(1.1 + dist * 0.025));
    // parabola through start, apex and end: y(u) = a u^2 + b u + sy
    const peakU = 0.5;
    const b = (apex - sy - (ey - sy) * peakU * peakU) / (peakU - peakU * peakU);
    const a = ey - sy - b;
    for (let t = 1; t <= ticks; t++) {
      const u = t / ticks, dur = ticks / TICK_RATE;
      c.px = sx + (ex - sx) * u;
      c.pz = sz + (ez - sz) * u;
      c.py = sy + a * u * u + b * u;
      c.vx = (ex - sx) / dur; c.vz = (ez - sz) / dur; c.vy = (2 * a * u + b) / dur;
      c.grounded = false;
      this.host.syncChar(p.id);
      yield { ticks: 1 };
    }
    c.vx = c.vy = c.vz = 0;
    c.grounded = true;
    p.tile = to.id;
    this.anchorTo(p.id, to.id, false);
    this.sync();
    yield { ticks: sec(0.4) };
    if (to.id === this.view.trophyTile) yield* this.shop(p);
    this.view.step = 'landed';
    this.sync();
  }

  /** Boostrakete: lift off, fly along the board path to its last tile, land (trophy tile: buy prompt). */
  private *rocketFlight(p: BoardPlayer, path: number[]): Flow {
    const c = this.host.char(p.id);
    if (!c) return;
    const pts = path.map((t) => this.nodes[t]);
    const seg: number[] = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const total = Math.max(1, seg[seg.length - 1]);
    const dur = 0.5 + total / 16;
    this.emit({ k: 'rocket', id: p.id, path, dur });
    c.mode = MODE_SCRIPTED;
    this.sync();
    const sx = c.px, sy = c.py, sz = c.pz;
    const ticks = Math.round(sec(dur));
    const peak = 5 + total * 0.12;
    let lx = sx, ly = sy, lz = sz;
    for (let t = 1; t <= ticks; t++) {
      // ease in/out along the path, arc on top of the tile heights
      const u = t / ticks, e = u * u * (3 - 2 * u), d = e * total;
      let i = 1;
      while (i < seg.length - 1 && seg[i] < d) i++;
      const a = pts[i - 1], b = pts[i], k = Math.min(1, Math.max(0, (d - seg[i - 1]) / Math.max(1e-3, seg[i] - seg[i - 1])));
      const bx = a.x + (b.x - a.x) * k, bz = a.z + (b.z - a.z) * k, by = a.y + (b.y - a.y) * k + STAND_HEIGHT;
      // start exactly where we stand, blend onto the path quickly
      const w = Math.min(1, u * 5);
      c.px = sx + (bx - sx) * w; c.pz = sz + (bz - sz) * w;
      c.py = (sy + (by - sy) * w) + Math.sin(Math.PI * u) * peak;
      const dt = 1 / TICK_RATE;
      c.vx = (c.px - lx) / dt; c.vy = (c.py - ly) / dt; c.vz = (c.pz - lz) / dt;
      lx = c.px; ly = c.py; lz = c.pz;
      c.grounded = false;
      this.host.syncChar(p.id);
      yield { ticks: 1 };
    }
    const to = path[path.length - 1];
    c.vx = c.vy = c.vz = 0;
    c.grounded = true;
    p.tile = to;
    this.anchorTo(p.id, to, false);
    this.sync();
    yield { ticks: sec(0.35) };
    if (to === this.view.trophyTile) yield* this.shop(p);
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
      if (d < 0 && p.shield) { this.emit({ k: 'blocked', id: p.id }); return; }
      const before = p.hp;
      p.hp = Math.max(0, Math.min(RULES.maxHp, p.hp + d));
      if (p.hp !== before) this.emit({ k: 'hp', id: p.id, delta: p.hp - before });
    };
    switch (this.nodes[p.tile].type) {
      case 'coins': coins(RULES.tileCoins); break;
      case 'bad': coins(-RULES.tileBadCoins); break;
      case 'damage': this.damage(p, RULES.trapDamage, -1); break;
      case 'heal': hp(RULES.heal); break;
      case 'item': this.giveItem(p, randomItem(Math.random), 'tile'); break;
      case 'start': case 'graveyard': case 'shop': break;
      case 'special': {
        const it = this.nodes[p.tile].special;
        if (isSpecialItem(it)) this.giveItem(p, it, 'special');
        break;
      }
    }
  }

  private addCoins(p: BoardPlayer, d: number) {
    const before = p.coins;
    p.coins = Math.max(0, p.coins + d);
    if (p.coins !== before) this.emit({ k: 'coins', id: p.id, delta: p.coins - before });
  }

  /** `by`: the player who caused it (their item / trap), -1 = the board itself */
  private damage(p: BoardPlayer, dmg: number, by = -1) {
    if (dmg > 0 && p.shield) { this.emit({ k: 'blocked', id: p.id }); return; }
    const before = p.hp;
    p.hp = Math.max(0, p.hp - dmg);
    if (p.hp !== before) this.emit({ k: 'hp', id: p.id, delta: p.hp - before });
    if (before > p.hp) this.dropCoins(p, Math.ceil((before - p.hp) / RULES.dropPerDamage), by);
  }

  // ---------------- dropped coins ----------------

  private dropSeq = 0;

  /**
   * `n` coins fly out of `p` and land around them. Caused by a player: only that player may pick
   * them up (for a while); otherwise everyone but `p`.
   */
  private dropCoins(p: BoardPlayer, n: number, by: number) {
    n = Math.min(n, p.coins);
    const c = this.host.char(p.id);
    if (n <= 0 || !c) return;
    p.coins -= n;
    this.emit({ k: 'coins', id: p.id, delta: -n });
    const owner = by >= 0 && by !== p.id && this.players.has(by) ? by : -1;
    const ground = c.py - STAND_HEIGHT + 0.02;
    const drops: CoinDrop[] = [];
    const a0 = Math.random() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.6, r = 0.7 + Math.random() * 0.8;
      drops.push({ i: ++this.dropSeq, x: c.px + Math.sin(a) * r, y: ground, z: c.pz + Math.cos(a) * r, from: p.id, owner, free: this.view.round + RULES.dropLockRounds });
    }
    this.view.drops.push(...drops);
    this.emit({ k: 'coinDrop', id: p.id, o: { x: c.px, y: c.py, z: c.pz }, drops });
    this.dirty = true;
  }

  /** every tick on the board: walking (or hopping) over a coin you may take picks it up */
  private pickUpCoins() {
    const v = this.view;
    if (!v.drops.length || v.phase !== 'board') return;
    const keep: CoinDrop[] = [];
    for (const d of v.drops) {
      let taker: BoardPlayer | undefined;
      for (const p of this.players.values()) {
        if (p.id === d.from || (d.owner >= 0 && d.owner !== p.id && v.round < d.free)) continue;
        const c = this.host.char(p.id);
        if (!c || Math.hypot(c.px - d.x, c.pz - d.z) > 1.15 || Math.abs(c.py - STAND_HEIGHT - d.y) > 2) continue;
        taker = p; break;
      }
      if (!taker) { keep.push(d); continue; }
      this.addCoins(taker, 1);
      this.emit({ k: 'coinPick', id: taker.id, i: d.i });
    }
    if (keep.length !== v.drops.length) { v.drops = keep; this.dirty = true; }
  }

  private giveItem(p: BoardPlayer, item: ItemId, from: 'tile' | 'shop' | 'minigame' | 'special') {
    if (p.items.length >= ITEM_RULES.maxItems) { this.emit({ k: 'itemLost', id: p.id, item }); return; }
    p.items.push(item);
    this.emit({ k: 'item', id: p.id, item, from });
  }

  /** Kofferradio: the dial is live, the room hears every station it passes; time up keeps the last one. */
  private *radioDial(p: BoardPlayer): Flow {
    const v = this.view, radio = this.host.radio!;
    const offers = radio.dial();
    const now = radio.current().id;
    v.radio = { offers, cursor: Math.max(0, offers.findIndex((s) => s.id === now)) };
    v.step = 'radio';
    this.pending.radioDone = false;
    this.sync();
    try {
      yield this.waitFor(() => this.pending.radioDone === true, TIMEOUTS.radio, p.id);
      radio.keep();
    } finally {
      v.radio = null;
      v.step = 'roll';
      this.sync();
    }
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
    const eye = { x: c.px, y: c.py + eyeHeight(c), z: c.pz };
    const def = ITEMS[item];
    const range = itemRange(item);
    /** usable in principle, but nothing would happen: tell the player, keep the item */
    const fizzle = () => { this.emit({ k: 'fizzle', id: p.id, item }); this.sync(); };

    let aim: { o: Vec3; d: Vec3 } | null = null;
    if (def.aim === 'ray') {
      const a = use.aim;
      if (!a || !a.o || !a.d || ![a.o.x, a.o.y, a.o.z, a.d.x, a.d.y, a.d.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return;
      const dl = Math.hypot(a.d.x, a.d.y, a.d.z);
      if (dl < 1e-3 || Math.hypot(a.o.x - eye.x, a.o.y - eye.y, a.o.z - eye.z) > 2.5) return;
      aim = { o: { x: a.o.x, y: a.o.y, z: a.o.z }, d: { x: a.d.x / dl, y: a.d.y / dl, z: a.d.z / dl } };
    }
    let tile: BoardNode | undefined;
    if (def.aim === 'tile') {
      tile = typeof use.tile === 'number' ? this.nodes[use.tile] : undefined;
      if (!tile || tile.type === 'graveyard') return;
      if (item === 'trap' && (tile.type === 'start' || this.traps.has(tile.id))) return;
      if (Math.hypot(tile.x - eye.x, tile.y - eye.y, tile.z - eye.z) > range) return;
    }

    // checks that keep the item when it would be wasted
    let target: BoardPlayer | undefined;
    let warpTo = -1;
    if (item === 'medkit' && p.hp >= RULES.maxHp) return fizzle();
    if (item === 'roam' && v.roaming) return fizzle();
    if (item === 'tornado' && this.board.trophyCandidates.filter((t) => t !== v.trophyTile).length === 0) return fizzle();
    if (item === 'shield' && p.shield) return fizzle();
    if (item === 'mgChoice' && v.mgChooser >= 0) return fizzle(); // someone already picks the next one
    if (item === 'radio' && !this.host.radio) return fizzle();
    let rocketPath: number[] = [];
    if (item === 'rocket') {
      rocketPath = shortestPath(this.board, p.tile, v.trophyTile, v.blocked).slice(0, ITEM_RULES.rocket.tiles + 1);
      if (rocketPath.length < 2) return fizzle();
    }
    if (item === 'trophyWarp') {
      warpTo = this.trophyApproach(p.tile);
      if (warpTo < 0) return fizzle();
    }
    if ((item === 'swapper' || item === 'thief') && aim) {
      const r = this.traceShot(p.id, aim.o, aim.d, range);
      target = this.players.get(r.hit);
      if (!target) return fizzle();
      if (item === 'thief' && !target.shield && target.items.length === 0) return fizzle();
      if (item === 'swapper' && !target.shield && target.tile === p.tile) return fizzle();
    }

    p.items.splice(use.slot, 1);
    v.itemUsed = true;
    this.emit({ k: 'itemUse', id: p.id, item });
    this.sync();
    const killed = new Set<BoardPlayer>();
    const hurt = (t: BoardPlayer, dmg: number) => {
      this.damage(t, dmg, p.id);
      if (t.hp <= 0) killed.add(t);
    };
    let pause = 1.2;

    switch (item) {
      case 'doubleDice': v.diceCount = Math.max(v.diceCount, 2); pause = 0.6; break;
      case 'tripleDice': v.diceCount = 3; pause = 0.6; break;
      case 'turbo': v.bonusMoves += ITEM_RULES.turbo.bonus; pause = 0.6; break;
      case 'roam': pause = 0.2; break; // the turn loop switches to free movement
      case 'mgChoice': v.mgChooser = p.id; pause = 0.6; break;
      case 'radio': yield* this.radioDial(p); pause = 0.3; break;
      case 'rocket': yield* this.rocketFlight(p, rocketPath); pause = 0.5; break;
      case 'medkit': {
        const before = p.hp;
        p.hp = Math.min(RULES.maxHp, p.hp + ITEM_RULES.medkit.heal);
        this.emit({ k: 'hp', id: p.id, delta: p.hp - before });
        pause = 0.8;
        break;
      }
      case 'shield': p.shield = true; this.emit({ k: 'shield', id: p.id, on: true }); pause = 0.8; break;
      case 'tornado': {
        const from = v.trophyTile;
        v.trophyTile = this.pickTrophyTile(from);
        this.emit({ k: 'tornado', from, to: v.trophyTile });
        this.emit({ k: 'trophyMoved', tile: v.trophyTile });
        pause = 1.8;
        break;
      }
      case 'trophyWarp': {
        this.emit({ k: 'warp', id: p.id, from: p.tile, to: warpTo });
        this.sync();
        yield { ticks: sec(0.45) };
        p.tile = warpTo;
        this.anchorTo(p.id, warpTo, true);
        pause = 0.9;
        break;
      }
      case 'trap':
        this.traps.set(tile!.id, p.id);
        this.emit({ k: 'trapSet', tile: tile!.id, owner: p.id });
        break;
      case 'grenade': {
        const to = { x: tile!.x, y: tile!.y + 0.1, z: tile!.z };
        const from = { x: eye.x, y: eye.y - 0.15, z: eye.z };
        const arc = throwArc(from, to);
        this.emit({ k: 'throw', id: p.id, item, o: from, to, dur: arc.dur });
        this.sync();
        yield { ticks: sec(arc.dur) };
        const hits: [BoardPlayer, number][] = [];
        for (const t of this.players.values()) {
          const tc = this.host.char(t.id);
          if (!tc) continue;
          const dh = Math.hypot(tc.px - to.x, tc.pz - to.z);
          if (Math.abs(tc.py - to.y) > 3.5) continue;
          const dmg = grenadeDamage(dh);
          if (dmg > 0) hits.push([t, dmg]);
        }
        this.emit({ k: 'blast', item, at: to, radius: ITEM_RULES.grenade.radius, hits: hits.map(([t]) => t.id) });
        for (const [t, dmg] of hits) hurt(t, dmg);
        pause = 1.1;
        break;
      }
      case 'meteor': {
        const m = ITEM_RULES.meteor;
        const tiles = [tile!.id, ...tileNeighbours(this.board, tile!.id)];
        this.emit({ k: 'meteor', id: p.id, tiles, dur: m.fall });
        this.sync();
        yield { ticks: sec(m.fall) };
        tiles.forEach((tid, i) => {
          const n = this.nodes[tid];
          const on = [...this.players.values()].filter((t) => t.tile === tid);
          this.emit({ k: 'blast', item, at: { x: n.x, y: n.y + 0.1, z: n.z }, radius: 2.2, hits: on.map((t) => t.id) });
          for (const t of on) hurt(t, i === 0 ? m.centerDamage : m.ringDamage);
        });
        pause = 1.3;
        break;
      }
      case 'swapper': {
        const t = target!;
        if (t.shield) { this.emit({ k: 'blocked', id: t.id }); break; }
        const ta = t.tile, tb = p.tile;
        p.tile = ta; t.tile = tb;
        this.emit({ k: 'swap', a: p.id, b: t.id, ta, tb });
        this.sync();
        yield { ticks: sec(0.5) };
        this.anchorTo(p.id, p.tile, true);
        this.anchorTo(t.id, t.tile, true);
        pause = 1.0;
        break;
      }
      case 'thief': {
        const t = target!;
        if (t.shield) { this.emit({ k: 'blocked', id: t.id }); break; }
        const [stolen] = t.items.splice(Math.floor(Math.random() * t.items.length), 1);
        p.items.push(stolen); // room guaranteed: the thief itself just left the inventory
        this.emit({ k: 'itemSteal', from: t.id, to: p.id, item: stolen });
        break;
      }
      case 'boomerang': {
        const b = ITEM_RULES.boomerang;
        const o = aim!.o, d = aim!.d;
        const len = this.host.blockedDistance(o, d, range);
        const hits: { id: number; t: number }[] = [];
        for (const id of this.players.keys()) {
          if (id === p.id) continue;
          const tc = this.host.char(id);
          if (!tc) continue;
          const t = rayCharacter(o, d, { x: tc.px, y: tc.py, z: tc.pz }, tc.sneak, CAPSULE_RADIUS + b.width);
          if (t >= 0 && t <= len) hits.push({ id, t });
        }
        hits.sort((x, y) => x.t - y.t);
        this.emit({ k: 'boomerang', id: p.id, o, d, len, hits: hits.map((h) => h.id) });
        this.sync();
        const steal = (first: boolean) => {
          for (const h of hits) {
            const t = this.players.get(h.id)!;
            if (t.shield) { if (first) this.emit({ k: 'blocked', id: t.id }); continue; }
            const amount = Math.min(t.coins, b.steal);
            if (amount <= 0) continue;
            this.emit({ k: 'steal', from: t.id, to: p.id, amount, item: 'boomerang' });
            this.addCoins(t, -amount);
            this.addCoins(p, amount);
          }
          this.sync();
        };
        yield { ticks: sec(0.45) }; // out ...
        steal(true);
        yield { ticks: sec(0.55) }; // ... and back
        steal(false);
        pause = 0.8;
        break;
      }
      case 'shotgun': case 'rifle': case 'magnet': {
        const a = aim!;
        const dirs = item === 'shotgun'
          ? Array.from({ length: ITEM_RULES.shotgun.pellets }, () => coneDir(a.d, ITEM_RULES.shotgun.spreadRad, Math.random))
          : [a.d];
        const rays = dirs.map((d) => this.traceShot(p.id, a.o, d, range));
        this.emit({ k: 'shot', id: p.id, item, o: a.o, rays });
        // apply effects per target
        const hitsBy = new Map<number, { count: number; dist: number; head: boolean }>();
        for (const r of rays) if (r.hit >= 0) {
          const h = hitsBy.get(r.hit) ?? { count: 0, dist: r.len, head: false };
          h.count++; h.dist = Math.min(h.dist, r.len); h.head ||= !!r.hs;
          hitsBy.set(r.hit, h);
        }
        for (const [tid, h] of hitsBy) {
          const t = this.players.get(tid);
          if (!t) continue;
          if (item === 'magnet') {
            if (t.shield) { this.emit({ k: 'blocked', id: t.id }); continue; }
            const amount = Math.min(t.coins, magnetSteal(h.dist));
            if (amount > 0) {
              this.emit({ k: 'steal', from: tid, to: p.id, amount });
              this.addCoins(t, -amount);
              this.addCoins(p, amount);
            }
          } else {
            hurt(t, item === 'shotgun' ? h.count * ITEM_RULES.shotgun.damagePerPellet : h.head ? ITEM_RULES.rifle.headshot : ITEM_RULES.rifle.damage);
          }
        }
        break;
      }
    }
    this.sync();
    yield { ticks: sec(pause) };
    for (const t of killed) yield* this.die(t, p.id);
  }

  /** A tile right before the trophy (one hop away), not the one we stand on; -1 if none. */
  private trophyApproach(from: number): number {
    const t = this.view.trophyTile;
    const preds = this.nodes.filter((n) => usableNext(this.board, n.id, this.view.blocked).includes(t) && n.type !== 'graveyard' && n.id !== from && n.id !== t);
    return preds.length ? preds[Math.floor(Math.random() * preds.length)].id : -1;
  }

  /** One ray: nearest other player in front of the first wall. */
  private traceShot(shooter: number, o: Vec3, d: Vec3, range: number) {
    const wall = this.host.blockedDistance(o, d, range);
    let best = wall, hit = -1;
    for (const id of this.players.keys()) {
      if (id === shooter) continue;
      const c = this.host.char(id);
      if (!c) continue;
      const t = rayCharacter(o, d, { x: c.px, y: c.py, z: c.pz }, c.sneak);
      if (t >= 0 && t < best) { best = t; hit = id; }
    }
    // head hit: the hit point is above the neck
    const hc = hit >= 0 ? this.host.char(hit) : undefined;
    const hs = !!hc && o.y + d.y * best - hc.py > headLine(ITEM_RULES.headY, hc.sneak);
    return hs ? { d, len: best, hit, hs } : { d, len: best, hit };
  }

  /** Death: drops coins (the killer may collect them), respawn on the graveyard with full HP. */
  private *die(p: BoardPlayer, killer = -1): Flow {
    this.emit({ k: 'death', id: p.id });
    if (killer >= 0 && killer !== p.id) this.emit({ k: 'kill', id: p.id, by: killer });
    this.sync();
    yield { ticks: sec(2) }; // death animation (collapse, ghost) before the graveyard
    this.dropCoins(p, RULES.deathCoinLoss, killer); // the killer can go and collect them
    p.hp = RULES.maxHp;
    p.tile = this.board.graveyard;
    this.anchorTo(p.id, p.tile, true);
    this.sync();
    yield { ticks: sec(0.8) };
  }

  /** minigames whose minimum player count the connected players meet */
  private eligibleMinigames() {
    const count = [...this.players.keys()].filter((id) => this.host.isConnected(id)).length;
    const eligible = MINIGAMES.filter((m) => count >= (m.info.minPlayers ?? 1));
    return eligible.length ? eligible : MINIGAMES;
  }

  /** `n` different minigames, preferring ones not played recently. */
  private minigameOptions(n: number): string[] {
    const all = this.eligibleMinigames().map((m) => m.info.id);
    const fresh = shuffle(all.filter((id) => !this.recentMinigames.includes(id)));
    const rest = shuffle(all.filter((id) => !fresh.includes(id)));
    return [...fresh, ...rest].slice(0, Math.min(n, all.length));
  }

  private chosenMinigame = '';

  /**
   * Which minigame comes next: the lobby test pick, else the Spielwahl holder picks one of
   * three, else everyone votes between two (ties and non-voters: random among the best).
   */
  private *selectMinigame(): Flow {
    const v = this.view;
    const forced = v.mgPick ? getMinigame(v.mgPick) : undefined;
    if (forced && this.eligibleMinigames().includes(forced)) { this.chosenMinigame = v.mgPick; return; }
    const chooser = v.mgChooser >= 0 && this.host.isConnected(v.mgChooser) && this.players.has(v.mgChooser) ? v.mgChooser : -1;
    v.mgChooser = -1;
    const voters = () => [...this.players.keys()].filter((id) => this.host.isConnected(id));
    const options = this.minigameOptions(chooser >= 0 ? 3 : 2);
    let pick = options[0];
    if (options.length > 1 && voters().length > 0) {
      const mv = { options, votes: {} as Record<number, number>, chooser };
      v.mgVote = mv;
      v.phase = 'minigame';
      v.step = 'none';
      v.activeId = -1;
      this.sync();
      try {
        yield {
          ticks: sec(chooser >= 0 ? TIMEOUTS.mgChoice : TIMEOUTS.mgVote),
          until: () => chooser >= 0 ? mv.votes[chooser] !== undefined : voters().every((id) => mv.votes[id] !== undefined),
        };
        yield { ticks: sec(0.4) }; // the last click registers visibly
        const counts = options.map((_, i) => Object.values(mv.votes).filter((c) => c === i).length);
        const best = Math.max(...counts);
        const top = options.map((_, i) => i).filter((i) => counts[i] === best);
        const index = chooser >= 0 && mv.votes[chooser] === undefined
          ? Math.floor(Math.random() * options.length)
          : top[Math.floor(Math.random() * top.length)];
        pick = options[index];
        this.emit({ k: 'mgChosen', id: pick, index, by: chooser });
        this.sync();
        yield { ticks: sec(1.6) }; // show the winner
      } finally {
        v.mgVote = null;
      }
    }
    const all = MINIGAMES.length;
    this.recentMinigames = [...this.recentMinigames, pick].slice(-Math.floor(all / 2));
    this.chosenMinigame = pick;
  }

  /** Vote / pick -> intro card -> play in the sky arena -> results; rewards and next turn order from the ranking. */
  private *minigame(): Flow {
    const v = this.view;
    yield* this.selectMinigame();
    const def = getMinigame(this.chosenMinigame)!;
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
      sendEventsTo: (id, e) => host.sendTo?.(id, { t: 'mgEv', e, p: true }),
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
        const last = ranking.length > 1 && group === ranking[ranking.length - 1];
        const reward = last ? 0 : RULES.minigameRewards[place] ?? 0;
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
