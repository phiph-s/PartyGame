import { Color3, Engine, Scene, Vector3, WebGPUEngine, type AbstractEngine } from '@babylonjs/core';
import RAPIER from '@dimforge/rapier3d-compat';
import { grenadeDamage, itemRange, ITEMS, ITEM_RULES, magnetSteal, rayCapsule, tileNeighbours, type ItemId, type Vec3 } from '@party/shared/items.ts';
import { ItemFx } from './world/itemfx.ts';
import { CoinDrops } from './world/coindrops.ts';
import { TILE_RADIUS } from '@party/shared/board.ts';
import { PLAYER_COLORS, TICK_DT } from '@party/shared/constants.ts';
import { BTN_FIRE, quantizeInput } from '@party/shared/input.ts';
import { makeThrow, RULES, type GameEvent, type GameView } from '@party/shared/game.ts';
import { MODE_SCRIPTED, MODE_SPECTATE, MODE_VEHICLE, VEH_CYCLE, VEH_TANK } from '@party/shared/movement.ts';
import { lerpAngle } from '@party/shared/spring.ts';
import type { CameraInput, CameraPose } from './minigames/types.ts';
import { addLevelColliders, buildLevel, initPhysics, levelSpawn } from '@party/shared/level.ts';
import { MAPS } from '@party/shared/maps/index.ts';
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

let level = buildLevel(); // replaced when the room's map changes (see syncMap)
const world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // client copy of the static world, for prediction
let statics = addLevelColliders(world, level);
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
/** camera is not first person this frame (minigame camera / vehicle): draw our own figure */
let thirdPerson = false, camCrosshair = false;
/** a minigame view showed its own gun this frame (hide the rig's right hand) */
let mgGunInHand = false;
/** running minigame (id:seed), to clean up arena decals when it changes */
let lastArenaKey = '';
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
let chaseHd = 0, chaseOn = false;
const camTarget = new Vector3();

/** default camera in a vehicle: chase cam behind karts and cycles, top-down above tanks */
function vehicleCamera(me: CameraInput): CameraPose | null {
  const s = me.state;
  if (s.mode !== MODE_VEHICLE || !s.vc) { chaseOn = false; return null; }
  const p = me.pos;
  if (s.vc === VEH_TANK) return { pos: { x: p.x, y: p.y + 24, z: p.z - 10 }, target: p, fov: 1.1 };
  if (!chaseOn) { chaseHd = s.hd; chaseOn = true; }
  chaseHd = lerpAngle(chaseHd, s.hd, 1 - Math.exp(-7 * me.dt));
  const sn = Math.sin(chaseHd), cs = Math.cos(chaseHd);
  const back = s.vc === VEH_CYCLE ? 5.5 : 4.8, boostFov = s.bt > 0 ? 0.18 : 0;
  return {
    pos: { x: p.x - sn * back, y: p.y + 2.1, z: p.z - cs * back },
    target: { x: p.x + sn * 4, y: p.y + 0.5, z: p.z + cs * 4 },
    fov: 1.7 + boostFov,
  };
}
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
const minigames = new MinigameHost(scene, env.shadow, world, {
  scene, shadow: env.shadow,
  get myId() { return myId; },
  posOf: (id) => posOf(id),
  figure: (id) => figures.get(id),
  eye: () => ({ pos: rig.camera.position, dir: lookDir() }),
  name: (id) => ui.name(id),
  color: (id) => ui.color(id),
  audio, effects,
  hitmarker: (head?: boolean) => showHitmarker(head),
  cooldown: (r: number) => { cooldownNow = r; cooldownSet = true; },
  aiming: () => input.aimHeld(),
  gunInHand: () => { mgGunInHand = true; },
  send: (d: unknown) => net.sendGame({ a: 'mgMsg', d }),
  hotbar: (slots, active = -1) => { ui.mgHotbar = slots ? { slots, active } : null; },
}, () => remotes.serverTick());
minigames.onEnter = (y) => { yaw = y; pitch = 0.12; };
minigames.onOut = () => { setDeadOverlay(true, '❌ Ausgeschieden', 'Du schaust jetzt zu'); deadUntil = performance.now() + 1800; };
const hurtEl = document.getElementById('hurt')!;
const hitEl = document.getElementById('hitmarker')!;
const deadEl = document.getElementById('dead')!;
let deadUntil = 0;
/** grey screen + red vignette + text while we are dead / just got eliminated */
function setDeadOverlay(on: boolean, title = '', sub = '') {
  deadEl.hidden = !on;
  canvas.classList.toggle('dead', on);
  if (on) { deadEl.querySelector('h2')!.textContent = title; deadEl.querySelector('p')!.textContent = sub; }
}
const cooldownEl = document.getElementById('cooldown')!;
let cooldownNow = 0, cooldownSet = false, cooldownWas = 0;
/** cooldown ring around the crosshair (set by minigames each frame) */
function applyCooldown() {
  const show = cooldownSet;
  if (cooldownEl.hidden === show) cooldownEl.hidden = !show;
  if (show) {
    cooldownEl.style.setProperty('--p', String(cooldownNow));
    cooldownEl.classList.toggle('cooling', cooldownNow > 0);
    // flash when it becomes ready again
    if (cooldownWas > 0 && cooldownNow <= 0) { cooldownEl.classList.remove('ready'); void cooldownEl.offsetWidth; cooldownEl.classList.add('ready'); }
  }
  cooldownWas = show ? cooldownNow : 0;
  cooldownSet = false;
}
/** X around the crosshair when our shot hits; red and bigger for head hits */
function showHitmarker(head = false) {
  hitEl.className = '';
  void hitEl.offsetWidth; // restart the animation
  hitEl.className = head ? 'show head' : 'show';
}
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
/** how long shot lines stay visible (seconds): long rifle lines show where shots came from */
const TRACER_LIFE: Partial<Record<ItemId, number>> = { rifle: 3, shotgun: 1.2, magnet: 1.5 };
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
      case 'item': audio.play(e.from === 'special' ? 'specialGet' : 'itemGet', { at: e.id === myId ? undefined : posOf(e.id), gain: e.id === myId ? 1 : 0.6 }); break;
      case 'shot': {
        const own = e.id === myId;
        const o = own ? rig.muzzle() : e.o;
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
          if (id === myId) { rig.kick(1.5); rig.land(-10); if (e.item !== 'magnet') hurtFlash(count / 3); }
          else figures.get(id)?.hit(Math.min(1.5, 0.5 + count * 0.2));
        }
        if (own && hit.size) {
          const head = e.rays.some((r) => r.hit >= 0 && r.hs);
          showHitmarker(head);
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
        const at = e.id === myId ? undefined : posOf(e.id);
        if (e.item === 'turbo') audio.play('turbo', { at });
        else if (e.item === 'tripleDice') audio.play('tripleDice', { at });
        else if (e.item === 'doubleDice') audio.play('select', { at });
        break;
      }
      case 'throw': {
        const o = e.id === myId ? { x: rig.camera.position.x, y: rig.camera.position.y - 0.15, z: rig.camera.position.z } : e.o;
        itemFx.throwGrenade(o, e.to, e.dur);
        audio.play('grenadeThrow', { at: e.id === myId ? undefined : e.o });
        if (e.id === myId) rig.fire();
        break;
      }
      case 'blast': {
        itemFx.explosion(e.at, e.radius, e.item === 'meteor');
        audio.play('explosion', { at: e.at, gain: e.item === 'meteor' ? 0.7 : 1 });
        const me = posOf(myId);
        if (me && Math.hypot(me.x - e.at.x, me.z - e.at.z) < 14) rig.land(-8);
        for (const id of e.hits) {
          if (id === myId) hurtFlash(0.8);
          else figures.get(id)?.hit(1.2);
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
        const id = e.id;
        const o = id === myId ? { x: rig.camera.position.x, y: rig.camera.position.y - 0.2, z: rig.camera.position.z } : e.o;
        itemFx.boomerang(o, e.d, e.len, () => { const p = posOf(id); return p && { x: p.x, y: p.y + 0.3, z: p.z }; });
        audio.play('boomerang', { at: id === myId ? undefined : e.o });
        if (id === myId) rig.fire();
        for (const h of e.hits) figures.get(h)?.hit(0.6);
        break;
      }
      case 'rocket': {
        const id = e.id;
        rockets.set(id, performance.now() + e.dur * 1000);
        audio.play('turbo', { at: id === myId ? undefined : posOf(id), pitch: 0.7 });
        audio.play('explosion', { at: id === myId ? undefined : posOf(id), gain: 0.35 });
        if (id === myId) rig.land(-10);
        break;
      }
      case 'warp': {
        const a = level.board.nodes[e.from], b = level.board.nodes[e.to];
        itemFx.pillar({ x: a.x, y: a.y + 1, z: a.z }, 'violet');
        setTimeout(() => itemFx.pillar({ x: b.x, y: b.y + 1, z: b.z }, 'violet'), 450);
        audio.play('warp', { at: e.id === myId ? undefined : a });
        break;
      }
      case 'swap': {
        const a = e.a, b = e.b;
        itemFx.swap(() => posOf(a), () => posOf(b));
        audio.play('swap', { at: a === myId || b === myId ? undefined : posOf(a) });
        break;
      }
      case 'itemSteal': {
        const from = e.from, to = e.to;
        itemFx.orbFlight(() => posOf(from), () => posOf(to), 0.9, () => audio.play('itemGet', { at: to === myId ? undefined : posOf(to), gain: 0.7 }));
        audio.play('itemSteal', { at: from === myId || to === myId ? undefined : posOf(to) });
        break;
      }
      case 'tornado': {
        const a = level.board.nodes[e.from], b = level.board.nodes[e.to];
        if (a && b) itemFx.tornado({ x: a.x, y: a.y, z: a.z }, { x: b.x, y: b.y, z: b.z });
        audio.play('tornado', { gain: 0.9 });
        break;
      }
      case 'shield': audio.play(e.on ? 'shieldUp' : 'shieldDown', { at: e.id === myId ? undefined : posOf(e.id) }); break;
      case 'blocked': itemFx.shieldFlash(e.id, posOf(e.id)); audio.play('shieldHit', { at: e.id === myId ? undefined : posOf(e.id) }); break;
      case 'fizzle': if (e.id === myId) audio.play('fizzle'); break;
      case 'coinDrop': {
        coinDrops.dropped(e.o, e.drops);
        audio.play('coinLoss', { at: e.o, gain: e.id === myId ? 1 : 0.8, pitch: 1.2 });
        if (e.id === myId) ui.toastSelf(`💸 ${e.drops.length} 🪙 verloren – sie liegen jetzt am Boden`);
        break;
      }
      case 'coinPick': {
        const at = coinDrops.posOf(e.i), id = e.id;
        if (at) effects.coinFlight(() => at, () => { const p = posOf(id); return p ?? at; }, 1, () => {});
        break;
      }
      case 'coins': audio.play(e.delta > 0 ? 'coin' : 'coinLoss', { at: posOf(e.id), gain: e.id === myId ? 1 : 0.7 }); break;
      case 'hp':
        audio.play(e.delta < 0 ? 'damage' : 'heal', { at: posOf(e.id) });
        if (e.delta < 0) {
          // make every HP loss visible: red screen edge for us, hit flash on the figure for others
          if (e.id === myId) { hurtFlash(Math.min(1, -e.delta / 15)); rig.land(-6); }
          else figures.get(e.id)?.hit(Math.min(1.5, -e.delta / 10));
          // blood from the body (damage tile spikes, traps, blasts; shots add their own spray)
          const bp = posOf(e.id);
          if (bp) effects.impactBody({ x: bp.x, y: bp.y - 0.2, z: bp.z }, { x: 0, y: 0.6, z: 0 }, Math.min(1.5, -e.delta / 10));
        }
        break;
      case 'trophy': {
        audio.play('trophy');
        const pos = posOf(e.id);
        if (pos) effects.confetti(pos);
        if (e.id !== myId) { const id = e.id; effects.trophyOver(() => posOf(id)); }
        break;
      }
      case 'death': {
        audio.play('death');
        effects.clearBody(e.id);
        const dp = posOf(e.id);
        if (dp) effects.impactBody({ x: dp.x, y: dp.y, z: dp.z }, { x: 0, y: 1, z: 0 }, 1.6);
        if (e.id === myId) { rig.die(); setDeadOverlay(true, '💀 Besiegt!', 'Auf zum Friedhof …'); deadUntil = performance.now() + 2300; }
        else figures.get(e.id)?.die();
        break;
      }
      case 'turn': audio.play(e.id === myId ? 'turn' : 'turnOther'); break;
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
    if (me) me.initialized = false; // the server moved us onto the new map's spawn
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

const net = new Net(
  {
    onMessage(msg) {
      if (menu.visible) return; // left already
      switch (msg.t) {
        case 'welcome':
          if (!me || me.id !== msg.id) me = new LocalPlayer(world, msg.id, (i) => levelSpawn(level, i));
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
          syncMap(msg.g);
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
  blockedKey = '\u0000';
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
  const nope = () => { audio.play('coinLoss', { gain: 0.4 }); return true; };
  if (def.aim === 'ray') {
    // targeted specials only fire with someone in the crosshair (they would fizzle anyway)
    if ((item === 'swapper' || item === 'thief') && aimTarget < 0) return nope();
    const tp = g.players.find((p) => p.id === aimTarget), mine = g.players.find((p) => p.id === myId);
    if (item === 'swapper' && tp && !tp.shield && tp.tile === mine?.tile) return nope();
    const c = rig.camera.position;
    net.sendGame({ a: 'useItem', slot: armed, aim: { o: { x: c.x, y: c.y, z: c.z }, d: lookDir() } });
    // instant local feedback; hits come from the server
    if (item === 'shotgun' || item === 'rifle' || item === 'magnet') { audio.play(item); rig.kick(item === 'shotgun' ? 1.6 : 1); }
    else if (item !== 'boomerang') { audio.play('select'); rig.kick(0.5); }
  } else if (def.aim === 'tile') {
    if (aimTile < 0) return nope();
    net.sendGame({ a: 'useItem', slot: armed, tile: aimTile });
    if (item === 'trap' || item === 'meteor') rig.fire();
  } else {
    if (item === 'medkit' && (g.players.find((p) => p.id === myId)?.hp ?? 0) >= RULES.maxHp) { ui.aimInfo = ''; return nope(); }
    net.sendGame({ a: 'useItem', slot: armed });
    audio.play('select');
  }
  armed = -1;
  return true;
}
const crosshair = document.getElementById('crosshair')!;
const scopeEl = document.getElementById('scope')!;
const aimRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

/** Per frame while an item is armed: find what we're aiming at, for feedback only. */
function updateAim(): string {
  aimTarget = -1;
  aimTile = -1;
  let arcFrom: Vec3 | null = null, arcTo: Vec3 | null = null;
  let dangerTiles: number[] = [];
  let dangerArea: { at: Vec3; radius: number } | null = null;
  const item = armed >= 0 ? myItems()[armed] : undefined;
  const def = item ? ITEMS[item] : undefined;
  let cls = '';
  let info = '';
  if (item && def && def.aim !== 'none') {
    const c = rig.camera.position, d = lookDir();
    const o = { x: c.x, y: c.y, z: c.z };
    const range = itemRange(item);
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
        const w = ITEM_RULES.boomerang.width + 0.4;
        const n = [...views].filter(([id, v]) => id !== myId && game?.players.some((p) => p.id === id) && (() => { const t = rayCapsule(o, d, v, w); return t >= 0 && t <= wall; })()).length;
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
        best = t; aimTile = n.id;
      }
      const n = aimTile >= 0 ? level.board.nodes[aimTile] : null;
      const blocked = !n || n.type === 'graveyard' || (item === 'trap' && (n.type === 'start' || !!game?.traps.some((tr) => tr.tile === aimTile)));
      if (blocked) { info = n ? 'Hier geht das nicht' : 'Schau auf ein Feld'; aimTile = -1; }
      else if (item === 'grenade') {
        const to = { x: n.x, y: n.y + 0.1, z: n.z };
        arcFrom = { x: o.x, y: o.y - 0.15, z: o.z }; arcTo = to;
        dangerArea = { at: to, radius: ITEM_RULES.grenade.radius };
        const hit = (game?.players ?? []).filter((p) => { const v = posOf(p.id); return v && grenadeDamage(Math.hypot(v.x - to.x, v.z - to.z)) > 0; });
        const self = hit.some((p) => p.id === myId);
        info = `💣 ${hit.length ? hit.filter((p) => p.id !== myId).map((p) => ui.name(p.id)).join(', ') || '–' : 'Niemand'} im Radius${self ? ' · ⚠ DU AUCH!' : ''}`;
      } else if (item === 'meteor') {
        dangerTiles = [n.id, ...tileNeighbours(level.board, n.id)];
        const hit = (game?.players ?? []).filter((p) => dangerTiles.includes(p.tile));
        const self = hit.some((p) => p.id === myId);
        info = `☄️ ${dangerTiles.length} Felder · ${hit.filter((p) => p.id !== myId).map((p) => ui.name(p.id)).join(', ') || 'niemand'} getroffen${self ? ' · ⚠ DU AUCH!' : ''}`;
      } else info = `Falle auf dieses Feld legen (${Math.round(best)} m)`;
    }
  }
  itemFx.arcPreview(arcFrom, arcTo);
  itemFx.dangerPreview(dangerTiles, dangerArea);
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
    if (e.mapNext) {
      const ids = MAPS.map((m) => m.id);
      net.sendGame({ a: 'map', id: ids[(ids.indexOf(g.mapId) + 1) % ids.length] });
      audio.play('click');
    }
  }
  // minigame vote / Spielwahl: 1-3 (D-pad) picks an option
  if (g.mgVote && e.slot >= 0 && e.slot < g.mgVote.options.length
    && (g.mgVote.chooser >= 0 ? g.mgVote.chooser === myId : g.players.some((p) => p.id === myId))) {
    if (g.mgVote.votes[myId] !== e.slot) { net.sendGame({ a: 'mgVote', choice: e.slot }); audio.play('select'); }
  }
  if (g.phase === 'minigame') {
    if (e.action) minigames.action('fire');
    if (e.back) minigames.action('alt');
    if (e.slot >= 0 && !g.mgVote) minigames.action('slot', e.slot);
    if (e.wheel) minigames.action('cycle', e.wheel);
    if (e.cancel) minigames.action('cycle', 1);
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
        const side = g.diceCount > 1 ? (i - (g.diceCount - 1) / 2) * 0.28 / Math.max(1, g.diceCount - 1) * (g.diceCount > 2 ? 1.6 : 1) : 0;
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
let lastAimSent = '';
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
    // a minigame may aim for us (top-down cursor): override the yaw that goes into the input
    const aimYaw = minigames.aimYaw({ pos: renderPos, state: me.state, yaw, pitch, dt, dYaw: look.yaw, dPitch: look.pitch });
    while (acc >= TICK_DT && n++ < 8) {
      const f = quantizeInput({ seq: ++seq, ...input.sampleTick(), yaw: aimYaw ?? yaw, pitch });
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
    // minigame / vehicle camera instead of first person
    const camIn: CameraInput = { pos: renderPos, state: me.state, yaw, pitch, dt, dYaw: look.yaw, dPitch: look.pitch };
    let pose = minigames.camera(camIn);
    if (pose === undefined) pose = vehicleCamera(camIn);
    thirdPerson = !!pose && !ceremony.active && !menu.visible;
    camCrosshair = !!pose?.crosshair;
    if (pose && thirdPerson) {
      rig.camera.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
      rig.camera.setTarget(camTarget.set(pose.target.x, pose.target.y, pose.target.z));
      if (pose.fov) rig.camera.fov = pose.fov;
    }
    footsteps.update(myId, renderPos, me.state, dt, true);
  }

  // third person: our own figure follows the predicted state, not the delayed server one
  if (thirdPerson && me && views.has(myId)) {
    const st = me.state;
    views.set(myId, {
      x: renderPos.x, y: renderPos.y, z: renderPos.z, vx: st.vx, vy: st.vy, vz: st.vz, yaw: st.yaw, pitch: st.pitch,
      grounded: st.grounded, connected: true, mode: st.mode, hd: st.hd, vc: st.vc, bt: st.bt,
    });
  }
  for (const [id, v] of views) {
    if (id === myId && !ceremony.active && !thirdPerson) continue;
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
    if (views.has(id) && views.get(id)!.mode !== MODE_SPECTATE && (id !== myId || ceremony.active || thirdPerson)) continue;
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
  rocketTrails();
  effects.update(dt);
  itemFx.setShields((g?.phase === 'board' ? g.players : []).filter((p) => p.shield).map((p) => ({ id: p.id, pos: posOf(p.id), own: p.id === myId })));
  itemFx.update(dt);
  if (g?.phase === 'board') coinDrops.sync(g.drops ?? [], (id) => ui.color(id), g.round); else coinDrops.sync([], () => '#fff', 0);
  coinDrops.update(dt);
  // a minigame starts or ends: wipe blood and bullet holes in the sky arenas (the board keeps its marks)
  const mgKey = g?.mg ? `${g.mg.id}:${g.mg.seed}` : '';
  if (mgKey !== lastArenaKey) {
    lastArenaKey = mgKey;
    ui.mgHotbar = null;
    effects.clearDecals(ARENA_ORIGIN.y - 30);
    for (const id of figures.keys()) effects.clearBody(id);
  }
  minigames.update(dt);
  applyCooldown();
  rig.setRightHandHidden(mgGunInHand);
  mgGunInHand = false;
  if (deadUntil && performance.now() > deadUntil) { deadUntil = 0; rig.revive(); setDeadOverlay(false); }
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
  pip.update(dt, watchId, watchId >= 0 ? views.get(watchId) : undefined, ui.name(watchId), ui.color(watchId), g?.aim ?? null);
  for (const [id, f] of figures) f.setPipHidden(id === watchId);
  // tell the server what we hold / aim with on our turn (others see it in their first-person PiP)
  const aimNow = g && g.phase === 'board' && g.activeId === myId && armedItem ? `${armedItem}:${input.aimHeld() ? 1 : 0}` : '';
  if (aimNow !== lastAimSent && g?.activeId === myId) {
    lastAimSent = aimNow;
    net.sendGame({ a: 'aim', item: armedItem ?? null, ads: aimNow.endsWith(':1') });
  }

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
  rig.setViewmodelVisible(!ceremony.active && !menu.visible && !rig.dead && !thirdPerson);
  const hideCross = ceremony.active || menu.visible || (thirdPerson && !camCrosshair);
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
if (input.free) Object.defineProperty(window, 'level', { get: () => level, configurable: true });
if (input.free) Object.assign(window, { setLook: (y: number, p: number) => { yaw = y; pitch = p; }, getGame: () => game, myId: () => myId, dice, posOf, itemFx, env });
