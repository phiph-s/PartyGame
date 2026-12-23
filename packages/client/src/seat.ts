import { setHint } from './glyphs.ts';
import { Vector3, type Scene } from '@babylonjs/core';
import RAPIER from '@dimforge/rapier3d-compat';
import { TILE_RADIUS } from '@party/shared/board.ts';
import { TICK_DT } from '@party/shared/constants.ts';
import type { AvatarEditor } from './avatar-editor.ts';
import { makeThrow, RULES, type GameView } from '@party/shared/game.ts';
import { quantizeInput } from '@party/shared/input.ts';
import { grenadeDamage, itemRange, ITEMS, ITEM_RULES, magnetSteal, rayCharacter, tileNeighbours, type ItemId, type Vec3 } from '@party/shared/items.ts';
import { levelSpawn, type Level } from '@party/shared/level.ts';
import { MAPS } from '@party/shared/maps/index.ts';
import { MINIGAMES } from '@party/shared/minigames/index.ts';
import { MODE_SCRIPTED, MODE_SPECTATE, MODE_VEHICLE, VEH_CYCLE, VEH_TANK } from '@party/shared/movement.ts';
import type { PlayerInfo, Snapshot } from '@party/shared/protocol.ts';
import { lerpAngle } from '@party/shared/spring.ts';
import type { Audio } from './audio.ts';
import type { Footsteps } from './footsteps.ts';
import { GameUI } from './gameui.ts';
import { noEdges, type Edges, type InputSource, type PadInput, type VirtualInput } from './input.ts';
import type { MinigameHost, SeatLink } from './minigames/host.ts';
import type { CameraInput, CameraPose } from './minigames/types.ts';
import { Net, type NetHandlers } from './net.ts';
import { LocalPlayer } from './prediction.ts';
import type { RemoteView } from './remotes.ts';
import { FirstPersonRig } from './rig.ts';
import type { DiceRoller } from './world/dice.ts';
import type { buildEnvironment } from './world/environment.ts';

/*
 * One local player ("seat"). With split-screen there are up to four in one tab, each with its own
 * connection, prediction, camera + viewmodel, HUD container and input source. Everything shared
 * (scene, world view, remotes, dice, effects, minigame host) lives in main and is reached via SeatWorld.
 * Seat index 0 is the primary seat: it owns keyboard + mouse and audio (and the hooks of minigame views
 * that are not split-screen ready, see MinigameView.seat).
 */

type Env = ReturnType<typeof buildEnvironment>;

/** Shared things a seat reads / drives (provided by main). */
export interface SeatWorld {
  scene: Scene;
  world: RAPIER.World;
  audio: Audio;
  dice: DiceRoller;
  footsteps: Footsteps;
  minigames: MinigameHost;
  readonly env: Env;
  readonly game: GameView | null;
  readonly level: Level;
  readonly views: Map<number, RemoteView>;
  readonly canvas: HTMLCanvasElement;
  /** estimated current server tick, shared with remote interpolation */
  serverTick(): number;
  posOf(id: number): Vec3 | undefined;
  /** the die was thrown locally by `id` (shared dice owner for the reveal) */
  setDieOwner(id: number): void;
}

/** What a seat aims at with an armed item (shared world highlights; main shows the active seat's). */
export interface AimVisual {
  target: number;
  tile: number;
  arcFrom: Vec3 | null;
  arcTo: Vec3 | null;
  dangerTiles: number[];
  dangerArea: { at: Vec3; radius: number } | null;
}

export const NO_AIM: AimVisual = { target: -1, tile: -1, arcFrom: null, arcTo: null, dangerTiles: [], dangerArea: null };

const aimRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

export class Seat {
  /** slot: 0 = primary; fixes the session key and the camera layers */
  readonly index: number;
  readonly net: Net;
  readonly rig: FirstPersonRig;
  readonly ui: GameUI;
  readonly root: HTMLElement;
  input: InputSource;
  /** lobby character editor (set by main); while it has the input, the player stands still */
  editor: AvatarEditor | null = null;
  private frozen = false;
  /** gamepad of an extra seat (leave = hold Back + Start) */
  readonly pad: PadInput | null;
  /** test script (?free), merged into `input` */
  readonly script: VirtualInput | null;
  private w: SeatWorld;

  me: LocalPlayer | null = null;
  myId = -1;
  seq = 0;
  yaw = 0;
  pitch = 0;
  acc = 0;
  readonly renderPos = { x: 0, y: 0, z: 0 };
  /** camera is not first person this frame (minigame camera / vehicle): draw our own figure */
  thirdPerson = false;
  camCrosshair = false;
  /** a minigame view showed its own gun this frame (hide the rig's right hand) */
  mgGunInHand = false;
  /** split-screen layout active (more than one seat on screen) */
  split = false;
  /** look delta of this frame (after zoom scaling) */
  look = { yaw: 0, pitch: 0 };
  private ownWasGrounded = true;
  deadUntil = 0;
  // board turn (client side: choosing + aiming; the server resolves)
  armed = -1;
  shopSel = 0;
  /** where I turned the Kofferradio to (-1 = not turning) */
  dialSel = -1;
  /** cursor in the minigame vote (controller: D-pad left/right moves it, A / X / RT confirms) */
  voteSel = 0;
  private voteKey = '';
  aimTarget = -1;
  aimTile = -1;
  localThrow = false;
  lastAimSent = '';
  lastStep = '';
  lastForkSel = -1;
  private chaseHd = 0;
  private chaseOn = false;
  private camTarget = new Vector3();
  private cooldownNow = 0;
  private cooldownSet = false;
  private cooldownWas = 0;
  // DOM (inside this seat's HUD container)
  private hurtEl: HTMLElement;
  private hitEl: HTMLElement;
  private deadEl: HTMLElement;
  private cooldownEl: HTMLElement;
  readonly crosshair: HTMLElement;
  private scopeEl: HTMLElement;

  constructor(opts: { index: number; root: HTMLElement; rig: FirstPersonRig; input: InputSource; pad?: PadInput | null; script?: VirtualInput | null; world: SeatWorld; net: NetHandlers }) {
    this.index = opts.index;
    this.root = opts.root;
    this.rig = opts.rig;
    this.input = opts.input;
    this.pad = opts.pad ?? null;
    this.script = opts.script ?? null;
    this.w = opts.world;
    this.ui = new GameUI(this.root);
    this.net = new Net(opts.net);
    const q = (id: string) => this.root.querySelector<HTMLElement>(`#${id}`)!;
    const spec = this.root.querySelector<HTMLElement>('#spectate');
    if (spec) setHint(spec, spec.textContent ?? '');
    this.hurtEl = q('hurt');
    this.hitEl = q('hitmarker');
    this.deadEl = q('dead');
    this.cooldownEl = q('cooldown');
    this.crosshair = q('crosshair');
    this.scopeEl = q('scope');
    const seat = this, w = this.w;
    this.link = {
      index: this.index,
      get myId() { return seat.myId; },
      hudRoot: this.root,
      camera: this.rig.camera,
      eye: () => ({ pos: seat.rig.camera.position, dir: seat.lookDir() }),
      name: (id) => seat.ui.name(id),
      color: (id) => seat.ui.color(id),
      hitmarker: (head) => seat.showHitmarker(head),
      rumble: (strong, weak, ms) => seat.rumble(strong, weak, ms),
      cooldown: (r) => seat.setCooldown(r),
      aiming: () => seat.input.aimHeld(),
      fireHeld: () => seat.input.fireHeld(),
      gunInHand: () => { seat.mgGunInHand = true; },
      send: (d) => seat.net.sendGame({ a: 'mgMsg', d }),
      hotbar: (slots, active = -1) => { seat.ui.mgHotbar = slots ? { slots, active } : null; },
      view: () => {
        const vp = seat.rig.camera.viewport, cw = w.canvas.clientWidth * vp.width, ch = w.canvas.clientHeight * vp.height;
        return { w: cw, h: ch, aspect: ch > 0 ? cw / ch : 16 / 9, fovScale: seat.rig.fovScale, vmX: seat.rig.vmX, vmY: seat.rig.vmY };
      },
    };
  }

  /** what the minigame host needs from this seat (per-seat minigame views) */
  readonly link: SeatLink;

  get primary() { return this.index === 0; }

  lookDir(): Vec3 {
    return { x: Math.sin(this.yaw) * Math.cos(this.pitch), y: -Math.sin(this.pitch), z: Math.cos(this.yaw) * Math.cos(this.pitch) };
  }

  private myItems(): ItemId[] { return this.w.game?.players.find((p) => p.id === this.myId)?.items ?? []; }

  // ---- connection ----

  welcome(id: number, players: PlayerInfo[]) {
    const w = this.w;
    if (!this.me || this.me.id !== id) {
      this.me?.dispose(w.world);
      this.me = new LocalPlayer(w.world, id, (i) => levelSpawn(w.level, i));
    }
    this.me.initialized = false; // take the server state on the next snapshot
    this.myId = id;
    this.seq = 0;
    this.ui.setRoster(players, id);
  }

  private handColor = '';
  /** first-person hands in the color others see us in */
  setHandColor(hex: string) {
    if (hex === this.handColor) return;
    this.handColor = hex;
    this.rig.setColor(hex);
  }

  private lastKb = 0;

  /** reconcile our own player from a snapshot (all connections get identical ones) */
  reconcile(s: Snapshot) {
    if (!this.me) return;
    const mine = s.players.find((p) => p.id === this.myId);
    if (!mine) return;
    const first = !this.me.initialized;
    // knocked back by the server (punch, sumo bump, boulder, oil): a thump the size of the knock
    if (!first && mine.state.kb > this.lastKb + 0.05) {
      const k = Math.min(1, Math.hypot(mine.state.vx, mine.state.vz) / 18 + 0.25);
      this.rumble(k, k * 0.6, 140 + mine.state.kb * 200);
    }
    this.lastKb = mine.state.kb;
    this.me.reconcile(mine);
    if (first) { this.yaw = mine.state.yaw; this.pitch = mine.state.pitch; this.acc = 0; }
  }

  /** forget the room (leaving / closing this seat) */
  reset() {
    this.me?.dispose(this.w.world);
    this.me = null;
    this.myId = -1;
    this.seq = 0;
    this.acc = 0;
    this.armed = -1;
    this.localThrow = false;
    this.lastAimSent = '';
    this.deadUntil = 0;
    this.setDeadOverlay(false);
    this.ui.reset();
  }

  // ---- HUD feedback ----

  /** grey screen + red vignette + text while we are dead / just got eliminated */
  setDeadOverlay(on: boolean, title = '', sub = '') {
    this.deadEl.hidden = !on;
    // full screen: grey the whole canvas (as always); split-screen: only this seat's part
    this.root.classList.toggle('dead', on && this.split);
    if (!this.split || !on) this.w.canvas.classList.toggle('dead', on && !this.split);
    if (on) { this.deadEl.querySelector('h2')!.textContent = title; this.deadEl.querySelector('p')!.textContent = sub; }
  }

  /**
   * Controller vibration for this player: `strong` = heavy low motor, `weak` = light buzz (0..1).
   * Default weak = a bit less than strong; default length scales with the strength.
   */
  rumble(strong: number, weak = strong * 0.6, ms = 90 + strong * 260) {
    if (strong <= 0 && weak <= 0) return;
    this.input.rumble(strong, weak, ms);
  }

  /** X around the crosshair when our shot hits; red and bigger for head hits */
  showHitmarker(head = false) {
    this.rumble(head ? 0.35 : 0.12, head ? 0.6 : 0.35, head ? 110 : 60);
    const el = this.hitEl;
    el.className = '';
    void el.offsetWidth; // restart the animation
    el.className = head ? 'show head' : 'show';
  }

  hurtFlash(strength: number) {
    this.rumble(Math.min(1, 0.3 + strength * 0.6), Math.min(1, 0.2 + strength * 0.4));
    const el = this.hurtEl;
    el.style.transition = 'none';
    el.style.opacity = String(Math.min(1, 0.35 + strength * 0.4));
    requestAnimationFrame(() => { el.style.transition = 'opacity 0.6s ease-out'; el.style.opacity = '0'; });
  }

  setCooldown(r: number) { this.cooldownNow = r; this.cooldownSet = true; }

  /** cooldown ring around the crosshair (set by minigames each frame) */
  private applyCooldown() {
    const el = this.cooldownEl, show = this.cooldownSet;
    if (el.hidden === show) el.hidden = !show;
    if (show) {
      el.style.setProperty('--p', String(this.cooldownNow));
      el.classList.toggle('cooling', this.cooldownNow > 0);
      // flash when it becomes ready again
      if (this.cooldownWas > 0 && this.cooldownNow <= 0) { el.classList.remove('ready'); void el.offsetWidth; el.classList.add('ready'); }
    }
    this.cooldownWas = show ? this.cooldownNow : 0;
    this.cooldownSet = false;
  }

  /** died (board): fall-over camera + overlay */
  died() { this.rumble(1, 0.7, 600); this.rig.die(); this.setDeadOverlay(true, '💀 Besiegt!', 'Auf zum Friedhof …'); this.deadUntil = performance.now() + 2300; }
  /** eliminated in a minigame */
  eliminated() { this.rumble(0.8, 0.5, 450); this.setDeadOverlay(true, '❌ Ausgeschieden', 'Du schaust jetzt zu'); this.deadUntil = performance.now() + 1800; }

  // ---- per frame ----

  /** look + edges for this frame; returns the edges */
  readInput(dt: number): Edges {
    this.frozen = this.editor?.update(dt) ?? false;
    const look = this.input.consumeLook(dt);
    if (this.frozen) look.yaw = look.pitch = 0;
    // zoomed in (aiming / scope): turn slower so the crosshair moves the same on screen
    const ls = this.rig.lookScale;
    look.yaw *= ls; look.pitch *= ls;
    this.yaw += look.yaw;
    this.pitch = Math.max(-1.54, Math.min(1.54, this.pitch + look.pitch));
    this.look = look;
    const edges = this.input.consumeEdges();
    return this.frozen ? noEdges() : edges;
  }

  /** prediction ticks, render position, first-person rig, camera (minigame / vehicle) */
  simulate(dt: number, opts: { ceremony: boolean; menu: boolean; onTick?: (buttons: number) => void }) {
    const me = this.me, w = this.w;
    if (!me?.initialized) return;
    const look = this.look;
    this.acc += dt;
    let n = 0;
    // a minigame may aim for us (top-down cursor): override the yaw that goes into the input
    const aimYaw = w.minigames.aimYaw(this.index, { pos: this.renderPos, state: me.state, yaw: this.yaw, pitch: this.pitch, dt, dYaw: look.yaw, dPitch: look.pitch });
    while (this.acc >= TICK_DT && n++ < 8) {
      let tick = this.input.sampleTick(); // always drained: queued presses must not fire later
      if (this.frozen) tick = { moveX: 0, moveY: 0, buttons: 0 };
      const f = quantizeInput({ seq: ++this.seq, ...tick, yaw: aimYaw ?? this.yaw, pitch: this.pitch, viewTick: Math.round(w.serverTick()) });
      opts.onTick?.(f.buttons);
      const wasGrounded = me.state.grounded, vy = me.state.vy, hv = Math.hypot(me.state.vx, me.state.vz);
      me.tick(f);
      this.net.sendInput(f);
      if (me.state.mode !== MODE_SCRIPTED) {
        // free movement stays silent on purpose; hop/land sounds are for board moves only
        if (!wasGrounded && me.state.grounded) {
          this.rig.land(vy);
          if (vy < -11) this.rumble(Math.min(0.8, (-vy - 11) / 22), 0.15, 110);
        }
        // vehicles: a crash (big speed loss in one tick) thumps the controller
        if (me.state.mode === MODE_VEHICLE) {
          const lost = hv - Math.hypot(me.state.vx, me.state.vz);
          if (lost > 2.5) this.rumble(Math.min(1, lost / 12), Math.min(0.8, lost / 16), 120 + lost * 12);
        }
        if (wasGrounded && !me.state.grounded && me.state.vy > 0) this.rig.jump();
      }
      this.acc -= TICK_DT;
    }
    if (n >= 8) this.acc = 0; // hitch: don't try to catch up forever
    const rp = this.renderPos;
    me.renderPos(this.acc / TICK_DT, dt, rp);

    // Board hops are server-driven: follow our own interpolated server position instead.
    const own = w.views.get(this.myId);
    if (me.state.mode === MODE_SCRIPTED && own) {
      rp.x = own.x; rp.y = own.y; rp.z = own.z;
      if (own.grounded && !this.ownWasGrounded) { this.rig.land(-6); this.rumble(0.1, 0.08, 45); if (this.primary) w.audio.play('land', { gain: 0.5 }); }
      if (!own.grounded && this.ownWasGrounded && this.primary) w.audio.play('hop', { gain: 0.6 });
      this.ownWasGrounded = own.grounded;
    } else this.ownWasGrounded = true;
    this.rig.update(dt, rp, me.state, this.yaw, this.pitch, look);
    // minigame / vehicle camera instead of first person
    const camIn: CameraInput = { pos: rp, state: me.state, yaw: this.yaw, pitch: this.pitch, dt, dYaw: look.yaw, dPitch: look.pitch };
    let pose = w.minigames.camera(this.index, camIn);
    if (pose === undefined) pose = this.vehicleCamera(camIn);
    this.thirdPerson = !!pose && !opts.ceremony && !opts.menu;
    this.camCrosshair = !!pose?.crosshair;
    if (pose && this.thirdPerson) {
      const cam = this.rig.camera;
      cam.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
      cam.setTarget(this.camTarget.set(pose.target.x, pose.target.y, pose.target.z));
      if (pose.fov && pose.fitV) {
        // same vertical extent as on a 16:9 screen (never narrower than asked)
        const a = this.link.view().aspect;
        cam.fov = Math.min(2.8, Math.max(pose.fov, 2 * Math.atan(Math.tan(pose.fov / 2) / (16 / 9) * a)));
      } else if (pose.fov) cam.fov = this.rig.fovScale === 1 ? pose.fov : Math.min(2.5, pose.fov * this.rig.fovScale);
    }
    // own footsteps (non-positional) only for the primary seat: it owns the audio listener
    if (this.primary) w.footsteps.update(this.myId, rp, me.state, dt, true);
  }

  /** default camera in a vehicle: chase cam behind karts and cycles, top-down above tanks */
  private vehicleCamera(me: CameraInput): CameraPose | null {
    const s = me.state;
    if (s.mode !== MODE_VEHICLE || !s.vc) { this.chaseOn = false; return null; }
    const p = me.pos;
    if (s.vc === VEH_TANK) return { pos: { x: p.x, y: p.y + 24, z: p.z - 10 }, target: p, fov: 1.1, fitV: true };
    if (!this.chaseOn) { this.chaseHd = s.hd; this.chaseOn = true; }
    this.chaseHd = lerpAngle(this.chaseHd, s.hd, 1 - Math.exp(-7 * me.dt));
    const sn = Math.sin(this.chaseHd), cs = Math.cos(this.chaseHd);
    const back = s.vc === VEH_CYCLE ? 5.5 : 4.8, boostFov = s.bt > 0 ? 0.18 : 0;
    return {
      pos: { x: p.x - sn * back, y: p.y + 2.1, z: p.z - cs * back },
      target: { x: p.x + sn * 4, y: p.y + 0.5, z: p.z + cs * 4 },
      fov: 1.7 + boostFov,
    };
  }

  /** Which fork arrow this player is looking at (index into choices), or -1. */
  forkSelection(g: GameView): number {
    if (g.step !== 'choosePath' || g.activeId !== this.myId) return -1;
    const p = g.players.find((x) => x.id === this.myId);
    return p ? this.w.env.board.pickChoice(p.tile, g.choices, this.yaw) : -1;
  }

  /** Turn button presses into game actions depending on the current phase/step. */
  handleActions(e: Edges) {
    const g = this.w.game, net = this.net, audio = this.w.audio, myId = this.myId;
    if (!g) return;
    const host = g.hostId === myId;
    if (g.phase === 'lobby' && host) {
      if (e.start) net.sendGame({ a: 'start' });
      if (e.option) {
        const opts = RULES.roundsOptions;
        net.sendGame({ a: 'rounds', rounds: opts[(opts.indexOf(g.rounds as never) + 1) % opts.length] });
      }
    }
    if (g.phase === 'end' && host && e.start) net.sendGame({ a: 'toLobby' });
    if (g.phase === 'lobby' && host) {
      if (e.mgNext) {
        const ids = ['', ...MINIGAMES.map((m) => m.info.id)];
        net.sendGame({ a: 'mgPick', id: ids[(ids.indexOf(g.mgPick) + 1) % ids.length] });
        audio.play('click');
      }
      if (e.mgOnly) { net.sendGame({ a: 'mgOnly', on: !g.mgOnly }); audio.play('click'); }
      if (e.mapNext) {
        const ids = MAPS.map((m) => m.id);
        net.sendGame({ a: 'map', id: ids[(ids.indexOf(g.mapId) + 1) % ids.length] });
        audio.play('click');
      }
    }
    // minigame vote / Spielwahl: keys 1-4 or D-pad pick an option
    const mv = g.mgVote;
    let voteUsed = false;
    if (mv && (mv.chooser >= 0 ? mv.chooser === myId : g.players.some((p) => p.id === myId))) {
      const n = mv.options.length, key = mv.options.join(',');
      if (key !== this.voteKey) { this.voteKey = key; this.voteSel = mv.votes[myId] ?? 0; }
      const vote = (i: number) => { if (mv.votes[myId] !== i) { net.sendGame({ a: 'mgVote', choice: i }); audio.play('select'); } };
      // keys 1-4 vote directly; the D-pad only moves the cursor, A confirms it
      if (e.slot >= 0 && e.slot < n && !e.slotPad) { this.voteSel = e.slot; vote(e.slot); voteUsed = true; }
      if (e.nav && e.slotPad && n) { this.voteSel = (this.voteSel + e.nav + n) % n; audio.play('click'); voteUsed = true; }
      else if (e.slotPad) voteUsed = true; // D-pad up/down: no direct pick
      if (e.confirm) { vote(this.voteSel); voteUsed = true; }
    } else if (!mv) this.voteKey = '';
    // minigame view hooks (instant feedback; the server gets the buttons through the input stream).
    // The host routes them to this seat's SeatView (or, for views that aren't split-screen ready, seat 0 only)
    if (g.phase === 'minigame') {
      const mg = this.w.minigames, i = this.index;
      const guns = mg.reloads;
      // pad X is also reload: next to a turret it only uses the turret
      const used = e.use && mg.action(i, 'use');
      if (e.reload && guns && !used) mg.action(i, 'reload');
      if (e.action && !voteUsed && !used && !(guns && e.padXOnly)) mg.action(i, 'fire');
      if (e.back) mg.action(i, 'alt');
      if (e.slot >= 0 && !g.mgVote) mg.action(i, 'slot', e.slot);
      if (e.wheel) mg.action(i, 'cycle', e.wheel);
      if (e.cancel) mg.action(i, 'cycle', 1);
    }
    if (e.vote && (g.phase === 'board' || g.phase === 'minigame') && !g.vote?.yes.includes(myId)) {
      net.sendGame({ a: 'vote' });
      audio.play('select');
    }
    if (g.phase === 'board' && g.activeId === myId) {
      if (voteUsed) return;
      if (g.step === 'roll' && !this.localThrow && this.handleItemInput(g, e)) return;
      if (g.step === 'roll' && g.roaming) {
        // Streifzug: no rolling out here; Q / B (or right click) walks back to the tile
        if (e.cancel || e.back) { net.sendGame({ a: 'roamEnd' }); audio.play('click'); }
        return;
      }
      if (g.step === 'roll' && e.action && !this.localThrow) {
        // Throw immediately for zero-latency feel; the server's values relabel the dice when they arrive.
        const c = this.rig.camera.position;
        const thrs = Array.from({ length: g.diceCount }, (_, i) => {
          const side = g.diceCount > 1 ? (i - (g.diceCount - 1) / 2) * 0.28 / Math.max(1, g.diceCount - 1) * (g.diceCount > 2 ? 1.6 : 1) : 0;
          return makeThrow({ x: c.x, y: c.y, z: c.z }, this.yaw + side, this.pitch, Math.random);
        });
        this.localThrow = true;
        this.w.setDieOwner(myId);
        this.w.dice.throw(thrs, null);
        this.rig.holdDie(false);
        this.rig.fire();
        audio.play('diceThrow');
        net.sendGame({ a: 'roll', thr: thrs });
      }
      if (g.step === 'radio' && g.radio) {
        const n = g.radio.offers.length, cur = this.dialSel >= 0 ? this.dialSel : g.radio.cursor;
        let i = Math.max(0, Math.min(n - 1, cur + (e.nav || e.wheel)));
        if (e.slot >= 0 && e.slot < n && !e.slotPad) i = e.slot;
        if (i !== cur) {
          this.dialSel = i;
          net.sendGame({ a: 'radioTune', i });
          audio.play('click');
        } else if (e.action || e.confirm || e.cancel || e.back) { net.sendGame({ a: 'radioDone' }); audio.play('select'); }
      }
      if (g.step === 'itemShop') {
        const n = g.shopOffers.length;
        if (e.nav && n) { this.shopSel = (this.shopSel + e.nav + n) % n; audio.play('click'); }
        if (e.slot >= 0 && e.slot < n && !e.slotPad) { this.shopSel = e.slot; audio.play('click'); }
        const item = g.shopOffers[this.shopSel];
        const coins = g.players.find((p) => p.id === myId)?.coins ?? 0;
        if ((e.action || e.confirm) && item) {
          if (coins >= ITEMS[item].price) { net.sendGame({ a: 'shopBuy', item }); audio.play('buy'); }
          else audio.play('coinLoss', { gain: 0.5 });
        } else if (e.cancel || e.back) { net.sendGame({ a: 'shopBuy', item: null }); audio.play('click'); }
      }
      if (g.step === 'choosePath' && e.action) {
        const i = this.forkSelection(g);
        if (i >= 0) { net.sendGame({ a: 'choose', tile: g.choices[i] }); audio.play('select'); }
      }
      if (g.step === 'shop') {
        if (e.action) { net.sendGame({ a: 'shop', buy: true }); audio.play('select'); }
        else if (e.cancel || e.back) { net.sendGame({ a: 'shop', buy: false }); audio.play('click'); }
      }
    }
  }

  /**
   * Before rolling: 1-4 arms an item, action uses it, cancel puts it away.
   * Returns true if the input was consumed (so it doesn't also roll).
   */
  private handleItemInput(g: GameView, e: Edges): boolean {
    const items = this.myItems(), audio = this.w.audio, rig = this.rig, net = this.net;
    if (e.slot >= 0 && !g.itemUsed) {
      if (items[e.slot]) {
        this.armed = this.armed === e.slot ? -1 : e.slot;
        audio.play(this.armed >= 0 ? 'equip' : 'click');
      }
      return true;
    }
    if (this.armed < 0) return false;
    const item = items[this.armed];
    if (!item || g.itemUsed) { this.armed = -1; return false; }
    if (e.cancel) { this.armed = -1; audio.play('click'); return true; }
    if (!e.action) return false;
    const def = ITEMS[item];
    const nope = () => { audio.play('coinLoss', { gain: 0.4 }); return true; };
    if (def.aim === 'ray') {
      // targeted specials only fire with someone in the crosshair (they would fizzle anyway)
      if ((item === 'swapper' || item === 'thief') && this.aimTarget < 0) return nope();
      const tp = g.players.find((p) => p.id === this.aimTarget), mine = g.players.find((p) => p.id === this.myId);
      if (item === 'swapper' && tp && !tp.shield && tp.tile === mine?.tile) return nope();
      const c = rig.camera.position;
      net.sendGame({ a: 'useItem', slot: this.armed, aim: { o: { x: c.x, y: c.y, z: c.z }, d: this.lookDir() } });
      // instant local feedback; hits come from the server
      if (item === 'shotgun' || item === 'rifle' || item === 'magnet') { audio.play(item); rig.kick(item === 'shotgun' ? 1.6 : 1); rig.warmWeapon(item === 'shotgun' ? 0.9 : 0.6); }
      else if (item !== 'boomerang') { audio.play('select'); rig.kick(0.5); }
    } else if (def.aim === 'tile') {
      if (this.aimTile < 0) return nope();
      net.sendGame({ a: 'useItem', slot: this.armed, tile: this.aimTile });
      if (item === 'trap' || item === 'meteor') rig.fire();
    } else {
      if (item === 'medkit' && (g.players.find((p) => p.id === this.myId)?.hp ?? 0) >= RULES.maxHp) { this.ui.aimInfo = ''; return nope(); }
      net.sendGame({ a: 'useItem', slot: this.armed });
      audio.play('select');
    }
    this.armed = -1;
    return true;
  }

  /** Per frame while an item is armed: find what we're aiming at (HUD text + crosshair; world highlights returned). */
  private updateAim(): { info: string; vis: AimVisual } {
    this.aimTarget = -1;
    this.aimTile = -1;
    const w = this.w, game = w.game, level = w.level, myId = this.myId;
    let arcFrom: Vec3 | null = null, arcTo: Vec3 | null = null;
    let dangerTiles: number[] = [];
    let dangerArea: { at: Vec3; radius: number } | null = null;
    const item = this.armed >= 0 ? this.myItems()[this.armed] : undefined;
    const def = item ? ITEMS[item] : undefined;
    let cls = '';
    let info = '';
    if (item && def && def.aim !== 'none') {
      const c = this.rig.camera.position, d = this.lookDir();
      const o = { x: c.x, y: c.y, z: c.z };
      const range = itemRange(item);
      if (def.aim === 'ray') {
        aimRay.origin = o; aimRay.dir = d;
        const wallHit = w.world.castRay(aimRay, range, true, undefined, (0x0001 << 16) | 0x0001);
        const wall = wallHit ? wallHit.timeOfImpact : range;
        let best = wall;
        for (const [id, v] of w.views) {
          if (id === myId || !game?.players.some((p) => p.id === id)) continue;
          const pad = item === 'shotgun' ? Math.hypot(v.x - o.x, v.z - o.z) * Math.tan(ITEM_RULES.shotgun.spreadRad) * 0.7 : 0;
          const t = rayCharacter(o, d, v, v.sneak, 0.4 + pad);
          if (t >= 0 && t < best) { best = t; this.aimTarget = id; }
        }
        if (item === 'shotgun') cls = 'spread';
        const ui = this.ui, aimTarget = this.aimTarget;
        if (aimTarget >= 0) {
          cls += ' target';
          const name = ui.name(aimTarget), dist = Math.round(best);
          const tp = game?.players.find((p) => p.id === aimTarget);
          info = item === 'magnet' ? `🧲 ${name} · ${dist} m · ≈ ${magnetSteal(best)} 🪙`
            : item === 'shotgun' ? `💥 ${name} · ${dist} m${dist > 8 ? ' · Streuung!' : ''}`
            : item === 'swapper' ? (tp && tp.tile === game?.players.find((p) => p.id === myId)?.tile ? `🔄 ${name} steht auf deinem Feld` : `🔄 Plätze tauschen mit ${name}`)
            : item === 'thief' ? (tp?.items.length ? `🧤 ${name} · ${tp.items.length} Item${tp.items.length > 1 ? 's' : ''}` : `🧤 ${name} hat keine Items`)
            : `🎯 ${name} · ${dist} m`;
          if (tp?.shield) info += ' · 🛡️ geschützt!';
        } else info = 'Kein Ziel im Visier';
        if (item === 'boomerang') {
          // pierces: everyone along the line until the wall
          const bw = ITEM_RULES.boomerang.width + 0.4;
          const n = [...w.views].filter(([id, v]) => id !== myId && game?.players.some((p) => p.id === id) && (() => { const t = rayCharacter(o, d, v, v.sneak, bw); return t >= 0 && t <= wall; })()).length;
          info = n ? `🪃 ${n} ${n === 1 ? 'Ziel' : 'Ziele'} · je ${ITEM_RULES.boomerang.steal * 2} 🪙` : `🪃 Niemand in der Flugbahn (${Math.round(wall)} m)`;
          if (n) cls += ' target';
        }
      } else {
        // tile targeting: ray against the tile tops
        let best = range;
        for (const n of level.board.nodes) {
          if (d.y >= -0.01) break;
          const t = (n.y - o.y) / d.y;
          if (t <= 0 || t >= best) continue;
          const hx = o.x + d.x * t - n.x, hz = o.z + d.z * t - n.z;
          if (hx * hx + hz * hz > TILE_RADIUS * TILE_RADIUS * 1.2) continue;
          best = t; this.aimTile = n.id;
        }
        const aimTile = this.aimTile;
        const n = aimTile >= 0 ? level.board.nodes[aimTile] : null;
        const blocked = !n || n.type === 'graveyard' || (item === 'trap' && (n.type === 'start' || !!game?.traps.some((tr) => tr.tile === aimTile)));
        if (blocked) { info = n ? 'Hier geht das nicht' : 'Schau auf ein Feld'; this.aimTile = -1; }
        else if (item === 'grenade') {
          const to = { x: n.x, y: n.y + 0.1, z: n.z };
          arcFrom = { x: o.x, y: o.y - 0.15, z: o.z }; arcTo = to;
          dangerArea = { at: to, radius: ITEM_RULES.grenade.radius };
          const hit = (game?.players ?? []).filter((p) => { const v = w.posOf(p.id); return v && grenadeDamage(Math.hypot(v.x - to.x, v.z - to.z)) > 0; });
          const self = hit.some((p) => p.id === myId);
          info = `💣 ${hit.length ? hit.filter((p) => p.id !== myId).map((p) => this.ui.name(p.id)).join(', ') || '–' : 'Niemand'} im Radius${self ? ' · ⚠ DU AUCH!' : ''}`;
        } else if (item === 'meteor') {
          dangerTiles = [n.id, ...tileNeighbours(level.board, n.id)];
          const hit = (game?.players ?? []).filter((p) => dangerTiles.includes(p.tile));
          const self = hit.some((p) => p.id === myId);
          info = `☄️ ${dangerTiles.length} Felder · ${hit.filter((p) => p.id !== myId).map((p) => this.ui.name(p.id)).join(', ') || 'niemand'} getroffen${self ? ' · ⚠ DU AUCH!' : ''}`;
        } else info = `Falle auf dieses Feld legen (${Math.round(best)} m)`;
      }
    }
    if (this.crosshair.className !== cls.trim()) this.crosshair.className = cls.trim();
    return { info, vis: { target: this.aimTarget, tile: this.aimTile, arcFrom, arcTo, dangerTiles, dangerArea } };
  }

  /** After simulation: die in hand, weapon/ADS/scope, aim feedback, HUD fields. Returns the world aim highlights. */
  presentTurn(g: GameView | null): AimVisual {
    const rig = this.rig, ui = this.ui;
    // turn-step transitions: die in hand, dismiss thrown die once hopping starts
    const myRoll = !!g && g.phase === 'board' && g.step === 'roll' && g.activeId === this.myId;
    if (!myRoll || g?.itemUsed) this.armed = -1;
    const armedItem = this.armedItem;
    rig.holdDie(myRoll && !this.localThrow && !armedItem && !g?.roaming);
    rig.setWeapon(armedItem ?? null);
    rig.setAds(!!armedItem && ITEMS[armedItem].aim === 'ray' && this.input.aimHeld());
    this.scopeEl.style.opacity = String(rig.scopeAmount);
    this.crosshair.style.visibility = rig.scopeAmount > 0.5 ? 'hidden' : '';
    this.root.classList.toggle('scoped', rig.scopeAmount > 0.5);
    const aim = this.updateAim();
    ui.aimInfo = aim.info;
    ui.armed = this.armed;
    ui.shopSel = this.shopSel;
    ui.voteSel = this.voteSel;
    if (g?.step !== 'radio') this.dialSel = -1;
    const stepKey = g ? `${g.phase}/${g.step}/${g.activeId}` : '';
    if (stepKey !== this.lastStep) {
      if (g?.step === 'itemShop') this.shopSel = 0;
      if (g?.step !== 'roll') this.localThrow = this.localThrow && g?.step === 'rolling';
      this.lastStep = stepKey;
    }
    return aim.vis;
  }

  private get armedItem(): ItemId | undefined { return this.armed >= 0 ? this.myItems()[this.armed] : undefined; }

  /** After the minigame view ran: cooldown ring, right hand, death overlay, crosshair + viewmodel visibility, aim message. */
  presentLate(g: GameView | null, opts: { ceremony: boolean; menu: boolean }) {
    const rig = this.rig;
    this.applyCooldown();
    rig.setRightHandHidden(this.mgGunInHand);
    this.mgGunInHand = false;
    if (this.deadUntil && performance.now() > this.deadUntil) { this.deadUntil = 0; rig.revive(); this.setDeadOverlay(false); }
    this.ui.spectating = this.me?.state.mode === MODE_SPECTATE;
    rig.setViewmodelVisible(!opts.ceremony && !opts.menu && !rig.dead && !this.thirdPerson);
    const hideCross = opts.ceremony || opts.menu || (this.thirdPerson && !this.camCrosshair);
    if (this.crosshair.hidden !== hideCross) this.crosshair.hidden = hideCross;
    // tell the server what we hold / aim with on our turn (others see it in their first-person PiP)
    const armedItem = this.armedItem;
    const aimNow = g && g.phase === 'board' && g.activeId === this.myId && armedItem ? `${armedItem}:${this.input.aimHeld() ? 1 : 0}` : '';
    if (aimNow !== this.lastAimSent && g?.activeId === this.myId) {
      this.lastAimSent = aimNow;
      this.net.sendGame({ a: 'aim', item: armedItem ?? null, ads: aimNow.endsWith(':1') });
    }
  }

  private leaveEl: HTMLElement | null = null;
  /** Back + Start held: progress 0..1 of leaving (0 hides the hint) */
  showLeave(p: number) {
    if (p <= 0 && !this.leaveEl) return;
    if (!this.leaveEl) {
      this.leaveEl = document.createElement('div');
      this.leaveEl.className = 'seat-leave';
      this.leaveEl.append('🎮 Splitscreen verlassen …', document.createElement('i'));
      this.root.append(this.leaveEl);
    }
    this.leaveEl.hidden = p <= 0;
    (this.leaveEl.lastChild as HTMLElement).style.transform = `scaleX(${Math.min(1, p)})`;
  }

  /** stop using this seat's camera rig (closed seat) */
  release() {
    this.net.leave();
    this.reset();
    this.rig.setViewmodelVisible(false);
    this.rig.holdDie(false);
    this.rig.setWeapon(null);
    this.root.remove();
  }
}
