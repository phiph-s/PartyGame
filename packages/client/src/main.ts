import { Color3, Engine, Scene, Vector3, WebGPUEngine, type AbstractEngine } from '@babylonjs/core';
import RAPIER from '@dimforge/rapier3d-compat';
import { ITEMS, ITEM_RULES, magnetSteal, rayCapsule, type ItemId, type Vec3 } from '@party/shared/items.ts';
import { TILE_RADIUS } from '@party/shared/board.ts';
import { PLAYER_COLORS, TICK_DT } from '@party/shared/constants.ts';
import { BTN_FIRE, quantizeInput } from '@party/shared/input.ts';
import { makeThrow, RULES, type GameEvent, type GameView } from '@party/shared/game.ts';
import { MODE_SCRIPTED, MODE_SPECTATE } from '@party/shared/movement.ts';
import { buildLevel, createLevelWorld, initPhysics } from '@party/shared/level.ts';
import type { PlayerInfo } from '@party/shared/protocol.ts';
import { Figure } from './figure.ts';
import { GameUI } from './gameui.ts';
import { Audio } from './audio.ts';
import { Footsteps } from './footsteps.ts';
import { DiceRoller } from './world/dice.ts';
import { Effects } from './world/effects.ts';
import { PipCamera } from './pip.ts';
import { MinigameHost } from './minigames/host.ts';
import { MINIGAMES } from '@party/shared/minigames/index.ts';
import { Hud } from './hud.ts';
import { Input, settings } from './input.ts';
import { Net } from './net.ts';
import { LocalPlayer } from './prediction.ts';
import { RemoteBuffer, type RemoteView } from './remotes.ts';
import { FirstPersonRig } from './rig.ts';
import { buildEnvironment } from './world/environment.ts';
import { Menu } from './menu.ts';
import { Ceremony } from './ceremony.ts';
import { prefs, savePrefs } from './prefs.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import '@fontsource/fredoka/400.css';
import '@fontsource/fredoka/600.css';
import '@fontsource/fredoka/700.css';
import './style.css';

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


const [engine] = await Promise.all([createEngine(), initPhysics()]);
const engineName = engine.isWebGPU ? 'WebGPU' : 'WebGL2';
const scene = new Scene(engine);
scene.skipPointerMovePicking = true;
scene.detachControl(); // we handle input ourselves; Babylon's pointer handling would preventDefault our clicks
scene.autoClear = false; // sky sphere covers everything

const level = buildLevel();
const world = createLevelWorld(level); // client copy of the static world, for prediction
const rig = new FirstPersonRig(scene);
scene.activeCamera = rig.camera;
const pip = new PipCamera(scene, rig.camera);
const ceremony = new Ceremony(scene);
const env = buildEnvironment(scene, level, [rig.camera, pip.camera, ceremony.camera]);
ceremony.setShadow(env.shadow);
const input = new Input(canvas);
input.free = params.has('free');
// Until there is a settings menu: ?sens=0.0015 overrides mouse sensitivity (rad per pixel).
const sensParam = Number(params.get('sens'));
if (sensParam > 0 && sensParam < 0.05) settings.mouseSens = sensParam;

// ---- game state ----
let me: LocalPlayer | null = null;
let ceremonyKey = '';
let myId = -1;
let seq = 0;
let yaw = 0, pitch = 0;
let acc = 0;
let roster: PlayerInfo[] = [];
let game: GameView | null = null;
const ui = new GameUI();
const remotes = new RemoteBuffer();
const views = new Map<number, RemoteView>();
const figures = new Map<number, Figure>();
const renderPos = { x: 0, y: 0, z: 0 };
let ownWasGrounded = true;
const audio = new Audio();
const menu = new Menu(audio, engineName);
const groundedPrev = new Map<number, boolean>();
const footsteps = new Footsteps(level, audio);
let dieOwner = -1;
let localThrow = false;
let lastStep = '';
let lastForkSel = -1;
const dice = new DiceRoller(scene, level, env.shadow, {
  onImpact: (strength, pos) => audio.play('diceHit', { at: pos, gain: 0.3 + strength * 0.9, pitch: 0.9 + Math.random() * 0.25 }),
  onSettle: (values) => { ui.reveal(values, dieOwner); audio.play('reveal'); },
});
const effects = new Effects(scene, level.board, env.shadow);
// static-world raycast with surface normal (bullet holes, blood splats); characters excluded
const fxRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
effects.rayHit = (o, d, maxDist) => {
  fxRay.origin = o; fxRay.dir = d;
  const h = world.castRayAndGetNormal(fxRay, maxDist, true, undefined, (0x0001 << 16) | 0x0001);
  if (!h) return null;
  const t = h.timeOfImpact;
  return { point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t }, normal: h.normal };
};
const minigames = new MinigameHost(scene, env.shadow, world, {
  scene, shadow: env.shadow,
  get myId() { return myId; },
  posOf: (id) => posOf(id),
  figure: (id) => figures.get(id),
  eye: () => ({ pos: rig.camera.position, dir: lookDir() }),
  name: (id) => ui.name(id),
  color: (id) => ui.color(id),
  audio, effects,
}, () => remotes.serverTick());
minigames.onEnter = (y) => { yaw = y; pitch = 0.12; };
const hurtEl = document.getElementById('hurt')!;
function hurtFlash(strength: number) {
  hurtEl.style.transition = 'none';
  hurtEl.style.opacity = String(Math.min(1, 0.35 + strength * 0.4));
  requestAnimationFrame(() => { hurtEl.style.transition = 'opacity 0.6s ease-out'; hurtEl.style.opacity = '0'; });
}
// item use (client side: choosing + aiming; the server resolves)
let armed = -1;
let shopSel = 0;
let aimTarget = -1;
let aimTile = -1;
const TRACER_COLOR: Partial<Record<ItemId, Color3>> = {
  shotgun: Color3.FromHexString('#ffb347'), rifle: Color3.FromHexString('#fff6c8'), magnet: Color3.FromHexString('#5ff0ff'),
};
const posOf = (id: number): Vec3 | undefined => (id === myId ? renderPos : views.get(id));
const lookDir = (): Vec3 => ({ x: Math.sin(yaw) * Math.cos(pitch), y: -Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) });
const myItems = (): ItemId[] => game?.players.find((p) => p.id === myId)?.items ?? [];

function eventSounds(evs: GameEvent[]) {
  for (const e of evs) {
    switch (e.k) {
      case 'roll':
        dieOwner = e.id;
        if (e.id === myId && localThrow) dice.setValues(e.values); // we already threw locally
        else { dice.throw(e.thrs, e.values); audio.play('diceThrow', { at: { x: e.thrs[0].ox, y: e.thrs[0].oy, z: e.thrs[0].oz } }); }
        localThrow = false;
        break;
      case 'item': audio.play('itemGet', { at: e.id === myId ? undefined : posOf(e.id), gain: e.id === myId ? 1 : 0.6 }); break;
      case 'shot': {
        const own = e.id === myId;
        const o = own ? rig.muzzle() : e.o;
        for (const r of e.rays) {
          // tracer ends where the server said the ray stopped (wall, player or max range)
          const end = { x: e.o.x + r.d.x * r.len, y: e.o.y + r.d.y * r.len, z: e.o.z + r.d.z * r.len };
          const dx = end.x - o.x, dy = end.y - o.y, dz = end.z - o.z, len = Math.hypot(dx, dy, dz) || 1;
          effects.tracer(o, { x: dx / len, y: dy / len, z: dz / len }, Math.min(len, 400), TRACER_COLOR[e.item] ?? Color3.White(), e.item === 'rifle' ? 0.3 : 0.18);
        }
        if (!own) audio.play(e.item as 'shotgun' | 'rifle' | 'magnet', { at: e.o });
        const range = ITEM_RANGE[e.item];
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
          if (id === myId) { rig.kick(1.5); rig.land(-10); if (e.item !== 'magnet') hurtFlash(count / 3); }
          else figures.get(id)?.hit(Math.min(1.5, 0.5 + count * 0.2));
        }
        if (own && hit.size) audio.play('hitMarker');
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
      case 'coins': audio.play(e.delta > 0 ? 'coin' : 'coinLoss', { at: posOf(e.id), gain: e.id === myId ? 1 : 0.7 }); break;
      case 'hp': audio.play(e.delta < 0 ? 'damage' : 'heal', { at: posOf(e.id) }); break;
      case 'trophy': {
        audio.play('trophy');
        const pos = posOf(e.id);
        if (pos) effects.confetti(pos);
        if (e.id !== myId) { const id = e.id; effects.trophyOver(() => posOf(id)); }
        break;
      }
      case 'death': audio.play('death'); effects.clearBody(e.id); break;
      case 'turn': audio.play(e.id === myId ? 'turn' : 'turnOther'); break;
      case 'round': audio.play('round', { gain: 0.6 }); break;
    }
  }
}

const net = new Net(
  {
    onMessage(msg) {
      if (menu.visible) return; // left already
      switch (msg.t) {
        case 'welcome':
          if (!me || me.id !== msg.id) me = new LocalPlayer(world, msg.id);
          me.initialized = false; // take the server state on the next snapshot
          myId = msg.id;
          seq = 0;
          roster = msg.players;
          rig.setColor(PLAYER_COLORS[msg.id]);
          hud.setRoster(roster, myId);
          ui.setRoster(roster, myId);
          if (input.free) hud.hideOverlay();
          else if (!input.enabled) hud.showOverlay('Klicken zum Spielen', 'WASD + Maus · Leertaste springen · Controller: A drücken', true);
          console.info(`[net] ${msg.rejoined ? 'rejoined' : 'joined'} room "${msg.room}" as #${msg.id}`);
          break;
        case 'roster':
          roster = msg.players;
          hud.setRoster(roster, myId);
          ui.setRoster(roster, myId);
          break;
        case 'game':
          game = msg.g;
          ui.setView(msg.g);
          env.board.setTrophyTile(msg.g.phase === 'lobby' ? -1 : msg.g.trophyTile);
          effects.setTraps(msg.g.phase === 'lobby' ? [] : msg.g.traps);
          minigames.setMeta(msg.g.mg);
          break;
        case 'events':
          ui.onEvents(msg.ev);
          eventSounds(msg.ev);
          break;
        case 'mg': minigames.onState(msg.s); break;
        case 'mgEv': minigames.onEvents(msg.e); break;
        case 'kicked':
          leaveRoom(msg.reason === 'session_taken' ? 'Diese Sitzung wurde in einem anderen Tab geöffnet.' : 'Die Lobby ist voll.');
          break;
      }
    },
    onSnapshot(s) {
      if (menu.visible) return;
      remotes.push(s);
      if (!me) return;
      const mine = s.players.find((p) => p.id === myId);
      if (!mine) return;
      const first = !me.initialized;
      me.reconcile(mine);
      if (first) { yaw = mine.state.yaw; pitch = mine.state.pitch; acc = 0; }
    },
    onStatus(s) {
      if (s === 'reconnecting') hud.showOverlay('Verbindung verloren', 'Verbinde neu …', true);
    },
  },
);

/** Forget everything about the current room (after leaving / before joining another). */
function resetRoomState() {
  me?.dispose(world);
  me = null;
  myId = -1;
  seq = 0;
  acc = 0;
  game = null;
  roster = [];
  remotes.clear();
  views.clear();
  for (const f of figures.values()) f.dispose();
  figures.clear();
  minigames.setMeta(null);
  effects.setTraps([]);
  env.board.setTrophyTile(-1);
  ceremony.stop();
  ceremonyKey = '';
  armed = -1;
  ui.reset();
  hud.setRoster([], -1);
}

function enterRoom(room: string, name: string) {
  resetRoomState();
  menu.hide();
  minigames.preview(null);
  rig.setViewmodelVisible(true);
  hud.showOverlay('Verbinde …', room);
  net.join(room, name);
}

function leaveRoom(message = '') {
  net.leave();
  resetRoomState();
  if (document.pointerLockElement) document.exitPointerLock();
  hud.hideOverlay();
  rig.setViewmodelVisible(false);
  // menu backdrop: a random minigame arena floating above the island
  minigames.preview(MINIGAMES[Math.floor(Math.random() * MINIGAMES.length)].info.id, Math.floor(Math.random() * 1e6));
  menu.show(message);
}
menu.onJoin = (room, name) => enterRoom(room, name);

hud.onOverlayClick(() => { if (net.status === 'connected') input.lock(); });
hud.onLeave(() => leaveRoom());
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) hud.hideOverlay();
  else if (!input.padActive && net.status === 'connected') hud.showOverlay('Pausiert', 'Klicken zum Weiterspielen', true);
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

/** Which fork arrow the local player is looking at (index into choices), or -1. */
function forkSelection(g: GameView): number {
  if (g.step !== 'choosePath' || g.activeId !== myId) return -1;
  const p = g.players.find((x) => x.id === myId);
  return p ? env.board.pickChoice(p.tile, g.choices, yaw) : -1;
}

/**
 * Before rolling: 1-4 arms an item, action uses it, cancel puts it away.
 * Returns true if the input was consumed (so it doesn't also roll).
 */
function handleItemInput(g: GameView, e: ReturnType<typeof input.consumeEdges>): boolean {
  const items = myItems();
  if (e.slot >= 0 && !g.itemUsed) {
    if (items[e.slot]) {
      armed = armed === e.slot ? -1 : e.slot;
      audio.play(armed >= 0 ? 'equip' : 'click');
    }
    return true;
  }
  if (armed < 0) return false;
  const item = items[armed];
  if (!item || g.itemUsed) { armed = -1; return false; }
  if (e.cancel) { armed = -1; audio.play('click'); return true; }
  if (!e.action) return false;
  const def = ITEMS[item];
  if (def.aim === 'ray') {
    const c = rig.camera.position;
    net.sendGame({ a: 'useItem', slot: armed, aim: { o: { x: c.x, y: c.y, z: c.z }, d: lookDir() } });
    audio.play(item as 'shotgun' | 'rifle' | 'magnet'); // instant local feedback; hits come from the server
    rig.kick(item === 'shotgun' ? 1.6 : 1);
  } else if (def.aim === 'tile') {
    if (aimTile < 0) { audio.play('coinLoss', { gain: 0.4 }); return true; }
    net.sendGame({ a: 'useItem', slot: armed, tile: aimTile });
  } else {
    net.sendGame({ a: 'useItem', slot: armed });
    audio.play('select');
  }
  armed = -1;
  return true;
}

const ITEM_RANGE: Record<ItemId, number> = {
  shotgun: ITEM_RULES.shotgun.range, rifle: ITEM_RULES.rifle.range, magnet: ITEM_RULES.magnet.range, trap: ITEM_RULES.trap.range, doubleDice: 0,
};
const crosshair = document.getElementById('crosshair')!;
const scopeEl = document.getElementById('scope')!;
const aimRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

/** Per frame while an item is armed: find what we're aiming at, for feedback only. */
function updateAim(): string {
  aimTarget = -1;
  aimTile = -1;
  const item = armed >= 0 ? myItems()[armed] : undefined;
  const def = item ? ITEMS[item] : undefined;
  let cls = '';
  let info = '';
  if (item && def && def.aim !== 'none') {
    const c = rig.camera.position, d = lookDir();
    const o = { x: c.x, y: c.y, z: c.z };
    const range = ITEM_RANGE[item];
    if (def.aim === 'ray') {
      aimRay.origin = o; aimRay.dir = d;
      const wallHit = world.castRay(aimRay, range, true, undefined, (0x0001 << 16) | 0x0001);
      const wall = wallHit ? wallHit.timeOfImpact : range;
      let best = wall;
      for (const [id, v] of views) {
        if (id === myId || !game?.players.some((p) => p.id === id)) continue;
        const pad = item === 'shotgun' ? Math.hypot(v.x - o.x, v.z - o.z) * Math.tan(ITEM_RULES.shotgun.spreadRad) * 0.7 : 0;
        const t = rayCapsule(o, d, v, 0.4 + pad);
        if (t >= 0 && t < best) { best = t; aimTarget = id; }
      }
      if (item === 'shotgun') cls = 'spread';
      if (aimTarget >= 0) {
        cls += ' target';
        const name = ui.name(aimTarget), dist = Math.round(best);
        info = item === 'magnet' ? `🧲 ${name} · ${dist} m · ≈ ${magnetSteal(best)} 🪙`
          : item === 'shotgun' ? `💥 ${name} · ${dist} m${dist > 8 ? ' · Streuung!' : ''}`
          : `🎯 ${name} · ${dist} m`;
      } else info = 'Kein Ziel im Visier';
    } else {
      // tile targeting: ray against the tile tops
      let best = range;
      for (const n of level.board.nodes) {
        if (d.y >= -0.01) break;
        const t = (n.y - o.y) / d.y;
        if (t <= 0 || t >= best) continue;
        const hx = o.x + d.x * t - n.x, hz = o.z + d.z * t - n.z;
        if (hx * hx + hz * hz > TILE_RADIUS * TILE_RADIUS * 1.2) continue;
        best = t; aimTile = n.id;
      }
      const n = aimTile >= 0 ? level.board.nodes[aimTile] : null;
      const blocked = !n || n.type === 'start' || n.type === 'graveyard' || !!game?.traps.some((tr) => tr.tile === aimTile);
      if (blocked) { info = n ? 'Hier geht keine Falle' : 'Schau auf ein Feld'; aimTile = -1; }
      else info = `Falle auf dieses Feld legen (${Math.round(best)} m)`;
    }
  }
  if (crosshair.className !== cls.trim()) crosshair.className = cls.trim();
  effects.highlightTile(aimTile);
  for (const [id, f] of figures) f.setTargeted(id === aimTarget);
  return info;
}

/** Turn button presses into game actions depending on the current phase/step. */
function handleActions(e: ReturnType<typeof input.consumeEdges>) {
  const g = game;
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
  }
  if (g.phase === 'minigame') {
    if (e.action) minigames.action('fire');
    if (e.back) minigames.action('alt');
  }
  if (e.vote && (g.phase === 'board' || g.phase === 'minigame') && !g.vote?.yes.includes(myId)) {
    net.sendGame({ a: 'vote' });
    audio.play('select');
  }
  if (g.phase === 'board' && g.activeId === myId) {
    if (g.step === 'roll' && !localThrow && handleItemInput(g, e)) return;
    if (g.step === 'roll' && e.action && !localThrow) {
      // Throw immediately for zero-latency feel; the server's values relabel the dice when they arrive.
      const c = rig.camera.position;
      const thrs = Array.from({ length: g.diceCount }, (_, i) => {
        const side = g.diceCount > 1 ? (i === 0 ? -0.14 : 0.14) : 0;
        return makeThrow({ x: c.x, y: c.y, z: c.z }, yaw + side, pitch, Math.random);
      });
      localThrow = true;
      dieOwner = myId;
      dice.throw(thrs, null);
      rig.holdDie(false);
      rig.fire();
      audio.play('diceThrow');
      net.sendGame({ a: 'roll', thr: thrs });
    }
    if (g.step === 'itemShop') {
      const n = g.shopOffers.length;
      if (e.nav && n) { shopSel = (shopSel + e.nav + n) % n; audio.play('click'); }
      if (e.slot >= 0 && e.slot < n) { shopSel = e.slot; audio.play('click'); }
      const item = g.shopOffers[shopSel];
      const coins = g.players.find((p) => p.id === myId)?.coins ?? 0;
      if (e.action && item) {
        if (coins >= ITEMS[item].price) { net.sendGame({ a: 'shopBuy', item }); audio.play('buy'); }
        else audio.play('coinLoss', { gain: 0.5 });
      } else if (e.cancel || e.back) { net.sendGame({ a: 'shopBuy', item: null }); audio.play('click'); }
    }
    if (g.step === 'choosePath' && e.action) {
      const i = forkSelection(g);
      if (i >= 0) { net.sendGame({ a: 'choose', tile: g.choices[i] }); audio.play('select'); }
    }
    if (g.step === 'shop') {
      if (e.action) { net.sendGame({ a: 'shop', buy: true }); audio.play('select'); }
      else if (e.cancel || e.back) { net.sendGame({ a: 'shop', buy: false }); audio.play('click'); }
    }
  }
}

let menuT = 0;
let clicksLocal = 0, clicksSent = 0, lastSentButtons = 0;
ceremony.onReveal = (place) => {
  const id = game?.ranking[place];
  if (id === undefined) return;
  ui.revealPlace(place, id);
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
  enterRoom(params.get('room')!, prefs.name);
} else leaveRoom();

engine.runRenderLoop(() => {
  const dt = Math.min(engine.getDeltaTime() / 1000, 0.1);

  input.beginFrame();
  if (hud.overlayVisible && net.status === 'connected' && input.padStartPressed()) hud.hideOverlay();

  const look = input.consumeLook(dt);
  // zoomed in (aiming / scope): turn slower so the crosshair moves the same on screen
  const ls = rig.lookScale;
  look.yaw *= ls; look.pitch *= ls;
  yaw += look.yaw;
  pitch = Math.max(-1.54, Math.min(1.54, pitch + look.pitch));
  const edges = input.consumeEdges();
  if (edges.action) clicksLocal++;
  if (edges.view) { pip.enabled = !pip.enabled; audio.play('click'); }
  if (edges.action && armed < 0) rig.fire();
  handleActions(edges);

  remotes.sample(-1, views);

  if (me?.initialized) {
    acc += dt;
    let n = 0;
    while (acc >= TICK_DT && n++ < 8) {
      const f = quantizeInput({ seq: ++seq, ...input.sampleTick(), yaw, pitch });
      // diagnostics (F3): clicks that actually went out in an input frame
      if (f.buttons & BTN_FIRE && !(lastSentButtons & BTN_FIRE)) clicksSent++;
      lastSentButtons = f.buttons;
      const wasGrounded = me.state.grounded, vy = me.state.vy;
      me.tick(f);
      net.sendInput(f);
      if (me.state.mode !== MODE_SCRIPTED) {
        // free movement stays silent on purpose; hop/land sounds are for board moves only
        if (!wasGrounded && me.state.grounded) rig.land(vy);
        if (wasGrounded && !me.state.grounded && me.state.vy > 0) rig.jump();
      }
      acc -= TICK_DT;
    }
    if (n >= 8) acc = 0; // hitch: don't try to catch up forever
    me.renderPos(acc / TICK_DT, dt, renderPos);

    // Board hops are server-driven: follow our own interpolated server position instead.
    const own = views.get(myId);
    if (me.state.mode === MODE_SCRIPTED && own) {
      renderPos.x = own.x; renderPos.y = own.y; renderPos.z = own.z;
      if (own.grounded && !ownWasGrounded) { rig.land(-6); audio.play('land', { gain: 0.5 }); }
      if (!own.grounded && ownWasGrounded) audio.play('hop', { gain: 0.6 });
      ownWasGrounded = own.grounded;
    } else ownWasGrounded = true;
    rig.update(dt, renderPos, me.state, yaw, pitch, look);
    footsteps.update(myId, renderPos, me.state, dt, true);
  }

  for (const [id, v] of views) {
    if (id === myId && !ceremony.active) continue;
    if (v.mode === MODE_SPECTATE) continue; // spectators are invisible
    const prevG = groundedPrev.get(id) ?? true;
    if (v.mode === MODE_SCRIPTED) { // board hops only, not players jumping around
      if (prevG && !v.grounded) audio.play('hop', { at: v, gain: 0.5 });
      if (!prevG && v.grounded) audio.play('land', { at: v, gain: 0.45 });
    }
    groundedPrev.set(id, v.grounded);
    footsteps.update(id, v, v, dt, false);
    let fig = figures.get(id);
    if (!fig) { fig = new Figure(scene, PLAYER_COLORS[id], env.shadow); figures.set(id, fig); }
    const info = roster.find((r) => r.id === id);
    fig.setName(info?.name ?? `Spieler ${id + 1}`, v.connected);
    fig.update(v, dt);
  }
  for (const [id, fig] of figures) {
    if (views.has(id) && views.get(id)!.mode !== MODE_SPECTATE && (id !== myId || ceremony.active)) continue;
    fig.dispose(); figures.delete(id); footsteps.forget(id);
  }

  const g = game;
  // turn-step transitions: die in hand, dismiss thrown die once hopping starts
  const myRoll = !!g && g.phase === 'board' && g.step === 'roll' && g.activeId === myId;
  if (!myRoll || g?.itemUsed) armed = -1;
  const armedItem = armed >= 0 ? myItems()[armed] : undefined;
  rig.holdDie(myRoll && !localThrow && !armedItem);
  rig.setWeapon(armedItem ?? null);
  rig.setAds(!!armedItem && ITEMS[armedItem].aim === 'ray' && input.aimHeld());
  scopeEl.style.opacity = String(rig.scopeAmount);
  crosshair.style.visibility = rig.scopeAmount > 0.5 ? 'hidden' : '';
  document.body.classList.toggle('scoped', rig.scopeAmount > 0.5);
  ui.aimInfo = updateAim();
  ui.armed = armed;
  ui.shopSel = shopSel;
  const stepKey = g ? `${g.phase}/${g.step}/${g.activeId}` : '';
  if (stepKey !== lastStep) {
    if (g?.step === 'itemShop') shopSel = 0;
    if (g?.step === 'moving' && lastStep.includes('/rolling/')) dice.dismiss(0.5);
    if (g?.step !== 'roll') localThrow = localThrow && g?.step === 'rolling';
    lastStep = stepKey;
  }
  const sel = g ? forkSelection(g) : -1;
  if (sel !== lastForkSel) { if (sel >= 0) audio.play('click'); lastForkSel = sel; }
  dice.update(dt);
  effects.update(dt);
  minigames.update(dt);
  ui.mgHud = minigames.hudLine;
  ui.spectating = me?.state.mode === MODE_SPECTATE;
  audio.listener = rig.camera.position;

  // fastest route from my tile to the trophy (board phase only)
  const myTile = g && g.phase === 'board' ? g.players.find((p) => p.id === myId)?.tile ?? -1 : -1;
  ui.trophySteps = env.board.setTrophyPath(myTile, g && g.phase === 'board' ? g.trophyTile : -1);
  const onBoard = g?.phase === 'board' && g.activeId >= 0;
  const activePos = !onBoard ? null : g!.activeId === myId ? renderPos : views.get(g!.activeId) ?? null;
  const forkFrom = g && g.step === 'choosePath' ? g.players.find((p) => p.id === g.activeId)?.tile ?? -1 : -1;
  env.board.update(dt, {
    activePos,
    rolling: !!g && g.step === 'roll' && g.activeId !== myId, // our own die is held in first person
    number: g && (g.step === 'moving' || g.step === 'choosePath') ? g.movesLeft : 0,
    forkFrom,
    choices: g?.choices ?? [],
    selected: sel,
  });

  // spectator view of whoever is on the move (not us)
  const watchId = g && g.phase === 'board' && g.activeId >= 0 && g.activeId !== myId ? g.activeId : -1;
  pip.update(dt, watchId, watchId >= 0 ? views.get(watchId) : undefined, ui.name(watchId), ui.color(watchId));

  // award ceremony at the end of a match: cinematic camera on the podium
  const ck = g?.phase === 'end' ? g.ranking.join(',') : '';
  if (ck !== ceremonyKey) {
    ceremonyKey = ck;
    if (ck && g) ceremony.start(g.ranking.length); else ceremony.stop();
  }
  ceremony.update(dt);
  ui.ceremonyResults = !ceremony.active || ceremony.showResults;
  const wantCams = ceremony.active ? [ceremony.camera] : scene.activeCameras?.includes(ceremony.camera) ? [rig.camera] : null;
  if (wantCams) scene.activeCameras = wantCams;
  rig.setViewmodelVisible(!ceremony.active && !menu.visible);
  const hideCross = ceremony.active || menu.visible;
  if (crosshair.hidden !== hideCross) crosshair.hidden = hideCross;
  // main menu: slow orbit around the backdrop arena
  if (menu.visible) {
    menuT += dt;
    const a = menuT * 0.08;
    rig.camera.position.set(ARENA_ORIGIN.x + Math.sin(a) * 34, ARENA_ORIGIN.y + 13, ARENA_ORIGIN.z + Math.cos(a) * 34);
    rig.camera.setTarget(new Vector3(ARENA_ORIGIN.x, ARENA_ORIGIN.y - 1, ARENA_ORIGIN.z));
  }

  env.update(dt);
  ui.update();
  hud.update(dt, { status: net.status, rtt: net.rtt, engine: engineName, pending: me?.pendingCount ?? 0, correction: me?.lastCorrection ?? 0,
    mouse: `Klicks ${clicksLocal} · gesendet ${clicksSent} · Server: empf. ${net.serverDiag?.fi ?? '-'} verarb. ${net.serverDiag?.fu ?? '-'} · verworfen ${net.serverDiag?.dr ?? '-'} · Queue ${net.serverDiag?.q ?? '-'}\ndpr ${devicePixelRatio} · raw ${input.rawMouse === null ? '?' : input.rawMouse ? 'ja' : 'nein'} · min Δ ${input.minDelta === Infinity ? '-' : input.minDelta.toFixed(2)}`,
  });
  scene.render();
});

// debug handles
Object.assign(window, { scene, engine });
if (input.free) Object.assign(window, { setLook: (y: number, p: number) => { yaw = y; pitch = p; }, getGame: () => game, myId: () => myId, dice, posOf, level });
