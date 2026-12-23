import { Color3, Engine, Scene, Vector3, WebGPUEngine, type AbstractEngine } from '@babylonjs/core';
import RAPIER from '@dimforge/rapier3d-compat';
import { itemRange, type ItemId, type Vec3 } from '@party/shared/items.ts';
import { ItemFx } from './world/itemfx.ts';
import { CoinDrops } from './world/coindrops.ts';
import { shortestPath } from '@party/shared/board.ts';
import { AVATAR_COLORS, defaultLook } from '@party/shared/avatar.ts';
import { tdmTeamOf, TEAM_COLOR } from '@party/shared/minigames/tdm.ts';
import { BTN_FIRE } from '@party/shared/input.ts';
import { type GameEvent, type GameView } from '@party/shared/game.ts';
import { MODE_SCRIPTED, MODE_SPECTATE } from '@party/shared/movement.ts';
import { addLevelColliders, buildLevel, initPhysics } from '@party/shared/level.ts';
import type { PlayerInfo, ServerMsg } from '@party/shared/protocol.ts';
import { Figure } from './figure.ts';
import { AvatarEditor } from './avatar-editor.ts';
import { Audio } from './audio.ts';
import { Footsteps } from './footsteps.ts';
import { DiceRoller } from './world/dice.ts';
import { Effects } from './world/effects.ts';
import { PipCamera } from './pip.ts';
import { MinigameHost } from './minigames/host.ts';
import { MINIGAMES } from '@party/shared/minigames/index.ts';
import { Hud } from './hud.ts';
import { Input, LEAVE_HOLD_S, MergedInput, padButtons, PadInput, settings, VirtualInput, type InputSource } from './input.ts';
import type { NetHandlers } from './net.ts';
import { RemoteBuffer, type RemoteView } from './remotes.ts';
import { FirstPersonRig, SEAT_LAYERS } from './rig.ts';
import { SplitScreen } from './splitscreen.ts';
import { buildEnvironment } from './world/environment.ts';
import { Menu } from './menu.ts';
import { Ceremony } from './ceremony.ts';
import { Radio } from './radio.ts';
import { NowPlaying, updateRadioDial } from './radio-ui.ts';
import { PauseSettings } from './pause-settings.ts';
import { prefs, savePrefs } from './prefs.ts';
import { fancy } from './gfx/quality.ts';
import { registerSurfaceShading } from './gfx/surface.ts';
import { setGrassPushers } from './gfx/grass.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { NO_AIM, Seat, type AimVisual, type SeatWorld } from './seat.ts';
import '@fontsource/fredoka/400.css';
import '@fontsource/fredoka/600.css';
import '@fontsource/fredoka/700.css';
import './style.css';
import './radio.css';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('game') as HTMLCanvasElement;
const hud = new Hud();
hud.showOverlay('Lade …', '');

/** WebGPU unless the user picked WebGL2, ?gl is set, or it's Firefox on 'auto' (its WebGPU is young). */
function wantWebGPU(): boolean {
  if (params.has('gl')) return false;
  if (params.has('webgpu')) return true;
  if (prefs.graphics === 'webgl2') return false;
  if (prefs.graphics === 'webgpu') return true;
  return !/firefox/i.test(navigator.userAgent);
}

async function createEngine(): Promise<AbstractEngine> {
  if (wantWebGPU() && 'gpu' in navigator && (await WebGPUEngine.IsSupportedAsync)) {
    try {
      const e = new WebGPUEngine(canvas, { antialias: false, adaptToDeviceRatio: true, powerPreference: 'high-performance' });
      await e.initAsync();
      return e;
    } catch (err) {
      console.warn('WebGPU init failed, falling back to WebGL2', err);
    }
  }
  try {
    return new Engine(canvas, false, { powerPreference: 'high-performance', stencil: true, audioEngine: false }, true);
  } catch (err) {
    hud.showOverlay('Grafik nicht verfügbar', 'Dieser Browser bietet weder WebGPU noch WebGL2 (Hardwarebeschleunigung aktiviert?).');
    throw err;
  }
}


if (fancy) registerSurfaceShading(); // before the first material exists
const [engine] = await Promise.all([createEngine(), initPhysics()]);
const engineName = engine.isWebGPU ? 'WebGPU' : 'WebGL2';
const scene = new Scene(engine);
scene.skipPointerMovePicking = true;
scene.detachControl(); // we handle input ourselves; Babylon's pointer handling would preventDefault our clicks
scene.autoClear = false; // sky sphere covers everything

let level = buildLevel(); // replaced when the room's map changes (see syncMap)
const world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // client copy of the static world, for prediction
let statics = addLevelColliders(world, level);
/** first-person rigs by seat index (kept when a seat closes: cameras stay in the post pipeline) */
const rigs: FirstPersonRig[] = [new FirstPersonRig(scene, 0)];
scene.activeCamera = rigs[0].camera;
const pip = new PipCamera(scene);
const ceremony = new Ceremony(scene);
const env = buildEnvironment(scene, level, [rigs[0].camera, pip.camera, ceremony.camera]);
ceremony.setShadow(env.shadow);
/** keyboard + mouse (+ first unclaimed gamepad): the primary seat's device */
const kbm = new Input(canvas);
kbm.free = params.has('free');
// Until there is a settings menu: ?sens=0.0015 overrides mouse sensitivity (rad per pixel).
const sensParam = Number(params.get('sens'));
if (sensParam > 0 && sensParam < 0.05) settings.mouseSens = sensParam;

// ---- shared game state ----
let ceremonyKey = '';
let roster: PlayerInfo[] = [];
let game: GameView | null = null;
let room = '';
const remotes = new RemoteBuffer();
const views = new Map<number, RemoteView>();
const figures = new Map<number, Figure>();
/** running minigame (id:seed), to clean up arena decals when it changes */
let lastArenaKey = '';
/** minigame whose spawn yaw the extra seats already took */
let lastEnterKey = '';
/** Boostrakete flights: player id -> end time (ms), for the smoke/fire trail */
const rockets = new Map<number, number>();
function rocketTrails() {
  const now = performance.now();
  for (const [id, end] of rockets) {
    if (now > end) { rockets.delete(id); continue; }
    const p = posOf(id);
    if (!p) continue;
    const j = () => (Math.random() - 0.5) * 0.4;
    effects.spawn('fire', { x: p.x + j(), y: p.y - 0.6, z: p.z + j() }, { x: j() * 2, y: -3 - Math.random() * 2, z: j() * 2 }, 0.32, 0.35, -2, 2);
    effects.spawn('smoke', { x: p.x + j(), y: p.y - 0.8, z: p.z + j() }, { x: j(), y: -0.5, z: j() }, 0.55, 1.1, -1.5, 1.5);
  }
}
const audio = new Audio();
const menu = new Menu(audio, engineName);
const radio = new Radio();
radio.onTune = () => audio.play('tune', { gain: 0.3 + prefs.music });
radio.onDead = (id) => primary().net.sendRadioDead(id);
const nowPlaying = new NowPlaying();
const pause = new PauseSettings(hud, kbm, radio, audio);
const groundedPrev = new Map<number, boolean>();
const footsteps = new Footsteps(level, audio);
let dieOwner = -1;
let lastStep = '';
let lastForkSel = -1;
const dice = new DiceRoller(scene, level, env.shadow, {
  onImpact: (strength, pos) => audio.play('diceHit', { at: pos, gain: 0.3 + strength * 0.9, pitch: 0.9 + Math.random() * 0.25 }),
  onSettle: (values) => { for (const s of seats) s.ui.reveal(values, dieOwner); audio.play('reveal'); },
});
const effects = new Effects(scene, level.board, env.shadow);
const itemFx = new ItemFx(scene, effects, () => level.board);
const coinDrops = new CoinDrops(scene, env.shadow);
// static-world raycast with surface normal (bullet holes, blood splats); characters excluded
const fxRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
effects.rayHit = (o, d, maxDist) => {
  fxRay.origin = o; fxRay.dir = d;
  const h = world.castRayAndGetNormal(fxRay, maxDist, true, undefined, (0x0001 << 16) | 0x0001);
  if (!h) return null;
  const t = h.timeOfImpact;
  return { point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t }, normal: h.normal };
};

// ---- local players (split-screen seats); seats[0] is the primary ----
const seats: Seat[] = [];
const primary = () => seats[0];
/** the local seat playing `id`, if any */
const seatOf = (id: number): Seat | undefined => (id < 0 ? undefined : seats.find((s) => s.myId === id));
const isLocal = (id: number) => !!seatOf(id);
const posOf = (id: number): Vec3 | undefined => seatOf(id)?.renderPos ?? views.get(id);

// Minigame views: the shared ctx is bound to the primary seat (views that aren't split-screen ready
// only work for seat 0); split-screen ready views get a SeatContext per seat (Seat.link, see setSeats).
const minigames = new MinigameHost(scene, env.shadow, world, {
  scene, shadow: env.shadow,
  get myId() { return primary().myId; },
  posOf: (id) => posOf(id),
  figure: (id) => figures.get(id),
  eye: () => ({ pos: primary().rig.camera.position, dir: primary().lookDir() }),
  name: (id) => primary().ui.name(id),
  color: (id) => primary().ui.color(id),
  look: (id) => lookOf(id),
  audio, effects,
  hitmarker: (head?: boolean) => primary().showHitmarker(head),
  rumble: (strong: number, weak?: number, ms?: number) => { for (const s of seats) s.rumble(strong, weak, ms); },
  cooldown: (r: number) => primary().setCooldown(r),
  aiming: () => primary().input.aimHeld(),
  fireHeld: () => primary().input.fireHeld(),
  gunInHand: () => { primary().mgGunInHand = true; },
  send: (d: unknown) => primary().net.sendGame({ a: 'mgMsg', d }),
  hotbar: (slots, active = -1) => { primary().ui.mgHotbar = slots ? { slots, active } : null; },
}, () => remotes.serverTick());
minigames.onEnter = (y) => { const s = primary(); s.yaw = y; s.pitch = 0.12; };
minigames.onOut = (id) => seatOf(id)?.eliminated();
/** tell the minigame host who plays on this screen (after seats change or get their id) */
const syncSeatLinks = () => minigames.setSeats(seats.map((s) => s.link));

const seatWorld: SeatWorld = {
  scene, world, audio, dice, footsteps, minigames, canvas, views,
  get env() { return env; },
  get game() { return game; },
  get level() { return level; },
  serverTick: () => remotes.serverTick(),
  posOf,
  setDieOwner: (id) => { dieOwner = id; },
};

/** HUD template: a pristine copy of the first seat container, cloned for extra seats */
const seatsEl = document.getElementById('seats')!;
const seatTemplate = seatsEl.querySelector<HTMLElement>('.seat')!.cloneNode(true) as HTMLElement;

function createSeat(index: number, input: InputSource, root: HTMLElement, pad: PadInput | null, script: VirtualInput | null): Seat {
  let rig = rigs[index];
  if (!rig) {
    rig = rigs[index] = new FirstPersonRig(scene, index);
    env.addCamera(rig.camera);
  }
  const holder: { seat?: Seat } = {};
  const seat = new Seat({ index, root, rig, input, pad, script, world: seatWorld, net: netHandlers(() => holder.seat!) });
  holder.seat = seat;
  seat.net.look = () => prefs.looks[index];
  const editor: AvatarEditor = new AvatarEditor({
    root, keyboard: index === 0,
    pad: () => (index === 0 ? kbm.padIndex : pad?.index ?? -1),
    allowed: (): boolean => !menu.visible && game?.phase === 'lobby' && seat.net.status === 'connected' && (index > 0 || editor.open || (!hud.overlayVisible && kbm.enabled)),
    me: () => roster.find((p) => p.id === seat.myId),
    others: () => roster.filter((p) => p.id !== seat.myId),
    change: (look, pickedColor) => {
      // a fallback color (ours was taken) doesn't replace the remembered favorite
      prefs.looks[index] = pickedColor ? look : { ...look, color: prefs.looks[index]?.color ?? look.color };
      savePrefs();
      seat.net.sendLook(look);
    },
    opened: (byPad) => { if (index === 0) { if (byPad) kbm.padActive = true; if (document.pointerLockElement) document.exitPointerLock(); } },
    closed: () => { if (index === 0) resumeAfterEditor(); },
    sound: (name) => audio.play(name),
  });
  seat.editor = editor;
  seat.ui.lobbyExtra = editor.button;
  return seat;
}

{
  // primary seat: keyboard + mouse (+ pad); ?free merges a scripted input for tests
  const script = kbm.free ? new VirtualInput() : null;
  seats.push(createSeat(0, script ? new MergedInput(kbm, script) : kbm, seatsEl.querySelector<HTMLElement>('.seat')!, null, script));
}
syncSeatLinks();
kbm.claimed = (i) => seats.some((s) => s.pad?.index === i);

const MAX_SEATS = 4;

/** the editor freed the mouse: take it back (needs a key press or click), else ask for a click */
function resumeAfterEditor() {
  if (kbm.free || kbm.padActive || menu.visible) return;
  const ask = () => { if (!kbm.locked && !menu.visible && !primary().editor?.open && primary().net.status === 'connected') hud.showOverlay('Pausiert', 'Klicken zum Weiterspielen', true); };
  void kbm.lock().then(() => setTimeout(ask, 150));
}

// Split-screen: DOM a minigame view that isn't split-screen ready (no MinigameView.seat) appends to
// <body> is the primary's HUD, so it goes into seat 0's container and stays inside that player's view.
new MutationObserver((muts) => {
  if (seats.length < 2 || !minigames.active || minigames.perSeat) return;
  for (const m of muts) {
    for (const n of m.addedNodes) {
      if (n instanceof HTMLElement && n.parentElement === document.body && !n.classList.contains('seat-label')) primary().root.append(n);
    }
  }
}).observe(document.body, { childList: true });

/** Add a local player (gamepad or test script). Joins the current room as its own player. */
function addSeat(input: PadInput | VirtualInput): Seat | null {
  if (!room || menu.visible || seats.length >= MAX_SEATS || primary().net.status !== 'connected') return null;
  let index = 1;
  while (seats.some((s) => s.index === index)) index++;
  const root = seatTemplate.cloneNode(true) as HTMLElement;
  seatsEl.append(root);
  const pad = input instanceof PadInput ? input : null, script = input instanceof VirtualInput ? input : null;
  const seat = createSeat(index, input, root, pad, script);
  seats.push(seat);
  syncSeatLinks();
  const suffix = ` ${index + 1}`;
  const name = prefs.name.slice(0, 16 - suffix.length).trimEnd() + suffix;
  seat.net.join(room, name, `${room}#${index}`);
  audio.play('select');
  console.info(`[seat] +${index} (${pad ? `pad ${pad.index}` : 'script'}) as "${name}"`);
  return seat;
}

/** Close an extra seat: its connection closes, the server drops the player like a closed tab. */
function removeSeat(seat: Seat, why = '', quiet = false) {
  const i = seats.indexOf(seat);
  if (i <= 0) return;
  seats.splice(i, 1);
  syncSeatLinks();
  seat.release();
  if (!quiet) audio.play('click');
  if (why) primary().ui.toastSelf(why);
  console.info(`[seat] -${seat.index}`);
}

function netHandlers(seatRef: () => Seat): NetHandlers {
  return {
    onMessage(msg) {
      if (menu.visible) return; // left already
      const seat = seatRef();
      if (seats.indexOf(seat) < 0) return; // closed
      onMessage(seat, msg);
    },
    onSnapshot(s) {
      // every connection gets the same snapshots: use the primary's stream for everyone
      const seat = seatRef();
      if (menu.visible || !seat.primary) return;
      remotes.push(s);
      for (const st of seats) st.reconcile(s);
    },
    onStatus(s) {
      if (seatRef().primary && s === 'reconnecting') hud.showOverlay('Verbindung verloren', 'Verbinde neu …', true);
    },
  };
}

/** shared state only from the primary seat's connection (all seats get identical copies) */
function onMessage(seat: Seat, msg: ServerMsg) {
  switch (msg.t) {
    case 'welcome':
      seat.welcome(msg.id, roster.length && !seat.primary ? roster : msg.players);
      syncSeatLinks();
      if (seat.primary) {
        roster = msg.players;
        hud.setRoster(roster, seat.myId);
        if (kbm.free) hud.hideOverlay();
        else if (!kbm.enabled) hud.showOverlay('Klicken zum Spielen', 'WASD + Maus · Leertaste springen · Controller: {A} drücken', true);
      }
      console.info(`[net] seat ${seat.index} ${msg.rejoined ? 'rejoined' : 'joined'} room "${msg.room}" as #${msg.id}`);
      return;
    case 'kicked':
      if (seat.primary) leaveRoom(msg.reason === 'session_taken' ? 'Diese Sitzung wurde in einem anderen Tab geöffnet.' : 'Die Lobby ist voll.');
      else removeSeat(seat, msg.reason === 'room_full' ? '🎮 Die Lobby ist voll – kein Platz für weitere Spieler' : '');
      return;
    case 'mgEv':
      // private events (p) belong to the seat's own player; public ones come once (primary's stream)
      if (msg.p) minigames.onPrivate(seat.index, msg.e);
      else if (seat.primary) minigames.onEvents(msg.e);
      return;
  }
  if (!seat.primary) return;
  switch (msg.t) {
    case 'roster':
      roster = msg.players;
      hud.setRoster(roster, seat.myId);
      for (const s of seats) s.ui.setRoster(roster, s.myId);
      break;
    case 'game':
      game = msg.g;
      syncMap(msg.g);
      for (const s of seats) s.ui.setView(msg.g);
      env.board.setTrophyTile(msg.g.phase === 'lobby' ? -1 : msg.g.trophyTile);
      effects.setTraps(msg.g.phase === 'lobby' ? [] : msg.g.traps);
      minigames.setMeta(msg.g.mg);
      break;
    case 'events':
      for (const s of seats) s.ui.onEvents(msg.ev);
      eventSounds(msg.ev);
      break;
    case 'mg': minigames.onState(msg.s); break;
    case 'radio': radio.set(msg.station); break;
  }
}

const TRACER_COLOR: Partial<Record<ItemId, Color3>> = {
  shotgun: Color3.FromHexString('#ffb347'), rifle: Color3.FromHexString('#fff6c8'), magnet: Color3.FromHexString('#5ff0ff'),
};
/** how long shot lines stay visible (seconds): long rifle lines show where shots came from */
const TRACER_LIFE: Partial<Record<ItemId, number>> = { rifle: 3, shotgun: 1.2, magnet: 1.5 };

/** Teamkampf: figures wear their team's color instead of their own, so the sides stay obvious */
function teamColor(id: number): string | null {
  const mg = game?.phase === 'minigame' ? game.mg : null;
  return mg?.id === 'tdm' && mg.participants.includes(id) ? TEAM_COLOR[tdmTeamOf(mg.participants, id)] : null;
}

const lookOf = (id: number) => roster.find((r) => r.id === id)?.look ?? defaultLook(id);

/** sound position: none (= "mine", full volume) for local players */
const atOf = (id: number) => (isLocal(id) ? undefined : posOf(id));

/** a local player got hit: kick/flash their view; with split-screen the others see their figure flinch too */
function hitFigure(id: number, strength: number) {
  if (!isLocal(id) || seats.length > 1) figures.get(id)?.hit(strength);
}

function eventSounds(evs: GameEvent[]) {
  for (const e of evs) {
    switch (e.k) {
      case 'roll': {
        dieOwner = e.id;
        if (seatOf(e.id)?.localThrow) dice.setValues(e.values); // we already threw locally
        else { dice.throw(e.thrs, e.values); audio.play('diceThrow', { at: { x: e.thrs[0].ox, y: e.thrs[0].oy, z: e.thrs[0].oz } }); }
        for (const s of seats) s.localThrow = false;
        break;
      }
      case 'item': audio.play(e.from === 'special' ? 'specialGet' : 'itemGet', { at: atOf(e.id), gain: isLocal(e.id) ? 1 : 0.6 }); break;
      case 'shot': {
        const own = seatOf(e.id);
        const o = own ? own.rig.muzzle() : e.o;
        for (const r of e.rays) {
          // tracer ends where the server said the ray stopped (wall, player or max range)
          const end = { x: e.o.x + r.d.x * r.len, y: e.o.y + r.d.y * r.len, z: e.o.z + r.d.z * r.len };
          const dx = end.x - o.x, dy = end.y - o.y, dz = end.z - o.z, len = Math.hypot(dx, dy, dz) || 1;
          effects.tracer(o, { x: dx / len, y: dy / len, z: dz / len }, Math.min(len, 400), TRACER_COLOR[e.item] ?? Color3.White(), TRACER_LIFE[e.item] ?? 0.6);
        }
        if (!own) audio.play(e.item as 'shotgun' | 'rifle' | 'magnet', { at: e.o });
        const range = itemRange(e.item);
        for (const r of e.rays) {
          const point = { x: e.o.x + r.d.x * r.len, y: e.o.y + r.d.y * r.len, z: e.o.z + r.d.z * r.len };
          if (r.hit >= 0) {
            if (e.item !== 'magnet') effects.impactBody(point, r.d, e.item === 'rifle' ? 1.5 : 0.7);
            const fig = figures.get(r.hit);
            if (fig && e.item !== 'magnet') effects.bodyDecal(r.hit, fig.attach, point, r.d);
          } else if (r.len < range - 0.05 && e.item !== 'magnet') {
            effects.impactWorld(e.o, r.d, r.len);
          }
        }
        const hit = new Set(e.rays.filter((r) => r.hit >= 0).map((r) => r.hit));
        for (const id of hit) {
          const count = e.rays.filter((r) => r.hit === id).length;
          const hs = seatOf(id);
          if (hs) { hs.rig.kick(1.5); hs.rig.land(-10); if (e.item !== 'magnet') hs.hurtFlash(count / 3); }
          hitFigure(id, Math.min(1.5, 0.5 + count * 0.2));
        }
        if (own && hit.size) {
          const head = e.rays.some((r) => r.hit >= 0 && r.hs);
          own.showHitmarker(head);
          audio.play('hitMarker', { pitch: head ? 1.45 : 1, gain: head ? 1.2 : 1 });
        }
        break;
      }
      case 'steal': {
        const from = e.from, to = e.to;
        effects.coinFlight(() => posOf(from) ?? { x: 0, y: 0, z: 0 }, () => posOf(to) ?? { x: 0, y: 0, z: 0 }, Math.min(e.amount, 12),
          () => audio.play('coin', { at: posOf(to), gain: 0.35, pitch: 1 + Math.random() * 0.2 }));
        break;
      }
      case 'trapSet': audio.play('trapSet', { at: env.board.node(e.tile) }); break;
      case 'trapHit': effects.trapSnap(e.tile); audio.play('trapHit', { at: env.board.node(e.tile) }); break;
      case 'itemUse': {
        const at = atOf(e.id);
        if (e.item === 'turbo') audio.play('turbo', { at });
        else if (e.item === 'tripleDice') audio.play('tripleDice', { at });
        else if (e.item === 'doubleDice') audio.play('select', { at });
        break;
      }
      case 'throw': {
        const own = seatOf(e.id);
        const o = own ? { x: own.rig.camera.position.x, y: own.rig.camera.position.y - 0.15, z: own.rig.camera.position.z } : e.o;
        itemFx.throwGrenade(o, e.to, e.dur);
        audio.play('grenadeThrow', { at: own ? undefined : e.o });
        own?.rig.fire();
        break;
      }
      case 'blast': {
        itemFx.explosion(e.at, e.radius, e.item === 'meteor');
        audio.play('explosion', { at: e.at, gain: e.item === 'meteor' ? 0.7 : 1 });
        for (const s of seats) {
          const me = posOf(s.myId);
          const d = me ? Math.hypot(me.x - e.at.x, me.z - e.at.z) : 99;
          if (d < 14) { s.rig.land(-8); s.rumble(0.9 * (1 - d / 14) + 0.15, 0.4, 350); }
        }
        for (const id of e.hits) {
          seatOf(id)?.hurtFlash(0.8);
          hitFigure(id, 1.2);
        }
        break;
      }
      case 'meteor': {
        const nodes = level.board.nodes;
        itemFx.meteors(e.tiles.map((t) => ({ x: nodes[t].x, y: nodes[t].y, z: nodes[t].z })), e.dur);
        audio.play('meteorFall', { at: nodes[e.tiles[0]], gain: 1.2 });
        break;
      }
      case 'boomerang': {
        const id = e.id, own = seatOf(id);
        const o = own ? { x: own.rig.camera.position.x, y: own.rig.camera.position.y - 0.2, z: own.rig.camera.position.z } : e.o;
        itemFx.boomerang(o, e.d, e.len, () => { const p = posOf(id); return p && { x: p.x, y: p.y + 0.3, z: p.z }; });
        audio.play('boomerang', { at: own ? undefined : e.o });
        own?.rig.fire();
        for (const h of e.hits) hitFigure(h, 0.6);
        break;
      }
      case 'rocket': {
        const id = e.id;
        rockets.set(id, performance.now() + e.dur * 1000);
        audio.play('turbo', { at: atOf(id), pitch: 0.7 });
        audio.play('explosion', { at: atOf(id), gain: 0.35 });
        seatOf(id)?.rig.land(-10);
        seatOf(id)?.rumble(0.9, 0.5, e.dur * 1000 * 0.4);
        break;
      }
      case 'warp': {
        const a = level.board.nodes[e.from], b = level.board.nodes[e.to];
        itemFx.pillar({ x: a.x, y: a.y + 1, z: a.z }, 'violet');
        setTimeout(() => itemFx.pillar({ x: b.x, y: b.y + 1, z: b.z }, 'violet'), 450);
        audio.play('warp', { at: isLocal(e.id) ? undefined : a });
        break;
      }
      case 'swap': {
        const a = e.a, b = e.b;
        itemFx.swap(() => posOf(a), () => posOf(b));
        audio.play('swap', { at: isLocal(a) || isLocal(b) ? undefined : posOf(a) });
        break;
      }
      case 'itemSteal': {
        const from = e.from, to = e.to;
        itemFx.orbFlight(() => posOf(from), () => posOf(to), 0.9, () => audio.play('itemGet', { at: atOf(to), gain: 0.7 }));
        audio.play('itemSteal', { at: isLocal(from) || isLocal(to) ? undefined : posOf(to) });
        break;
      }
      case 'tornado': {
        const a = level.board.nodes[e.from], b = level.board.nodes[e.to];
        if (a && b) itemFx.tornado({ x: a.x, y: a.y, z: a.z }, { x: b.x, y: b.y, z: b.z });
        audio.play('tornado', { gain: 0.9 });
        break;
      }
      case 'shield': audio.play(e.on ? 'shieldUp' : 'shieldDown', { at: atOf(e.id) }); break;
      case 'blocked': itemFx.shieldFlash(e.id, posOf(e.id)); audio.play('shieldHit', { at: atOf(e.id) }); break;
      case 'fizzle': if (isLocal(e.id)) audio.play('fizzle'); break;
      case 'roam': audio.play(e.on ? 'equip' : 'warp', { at: atOf(e.id) }); if (isLocal(e.id) && !e.on) seatOf(e.id)?.rumble(0.3, 0.2, 120); break;
      case 'coinDrop': {
        coinDrops.dropped(e.o, e.drops);
        audio.play('coinLoss', { at: e.o, gain: isLocal(e.id) ? 1 : 0.8, pitch: 1.2 });
        seatOf(e.id)?.ui.toastSelf(`💸 ${e.drops.length} 🪙 verloren – sie liegen jetzt am Boden`);
        break;
      }
      case 'coinPick': {
        const at = coinDrops.posOf(e.i), id = e.id;
        if (at) effects.coinFlight(() => at, () => { const p = posOf(id); return p ?? at; }, 1, () => {});
        break;
      }
      case 'coins': audio.play(e.delta > 0 ? 'coin' : 'coinLoss', { at: posOf(e.id), gain: isLocal(e.id) ? 1 : 0.7 }); break;
      case 'hp':
        audio.play(e.delta < 0 ? 'damage' : 'heal', { at: posOf(e.id) });
        if (e.delta < 0) {
          // make every HP loss visible: red screen edge for us, hit flash on the figure for others
          const s = seatOf(e.id);
          if (s) { s.hurtFlash(Math.min(1, -e.delta / 15)); s.rig.land(-6); }
          hitFigure(e.id, Math.min(1.5, -e.delta / 10));
          // blood from the body (damage tile spikes, traps, blasts; shots add their own spray)
          const bp = posOf(e.id);
          if (bp) effects.impactBody({ x: bp.x, y: bp.y - 0.2, z: bp.z }, { x: 0, y: 0.6, z: 0 }, Math.min(1.5, -e.delta / 10));
        }
        break;
      case 'trophy': {
        audio.play('trophy');
        const ts = seatOf(e.id);
        if (ts) [0, 220, 440].forEach((ms, i) => setTimeout(() => ts.rumble(0.25 + i * 0.25, 0.5, 140), ms));
        const pos = posOf(e.id);
        if (pos) effects.confetti(pos);
        if (!isLocal(e.id) || seats.length > 1) { const id = e.id; effects.trophyOver(() => posOf(id)); }
        break;
      }
      case 'death': {
        audio.play('death');
        effects.clearBody(e.id);
        const dp = posOf(e.id);
        if (dp) effects.impactBody({ x: dp.x, y: dp.y, z: dp.z }, { x: 0, y: 1, z: 0 }, 1.6);
        const s = seatOf(e.id);
        if (s) s.died();
        if (!s || seats.length > 1) figures.get(e.id)?.die();
        break;
      }
      case 'turn': {
        audio.play(isLocal(e.id) ? 'turn' : 'turnOther');
        // split screen: the controller of whoever's turn it is gives a short double buzz
        const ts = seatOf(e.id);
        if (ts) { ts.rumble(0, 0.45, 70); setTimeout(() => ts.rumble(0, 0.45, 70), 140); }
        break;
      }
      case 'round': audio.play('round', { gain: 0.6 }); break;
      case 'mapFx': mapFx(e); break;
    }
  }
}

/** Map specials (drawbridge, walkway, wind, cannon): sounds + particles; the map view animates. */
function mapFx(e: Extract<GameEvent, { k: 'mapFx' }>) {
  if (e.fx === 'cannon') {
    const from = level.board.nodes[e.from ?? -1];
    const cannon = from && level.deco.filter((d) => d.kind === 'cannon').sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))[0];
    audio.play('equip', { at: from });
    setTimeout(() => {
      env.onEvent(e);
      if (!cannon) return;
      const yaw = cannon.yaw ?? 0, fx = Math.sin(yaw), fz = Math.cos(yaw);
      const m = { x: cannon.x + fx * 1.9, y: cannon.y + 2.2, z: cannon.z + fz * 1.9 };
      audio.play('explosion', { at: m, gain: 1.2 });
      for (let i = 0; i < 18; i++) {
        const s = 3 + Math.random() * 6;
        effects.spawn(i < 8 ? 'fire' : 'smoke', m, { x: fx * s + (Math.random() - 0.5) * 2, y: 2 + Math.random() * 3, z: fz * s + (Math.random() - 0.5) * 2 }, i < 8 ? 0.35 : 0.7, 0.6 + Math.random() * 0.8, i < 8 ? 2 : -1, 1.5);
      }
    }, 900);
    return;
  }
  env.onEvent(e);
  if (e.fx === 'wind') audio.play('tornado', { gain: 0.8 });
  else audio.play(e.fx === 'gateClosed' ? 'trapHit' : 'trapSet', { gain: 0.8 });
}

/** Follow the room's map: rebuild level meshes, prediction/dice colliders and board view. */
let blockedKey = '\u0000';
function syncMap(g: GameView) {
  if (g.mapId && g.mapId !== level.mapId) {
    level = buildLevel(g.mapId);
    statics.dispose();
    statics = addLevelColliders(world, level);
    dice.setLevel(level);
    env.setLevel(level);
    effects.setBoard(level.board);
    footsteps.level = level;
    blockedKey = '\u0000';
    for (const s of seats) if (s.me) s.me.initialized = false; // the server moved us onto the new map's spawn
    console.info(`[map] ${level.mapId}`);
  }
  const key = g.blocked.join(',');
  if (key !== blockedKey) {
    blockedKey = key;
    statics.setGates(g.blocked);
    dice.setGates(g.blocked);
    env.setBlocked(g.blocked);
  }
}

/** Forget everything about the current room (after leaving / before joining another). */
function resetRoomState() {
  while (seats.length > 1) removeSeat(seats[seats.length - 1], '', true);
  primary().reset();
  syncSeatLinks();
  radio.stop();
  game = null;
  roster = [];
  remotes.clear();
  views.clear();
  for (const f of figures.values()) f.dispose();
  figures.clear();
  minigames.setMeta(null);
  effects.setTraps([]);
  env.board.setTrophyTile(-1);
  blockedKey = '\u0000';
  ceremony.stop();
  ceremonyKey = '';
  hud.setRoster([], -1);
}

function enterRoom(name: string, roomName: string) {
  resetRoomState();
  menu.hide();
  minigames.preview(null);
  primary().rig.setViewmodelVisible(true);
  hud.showOverlay('Verbinde …', roomName);
  room = roomName;
  primary().net.join(roomName, name);
}

function leaveRoom(message = '') {
  primary().net.leave();
  resetRoomState();
  room = '';
  if (document.pointerLockElement) document.exitPointerLock();
  hud.hideOverlay();
  primary().rig.setViewmodelVisible(false);
  // menu backdrop: a random minigame arena floating above the island
  // backdrop: a random arena that actually has something to look at (race tracks / the maze draw
  // their visuals in their views and have almost no visible arena objects)
  const seed = Math.floor(Math.random() * 1e6);
  let pick = MINIGAMES[0].info.id;
  for (let i = 0; i < 12; i++) {
    const def = MINIGAMES[Math.floor(Math.random() * MINIGAMES.length)];
    pick = def.info.id;
    if (def.buildArena(seed).objects.filter((o) => o.visible !== false).length >= 20) break;
  }
  minigames.preview(pick, seed);
  menu.show(message);
}
menu.onJoin = (roomName, name) => enterRoom(name, roomName);

hud.onOverlayClick(() => { if (primary().net.status === 'connected') kbm.lock(); });
hud.onLeave(() => leaveRoom());
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) hud.hideOverlay();
  else if (!kbm.padActive && !primary().editor?.open && primary().net.status === 'connected') hud.showOverlay('Pausiert', 'Klicken zum Weiterspielen', true);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'F3') { prefs.showStats = !prefs.showStats; savePrefs(); hud.setStatsVisible(prefs.showStats); e.preventDefault(); }
});
hud.setStatsVisible(prefs.showStats);

/*
 * Resize: also on fullscreen changes, and cap the internal resolution so huge or
 * high-DPI fullscreen canvases stay within GPU limits (and fast).
 */
const MAX_RENDER_PIXELS = 2560 * 1440;
function fitResolution() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
  const scale = Math.max(1, Math.sqrt((w * h) / MAX_RENDER_PIXELS));
  engine.setHardwareScalingLevel(scale / dpr);
  engine.resize();
}
window.addEventListener('resize', fitResolution);
document.addEventListener('fullscreenchange', () => requestAnimationFrame(fitResolution));
fitResolution();

const splitView = new SplitScreen(scene, env, seatsEl);

/** cameras to render this frame: one full-screen view (ceremony / single player + PiP) or the split views */
function updateActiveCameras() {
  if (ceremony.active) splitView.setCameras(seats, [ceremony.camera]);
  else if (seats.length === 1 || menu.visible) splitView.setCameras(seats, pip.shown ? [rigs[0].camera, pip.camera] : [rigs[0].camera]);
  else splitView.setCameras(seats, null);
}

/** 3 players: the 4th quadrant films the active player on the board / the arena */
function overviewTarget(): { at: Vec3; wide: boolean } {
  const g = game;
  if (g?.phase === 'minigame') return { at: { x: ARENA_ORIGIN.x, y: ARENA_ORIGIN.y - 1, z: ARENA_ORIGIN.z }, wide: true };
  const p = g?.phase === 'board' && g.activeId >= 0 ? posOf(g.activeId) : undefined;
  return { at: p ?? primary().renderPos, wide: false };
}

// ---- gamepads: Start on a free pad adds a player, Back + Start held on an extra pad removes it ----
const padPrev = new Map<number, number>();
function watchPads(dt: number) {
  const inRoom = !!room && !menu.visible && primary().net.status === 'connected';
  const seat0Pad = kbm.padIndex;
  for (const p of navigator.getGamepads?.() ?? []) {
    if (!p || !p.connected) continue;
    const now = padButtons(p), prev = padPrev.get(p.index) ?? 0;
    padPrev.set(p.index, now);
    if (!inRoom || !(now & ~prev & (1 << 9)) || seats.some((s) => s.pad?.index === p.index)) continue;
    // the pad that also drives seat 0 only becomes its own player while seat 0 plays with the mouse
    // (pointer locked) and that pad hasn't been used for seat 0 yet
    if (p.index === seat0Pad && !(kbm.locked && !kbm.padUsed)) continue;
    addSeat(new PadInput(p.index));
  }
  for (const s of [...seats]) {
    if (!s.pad) continue;
    if (s.pad.leaveCheck(dt)) removeSeat(s, `🎮 ${primary().ui.name(s.myId)} hat den Splitscreen verlassen`);
    else s.showLeave(s.pad.leaveHeld / LEAVE_HOLD_S);
  }
}

/** lobby hint for split-screen (a controller is connected and there is room for another player) */
function seatHint(): string {
  const pads = (navigator.getGamepads?.() ?? []).some((p) => p && p.connected);
  return pads && seats.length < MAX_SEATS ? '🎮 Weitere Spieler: {Start} auf einem Controller drücken' : '';
}

/** trophy route length for an extra seat (the arrows in the world show the primary's route) */
const stepsCache = new Map<number, { key: string; n: number }>();
function trophySteps(s: Seat, g: GameView): number {
  const tile = g.players.find((p) => p.id === s.myId)?.tile ?? -1;
  const key = `${tile}>${g.trophyTile}>${g.blocked.join(',')}>${level.mapId}`;
  const c = stepsCache.get(s.index);
  if (c?.key === key) return c.n;
  const n = tile >= 0 && g.trophyTile >= 0 && tile !== g.trophyTile ? Math.max(0, shortestPath(level.board, tile, g.trophyTile, g.blocked).length - 1) : 0;
  stepsCache.set(s.index, { key, n });
  return n;
}

let menuT = 0;
let clicksLocal = 0, clicksSent = 0, lastSentButtons = 0;
ceremony.onReveal = (place) => {
  const id = game?.ranking[place];
  if (id === undefined) return;
  for (const s of seats) s.ui.revealPlace(place, id);
  const p = posOf(id);
  if (place === 0) {
    audio.play('trophy');
    if (p) { effects.confetti(p); effects.trophyOver(() => posOf(id), 60); }
  } else {
    audio.play('reveal', { pitch: place === 1 ? 1.2 : 1 });
    if (p) effects.confetti({ x: p.x, y: p.y - 1, z: p.z });
  }
};

// start: join directly with ?room=… (tests, shared links), otherwise show the menu
if (params.get('room')) {
  if (params.get('name')) { prefs.name = params.get('name')!.slice(0, 16); }
  enterRoom(prefs.name, params.get('room')!);
} else leaveRoom();

const menuTarget = new Vector3();
const onPrimaryTick = (buttons: number) => {
  // diagnostics (F3): clicks that actually went out in an input frame
  if (buttons & BTN_FIRE && !(lastSentButtons & BTN_FIRE)) clicksSent++;
  lastSentButtons = buttons;
};

engine.runRenderLoop(() => {
  const dt = Math.min(engine.getDeltaTime() / 1000, 0.1);
  const p0 = primary();

  watchPads(dt);
  for (const s of seats) {
    s.input.beginFrame();
    const color = teamColor(s.myId) ?? roster.find((r) => r.id === s.myId)?.color;
    if (color) s.setHandColor(color);
  }
  const wasPaused = hud.overlayVisible && !menu.visible;
  // A/Start on seat 0's pad (re)activates controller play: on the pause overlay, or whenever seat 0 has no live input
  if ((hud.overlayVisible || !kbm.enabled) && !menu.visible && p0.net.status === 'connected' && kbm.padStartPressed()) hud.hideOverlay();
  kbm.paused = hud.overlayVisible;

  for (const s of seats) {
    const edges = s.readInput(dt);
    if (s.primary) {
      // Start opens the pause screen (settings) unless the game needs it (host: start match / back to lobby)
      const canOpen = !menu.visible && !primary().editor?.open && p0.net.status === 'connected' && !!game && (game.phase === 'board' || game.phase === 'minigame' || game.hostId !== p0.myId);
      if (pause.handlePad(edges, wasPaused, canOpen)) continue;
      if (edges.action) clicksLocal++;
      if (edges.view && seats.length === 1) { pip.enabled = !pip.enabled; audio.play('click'); }
    }
    if (edges.action && s.armed < 0) s.rig.fire();
    s.handleActions(edges);
  }

  remotes.sample(-1, views);

  const opts = { ceremony: ceremony.active, menu: menu.visible };
  for (const s of seats) s.simulate(dt, s.primary ? { ...opts, onTick: onPrimaryTick } : opts);

  // extra seats face their spawn when a minigame starts (the primary gets it from the host)
  if (minigames.runningKey !== lastEnterKey) {
    lastEnterKey = minigames.runningKey;
    for (const s of seats) {
      if (s.primary) continue;
      const y = minigames.spawnYawFor(s.myId);
      if (y !== undefined) { s.yaw = y; s.pitch = 0.12; }
    }
  }

  // Local players drawn as figures (third person, or seen by another seat) follow their predicted
  // state, not the delayed server one. Board hops stay on the server path.
  const split = seats.length > 1;
  // the spectator PiP looks out of someone else's eyes: the local player must be visible in it
  const pipOn = pip.shown && !split;
  for (const s of seats) {
    const st = s.me?.state;
    if (!st || !views.has(s.myId) || !(s.thirdPerson || ((split || pipOn) && st.mode !== MODE_SCRIPTED))) continue;
    const rp = s.renderPos;
    views.set(s.myId, {
      x: rp.x, y: rp.y, z: rp.z, vx: st.vx, vy: st.vy, vz: st.vz, yaw: st.yaw, pitch: st.pitch,
      grounded: st.grounded, sneak: st.sneak, connected: true, mode: st.mode, hd: st.hd, vc: st.vc, bt: st.bt,
    });
  }
  /** is this player's figure drawn at all (a local first-person player alone on screen: no) */
  const drawn = (id: number) => { const s = seatOf(id); return !s || ceremony.active || s.thirdPerson || split || pipOn; };
  for (const [id, v] of views) {
    if (!drawn(id)) continue;
    if (v.mode === MODE_SPECTATE) continue; // spectators are invisible
    const s = seatOf(id);
    // the primary seat hears its own steps / hops non-positionally (in simulate)
    if (!s?.primary || s.thirdPerson || ceremony.active) {
      const prevG = groundedPrev.get(id) ?? true;
      if (v.mode === MODE_SCRIPTED) { // board hops only, not players jumping around
        if (prevG && !v.grounded) audio.play('hop', { at: v, gain: 0.5 });
        if (!prevG && v.grounded) audio.play('land', { at: v, gain: 0.45 });
      }
      groundedPrev.set(id, v.grounded);
      footsteps.update(id, v, v, dt, false);
    }
    let fig = figures.get(id);
    const info = roster.find((r) => r.id === id);
    const color = teamColor(id) ?? info?.color ?? AVATAR_COLORS[id].hex, look = lookOf(id);
    if (!fig) { fig = new Figure(scene, color, look, env.shadow); figures.set(id, fig); } else fig.setLook(color, look);
    fig.setName(info?.name ?? `Spieler ${id + 1}`, v.connected);
    // a local player's own figure is hidden in its own first-person view only
    fig.setSeatHidden(s && !ceremony.active && !s.thirdPerson ? SEAT_LAYERS[s.index] : 0);
    fig.update(v, dt);
  }
  for (const [id, fig] of figures) {
    if (views.has(id) && views.get(id)!.mode !== MODE_SPECTATE && drawn(id)) continue;
    fig.dispose(); figures.delete(id); footsteps.forget(id);
  }
  if (fancy) {
    // grass bends away from everyone standing in it (local players from their predicted position)
    const feet: Vec3[] = [];
    for (const s of seats) if (s.me) feet.push({ x: s.renderPos.x, y: s.renderPos.y - 0.7, z: s.renderPos.z });
    for (const [id, v] of views) if (!seatOf(id) && v.mode !== MODE_SPECTATE) feet.push({ x: v.x, y: v.y - 0.7, z: v.z });
    setGrassPushers(feet);
  }

  const g = game;
  // the seat whose turn it is shows its aim highlights in the world (others: nothing)
  let aim: AimVisual = NO_AIM;
  for (const s of seats) {
    const v = s.presentTurn(g);
    if (g?.activeId === s.myId) aim = v;
  }
  itemFx.arcPreview(aim.arcFrom, aim.arcTo);
  itemFx.dangerPreview(aim.dangerTiles, aim.dangerArea);
  effects.highlightTile(aim.tile);
  for (const [id, f] of figures) f.setTargeted(id === aim.target);
  const stepKey = g ? `${g.phase}/${g.step}/${g.activeId}` : '';
  if (stepKey !== lastStep) {
    if (g?.step === 'moving' && lastStep.includes('/rolling/')) dice.dismiss(0.5);
    lastStep = stepKey;
  }
  const activeSeat = g ? seatOf(g.activeId) : undefined;
  const sel = g && activeSeat ? activeSeat.forkSelection(g) : -1;
  if (sel !== lastForkSel) { if (sel >= 0) audio.play('click'); lastForkSel = sel; }
  dice.update(dt);
  rocketTrails();
  effects.update(dt);
  itemFx.setShields((g?.phase === 'board' ? g.players : []).filter((p) => p.shield).map((p) => ({ id: p.id, pos: posOf(p.id), own: isLocal(p.id) })));
  itemFx.update(dt);
  if (g?.phase === 'board') coinDrops.sync(g.drops ?? [], (id) => p0.ui.color(id), g.round); else coinDrops.sync([], () => '#fff', 0);
  coinDrops.update(dt);
  // a minigame starts or ends: wipe blood and bullet holes in the sky arenas (the board keeps its marks)
  const mgKey = g?.mg ? `${g.mg.id}:${g.mg.seed}` : '';
  if (mgKey !== lastArenaKey) {
    lastArenaKey = mgKey;
    for (const s of seats) s.ui.mgHotbar = null;
    effects.clearDecals(ARENA_ORIGIN.y - 30);
    for (const id of figures.keys()) effects.clearBody(id);
  }
  minigames.update(dt);
  for (const s of seats) s.presentLate(g, opts);
  for (const s of seats) s.ui.mgHud = minigames.hudLine(s.index);
  audio.listener = p0.rig.camera.position;

  // fastest route from my tile to the trophy (board phase only); the world arrows follow the primary
  const myTile = g && g.phase === 'board' ? g.players.find((p) => p.id === p0.myId)?.tile ?? -1 : -1;
  p0.ui.trophySteps = env.board.setTrophyPath(myTile, g && g.phase === 'board' ? g.trophyTile : -1);
  for (const s of seats) if (!s.primary) s.ui.trophySteps = g && g.phase === 'board' ? trophySteps(s, g) : 0;
  const onBoard = g?.phase === 'board' && g.activeId >= 0;
  const activePos = !onBoard ? null : activeSeat ? activeSeat.renderPos : views.get(g!.activeId) ?? null;
  const forkFrom = g && g.step === 'choosePath' ? g.players.find((p) => p.id === g.activeId)?.tile ?? -1 : -1;
  env.board.update(dt, {
    activePos,
    // a local player's own die is held in first person (split-screen: the others still see the hint)
    rolling: !!g && g.step === 'roll' && (split || !activeSeat),
    number: g && (g.step === 'moving' || g.step === 'choosePath') ? g.movesLeft : 0,
    forkFrom,
    choices: g?.choices ?? [],
    selected: sel,
  });

  // spectator view of whoever is on the move (not us); single player on screen only
  const watchId = !split && g && g.phase === 'board' && g.activeId >= 0 && g.activeId !== p0.myId ? g.activeId : -1;
  pip.update(dt, watchId, watchId >= 0 ? views.get(watchId) : undefined, p0.ui.name(watchId), p0.ui.color(watchId), g?.aim ?? null);
  for (const [id, f] of figures) f.setPipHidden(id === watchId);

  // award ceremony at the end of a match: cinematic camera on the podium
  const ck = g?.phase === 'end' ? g.ranking.join(',') : '';
  if (ck !== ceremonyKey) {
    ceremonyKey = ck;
    if (ck && g) ceremony.start(g.ranking.length); else ceremony.stop();
  }
  ceremony.update(dt);
  for (const s of seats) s.ui.ceremonyResults = !ceremony.active || ceremony.showResults;
  splitView.layout(seats, ceremony.active || menu.visible);
  updateActiveCameras();
  splitView.updateOverview(dt, overviewTarget);
  // main menu: slow orbit around the backdrop arena
  if (menu.visible) {
    menuT += dt;
    const a = menuT * 0.08;
    p0.rig.camera.position.set(ARENA_ORIGIN.x + Math.sin(a) * 34, ARENA_ORIGIN.y + 13, ARENA_ORIGIN.z + Math.cos(a) * 34);
    p0.rig.camera.setTarget(menuTarget.set(ARENA_ORIGIN.x, ARENA_ORIGIN.y - 1, ARENA_ORIGIN.z));
  }

  env.update(dt);
  const hint = g?.phase === 'lobby' ? seatHint() : '';
  // button hints follow the device: seat 0 by its last used device, extra seats are controllers
  const pad0 = kbm.usingPad;
  if (document.body.classList.contains('padmode') !== pad0) document.body.classList.toggle('padmode', pad0);
  for (const s of seats) {
    const pm = s.primary ? pad0 : !!s.pad;
    if (s.root.classList.contains('padmode') !== pm) { s.root.classList.toggle('padmode', pm); s.root.classList.toggle('kbmode', !pm); }
    s.ui.lobbyHint = s.primary ? hint : s.pad ? '{Back+Start} halten: Splitscreen verlassen' : '';
    s.ui.update();
    updateRadioDial(s.root, menu.visible ? null : g, s.myId, s.dialSel, (id) => s.ui.name(id));
  }
  nowPlaying.update(radio);
  const net = p0.net, me = p0.me;
  hud.update(dt, { status: net.status, rtt: net.rtt, engine: engineName, pending: me?.pendingCount ?? 0, correction: me?.lastCorrection ?? 0,
    mouse: `Klicks ${clicksLocal} · gesendet ${clicksSent} · Server: empf. ${net.serverDiag?.fi ?? '-'} verarb. ${net.serverDiag?.fu ?? '-'} · verworfen ${net.serverDiag?.dr ?? '-'} · Queue ${net.serverDiag?.q ?? '-'}\ndpr ${devicePixelRatio} · raw ${kbm.rawMouse === null ? '?' : kbm.rawMouse ? 'ja' : 'nein'} · min Δ ${kbm.minDelta === Infinity ? '-' : kbm.minDelta.toFixed(2)}${split ? ` · ${seats.length} Spieler lokal` : ''}`,
  });
  // split-screen: the sun's shadow map doesn't depend on the camera, render it once per frame (not per view)
  const shadowMap = env.shadow.getShadowMap();
  if (shadowMap) {
    if (split && !ceremony.active) { shadowMap.refreshRate = 0x7fffffff; shadowMap.resetRefreshCounter(); }
    else if (shadowMap.refreshRate !== 1) shadowMap.refreshRate = 1;
  }
  scene.render();
});

// debug handles
Object.assign(window, { scene, engine });
if (kbm.free) {
  Object.defineProperty(window, 'level', { get: () => level, configurable: true });
  /** test helper for one seat: scripted input + state */
  const seatApi = (i: number) => {
    const s = seats[i];
    if (!s) return null;
    return {
      index: s.index,
      myId: () => s.myId,
      setLook: (y: number, p: number) => { s.yaw = y; s.pitch = p; },
      look: () => ({ yaw: s.yaw, pitch: s.pitch }),
      press: (name: Parameters<VirtualInput['press']>[0], arg?: number) => s.script?.press(name, arg),
      hold: (axis: Parameters<VirtualInput['hold']>[0], v: number) => s.script?.hold(axis, v),
      pos: () => ({ ...s.renderPos }),
      state: () => s.me && { ...s.me.state },
      thirdPerson: () => s.thirdPerson,
      remove: () => removeSeat(s),
    };
  };
  Object.assign(window, {
    setLook: (y: number, p: number) => { primary().yaw = y; primary().pitch = p; },
    getGame: () => game, myId: () => primary().myId, dice, posOf, itemFx, env, minigames, radio,
    /** add a split-screen player driven by a scripted input (no gamepad needed) */
    addSeat: () => { const s = addSeat(new VirtualInput()); return s ? seats.indexOf(s) : -1; },
    seat: seatApi,
    seatCount: () => seats.length,
    figureMask: (id: number) => (figures.get(id) as unknown as { mask: number } | undefined)?.mask ?? null,
  });
}
