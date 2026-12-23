import { TICK_DT } from '@party/shared/constants.ts';
import type { InputFrame } from '@party/shared/input.ts';
import { rayCharacter, type Vec3 } from '@party/shared/items.ts';
import { MODE_FREE, MODE_SCRIPTED, MODE_SPECTATE, MODE_VEHICLE, MOVE, type CharState } from '@party/shared/movement.ts';
import type { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { seeded, type ArenaDef, type MinigameDef, type MinigameMeta } from '@party/shared/minigames/types.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

export interface RunnerHost {
  char(id: number): CharState | undefined;
  syncChar(id: number): void;
  isConnected(id: number): boolean;
  blockedDistance(o: Vec3, d: Vec3, maxDist: number): number;
  addArena(def: ArenaDef): ArenaColliders;
  /** custom view state / events for clients */
  sendState(s: unknown): void;
  sendEvents(e: unknown[]): void;
  /** events for one player only */
  sendEventsTo(id: number, e: unknown[]): void;
}

/**
 * Runs one minigame: owns the arena colliders, the generic bookkeeping (scores,
 * eliminations, switched-off objects) and the context handed to the minigame logic.
 */
export class MinigameRunner {
  readonly def: MinigameDef;
  readonly arena: ArenaDef;
  readonly meta: MinigameMeta;
  private srv: MinigameServer;
  private host: RunnerHost;
  private colliders: ArenaColliders;
  private ctx: MinigameContext;
  private time = 0;
  private prev = new Map<number, InputFrame>();
  private state: unknown = undefined;
  private stateDirty = false;
  private events: unknown[] = [];
  private kinematic: number[];
  /** set when scores/out/off/status changed (the game re-sends its view, throttled) */
  metaDirty = false;
  private ticks = 0;

  constructor(def: MinigameDef, srv: MinigameServer, seed: number, players: number[], host: RunnerHost) {
    this.def = def;
    this.srv = srv;
    this.host = host;
    this.arena = def.buildArena(seed);
    this.colliders = host.addArena(this.arena);
    this.kinematic = this.arena.objects.map((o, i) => (o.kinematic ? i : -1)).filter((i) => i >= 0);
    this.meta = {
      id: def.info.id, seed, stage: 'intro', playTick: 0, timeLeftMs: 0, participants: [...players],
      scores: Object.fromEntries(players.map((id) => [id, 0])), out: [], off: [], ranking: [], status: '',
    };
    const rnd = seeded(seed ^ 0x9e3779b9);
    const self = this;
    const m = this.meta;
    this.ctx = {
      players: m.participants,
      arena: this.arena,
      get time() { return self.time; },
      viewTime: (f) => f.viewTick === undefined ? self.time : (f.viewTick - m.playTick) / 60,
      rnd,
      char: (id) => host.char(id),
      isOut: (id) => m.out.includes(id),
      alive: () => m.participants.filter((id) => !m.out.includes(id)),
      addScore: (id, d) => { m.scores[id] = (m.scores[id] ?? 0) + d; this.metaDirty = true; },
      setScore: (id, v) => { if (m.scores[id] !== v) { m.scores[id] = v; this.metaDirty = true; } },
      score: (id) => m.scores[id] ?? 0,
      eliminate: (id) => this.eliminate(id),
      setStatus: (t) => { if (m.status !== t) { m.status = t; this.metaDirty = true; } },
      setObject: (i, on) => {
        const isOff = m.off.includes(i);
        if (on && isOff) m.off = m.off.filter((x) => x !== i);
        else if (!on && !isOff) m.off.push(i);
        else return;
        this.colliders.setOff(m.off);
        this.metaDirty = true;
      },
      isObjectOn: (i) => !m.off.includes(i),
      teleport: (id, p, yaw) => this.teleport(id, p, yaw),
      sync: (id) => host.syncChar(id),
      knockback: (id, vx, vy, vz, stun = 0.5) => {
        const c = host.char(id);
        if (!c) return;
        c.vx += vx; c.vy = Math.max(c.vy, 0) + vy; c.vz += vz;
        c.kb = Math.max(c.kb, stun);
        c.grounded = false;
      },
      vehicle: (id, kind, heading) => {
        const c = host.char(id);
        if (!c || m.out.includes(id)) return;
        c.vc = kind;
        c.bt = 0; c.jumpBuffer = 0;
        if (kind) { c.mode = MODE_VEHICLE; c.hd = heading ?? c.yaw; c.vx = c.vz = 0; }
        else if (c.mode === MODE_VEHICLE) c.mode = MODE_FREE;
      },
      boost: (id, seconds) => {
        const c = host.char(id);
        if (c && c.mode === MODE_VEHICLE) c.bt = Math.max(c.bt, seconds);
      },
      raycastPlayers: (o, d, maxDist, exclude) => {
        let best = host.blockedDistance(o, d, maxDist), hit = -1;
        for (const id of m.participants) {
          if (id === exclude || m.out.includes(id)) continue;
          const c = host.char(id);
          if (!c) continue;
          const t = rayCharacter(o, d, { x: c.px, y: c.py, z: c.pz }, c.sneak);
          if (t >= 0 && t < best) { best = t; hit = id; }
        }
        return hit >= 0 ? { id: hit, dist: best } : null;
      },
      blockedDistance: (o, d, maxDist) => host.blockedDistance(o, d, maxDist),
      setState: (s) => { this.state = s; this.stateDirty = true; },
      emit: (e) => { this.events.push(e); },
      emitTo: (id, e) => { this.host.sendEventsTo(id, [e]); },
    };
    this.applyAnimation(0);
  }

  private teleport(id: number, p: Vec3, yaw?: number) {
    const c = this.host.char(id);
    if (!c) return;
    c.px = p.x; c.py = p.y; c.pz = p.z;
    c.vx = c.vy = c.vz = 0;
    c.grounded = false; c.kb = 0;
    if (yaw !== undefined) { c.yaw = yaw; c.hd = yaw; }
    this.host.syncChar(id);
  }

  private eliminate(id: number) {
    const m = this.meta;
    if (m.out.includes(id) || !m.participants.includes(id)) return;
    m.out.push(id);
    this.metaDirty = true;
    this.events.push({ k: 'out', id });
    this.teleport(id, this.arena.spectator);
    // out players watch as invisible free-flying spectators (can't walk onto the field)
    const c = this.host.char(id);
    if (c) { c.mode = MODE_SPECTATE; c.vc = 0; c.bt = 0; }
  }

  /** Intro: everyone on their spawn, frozen, falling into the void respawns into the arena. */
  placePlayers() {
    const a = this.arena;
    this.meta.participants.forEach((id, i) => {
      const c = this.host.char(id);
      if (!c) return;
      const s = a.spawns[i % a.spawns.length];
      const center = a.spawns.reduce((acc, p) => ({ x: acc.x + p.x / a.spawns.length, z: acc.z + p.z / a.spawns.length }), { x: 0, z: 0 });
      const yaw = a.spawnYaw ?? Math.atan2(center.x - s.x, center.z - s.z);
      c.mode = MODE_SCRIPTED;
      c.ky = a.killY;
      this.teleport(id, s, yaw);
    });
  }

  start(playTick: number) {
    this.meta.stage = 'play';
    this.meta.playTick = playTick;
    for (const id of this.meta.participants) {
      const c = this.host.char(id);
      if (c) { c.mode = MODE_FREE; c.vc = 0; }
      // disconnected players can't play: they count as out from the start
      if (!this.host.isConnected(id)) this.eliminate(id);
    }
    this.srv.start(this.ctx);
    this.metaDirty = true;
  }

  private applyAnimation(t: number) {
    if (!this.kinematic.length || !this.def.animate) return;
    this.def.animate(this.arena, t, (i, x, y, z, yaw) => this.colliders.move(i, x, y, z, yaw));
    this.colliders.refresh();
  }

  tick() {
    this.time += TICK_DT;
    this.ticks++;
    this.applyAnimation(this.time);
    this.srv.tick(this.ctx, TICK_DT);
    // a player who disconnects mid-game is out
    for (const id of this.ctx.alive()) if (!this.host.isConnected(id)) this.eliminate(id);
    this.flush();
  }

  /** send custom state (throttled to ~10 Hz) and events (immediately) */
  flush(force = false) {
    if (this.stateDirty && (force || this.ticks % 6 === 0)) { this.host.sendState(this.state); this.stateDirty = false; }
    if (this.events.length) { this.host.sendEvents(this.events); this.events = []; }
  }

  input(id: number, f: InputFrame) {
    if (this.meta.stage !== 'play' || this.meta.out.includes(id)) { this.prev.set(id, f); return; }
    this.srv.input?.(this.ctx, id, f, this.prev.get(id));
    this.prev.set(id, f);
  }

  /** a custom message from a player's view (ctx.send on the client) */
  message(id: number, d: unknown) {
    if (this.meta.stage !== 'play' || !this.meta.participants.includes(id)) return;
    this.srv.message?.(this.ctx, id, d);
  }

  /** A participant fell into the void. Returns true if handled (always, for participants). */
  fell(id: number): boolean {
    if (!this.meta.participants.includes(id)) return false;
    if (this.meta.stage !== 'play' || this.meta.out.includes(id)) {
      // intro, or a spectator slipped off the balcony: just put them back
      this.teleport(id, this.meta.out.includes(id) ? this.arena.spectator : this.arena.spawns[0]);
      return true;
    }
    const to = this.srv.fell ? this.srv.fell(this.ctx, id) : null;
    if (to) this.teleport(id, to);
    else this.eliminate(id);
    return true;
  }

  get playTime() { return this.time; }

  done(): boolean {
    if (this.time >= this.def.info.duration) return true;
    if (this.srv.done) return this.srv.done(this.ctx);
    if (this.srv.rankingMode === 'survival') return this.ctx.alive().length <= (this.meta.participants.length > 1 ? 1 : 0);
    return false;
  }

  ranking(): number[][] {
    const m = this.meta;
    if (this.srv.rankingMode === 'custom' && this.srv.ranking) return this.srv.ranking(this.ctx);
    const group = (ids: number[], key: (id: number) => number) => {
      const sorted = [...ids].sort((a, b) => key(b) - key(a));
      const out: number[][] = [];
      for (const id of sorted) {
        const last = out[out.length - 1];
        if (last && key(last[0]) === key(id)) last.push(id); else out.push([id]);
      }
      return out;
    };
    if (this.srv.rankingMode === 'score') return group(m.participants, (id) => m.scores[id] ?? 0);
    // survival: alive first (tied, unless scores break the tie), then reverse elimination order
    const alive = this.ctx.alive();
    const res = alive.length ? group(alive, (id) => m.scores[id] ?? 0) : [];
    for (let i = m.out.length - 1; i >= 0; i--) res.push([m.out[i]]);
    return res;
  }

  dispose() {
    this.colliders.dispose();
    for (const id of this.meta.participants) {
      const c = this.host.char(id);
      if (c) { c.ky = MOVE.killY; c.kb = 0; c.vc = 0; c.bt = 0; if (c.mode === MODE_VEHICLE) c.mode = MODE_SCRIPTED; }
    }
  }
}
