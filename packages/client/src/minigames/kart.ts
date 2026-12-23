import { renderHint } from '../glyphs.ts';
import { Color3, Mesh, MeshBuilder, StandardMaterial, type InstancedMesh } from '@babylonjs/core';
import { ITEM_NAMES, KART_LAPS, KART_TRACK } from '@party/shared/minigames/kart.ts';
import { trackAt } from '@party/shared/minigames/timetrial-track.ts';
import { Boom } from './coinrain.ts';
import { KartFeel, PlaceBadge, removeKartHudCss, Speedo, Standings } from './kart-hud.ts';
import { RaceHud } from './timetrial.ts';
import { buildTrackMeshes, MeshBuf, type TrackMeshes } from './timetrial-trackmesh.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';
import type { CharState } from '@party/shared/movement.ts';

interface KState { p: number[]; b: number; o: number[]; r: number[] }
interface Ev { k: string; id?: number; i?: number; it?: number; n?: number; place?: number; by?: number; a?: number; b?: number; p?: number; x?: number; y?: number; z?: number; dx?: number; dz?: number }
interface RocketV { mesh: Mesh; i: number; x: number; y: number; z: number; dx: number; dz: number; sx: number; sy: number; sz: number; st: number; live: boolean; trail: number }

const ROCKET_SPEED = 42;

/** own flat item icons (crisp at any size, no emoji font needed) */
const SVG = (body: string) => `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">${body}</svg>`;
const ITEM_SVG = [
  '',
  // Turbo: chunky lightning bolt
  SVG('<path d="M37 4 13 36h15l-5 24 28-34H35l6-22z" fill="#ffd34d" stroke="#7a4b00" stroke-width="3.5" stroke-linejoin="round"/>'
    + '<path d="M34 10 20 31h9" fill="none" stroke="#fff6c9" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  // Ölfleck: glossy purple drop over a puddle
  SVG('<ellipse cx="32" cy="52" rx="24" ry="7" fill="#2b2140" stroke="#120c1f" stroke-width="3"/>'
    + '<path d="M32 6C24 20 16 28 16 37a16 16 0 0 0 32 0c0-9-8-17-16-31z" fill="#4a3770" stroke="#120c1f" stroke-width="3.5" stroke-linejoin="round"/>'
    + '<path d="M24 34c0 5 3 9 7 10" fill="none" stroke="#c9a2ff" stroke-width="3.5" stroke-linecap="round"/>'),
  // Rakete: red rocket, diagonal, with fins and a flame
  SVG('<g transform="rotate(45 32 32)"><path d="M26 46c0 6 3 12 6 14 3-2 6-8 6-14z" fill="#ff9f40" stroke="#8a2a00" stroke-width="2.5" stroke-linejoin="round"/>'
    + '<path d="M24 40 15 48l1-12 8-6zM40 40l9 8-1-12-8-6z" fill="#3b3f5c" stroke="#15172a" stroke-width="2.5" stroke-linejoin="round"/>'
    + '<path d="M32 3c-7 7-9 17-9 26v15h18V29c0-9-2-19-9-26z" fill="#ff4d3a" stroke="#6e1208" stroke-width="3" stroke-linejoin="round"/>'
    + '<path d="M26.5 12h11c-1.5-3-3.2-6-5.5-8.5-2.3 2.5-4 5.5-5.5 8.5z" fill="#f4f4f4"/>'
    + '<circle cx="32" cy="24" r="4.5" fill="#7fd1ff" stroke="#6e1208" stroke-width="2.5"/></g>'),
];

const SLOT_CSS = `
.kslot { position: fixed; right: 22px; bottom: 22px; width: 116px; height: 116px; pointer-events: none; z-index: 6;
  font-family: var(--font, system-ui, sans-serif); color: #fff; text-align: center; }
.kslot .box { position: absolute; inset: 0; border-radius: 26px; background: var(--panel-strong, rgba(14,26,48,.88));
  box-shadow: var(--lift, 0 8px 24px rgba(0,0,0,.28)), inset 0 0 0 3px rgba(255,255,255,.16); transition: box-shadow .2s, opacity .2s; }
.kslot .box::before { content: ''; position: absolute; inset: 9px; border-radius: 19px; background: rgba(255,255,255,.05);
  box-shadow: inset 0 0 0 2px rgba(255,255,255,.08); }
.kslot .ic { position: absolute; inset: 18px; filter: drop-shadow(0 4px 0 rgba(0,0,0,.35)); }
.kslot .q { position: absolute; inset: 0; display: grid; place-items: center; font-size: 46px; font-weight: 700; color: rgba(255,255,255,.18); }
.kslot .name { position: absolute; left: 50%; bottom: -12px; transform: translateX(-50%); white-space: nowrap; font-size: 15px; font-weight: 700;
  padding: 1px 10px; border-radius: 999px; background: var(--panel-strong, rgba(14,26,48,.88)); box-shadow: inset 0 0 0 2px rgba(255,255,255,.14); }
.kslot .hint { position: absolute; left: 50%; top: -15px; transform: translateX(-50%); white-space: nowrap; font-size: 13px; font-weight: 700;
  padding: 1px 10px; border-radius: 999px; background: #ffd34d; color: #3a2500; box-shadow: 0 3px 0 rgba(0,0,0,.3);
  animation: kslotHint 1s ease-in-out infinite; }
.kslot.empty .box { opacity: .55; }
.kslot.empty .name, .kslot.empty .hint, .kslot.rolling .hint, .kslot.rolling .name { display: none; }
.kslot.full .box { box-shadow: var(--lift, 0 8px 24px rgba(0,0,0,.28)), inset 0 0 0 3px #ffd34d, 0 0 22px rgba(255,211,77,.45); }
.kslot.rolling .box { box-shadow: var(--lift, 0 8px 24px rgba(0,0,0,.28)), inset 0 0 0 3px #fff, 0 0 26px rgba(255,255,255,.4); }
.kslot.rolling .ic { filter: blur(.6px) drop-shadow(0 4px 0 rgba(0,0,0,.35)); }
.kslot .pop { animation: kslotPop .32s cubic-bezier(.2,1.8,.4,1); }
.kslot .tick { animation: kslotTick .09s ease-out; }
.kslot .used { animation: kslotUse .38s ease-out forwards; }
.kslot .flash { position: absolute; inset: -6px; border-radius: 32px; background: radial-gradient(circle, rgba(255,255,255,.95), rgba(255,211,77,0) 70%); opacity: 0; }
.kslot .flash.go { animation: kslotFlash .4s ease-out; }
@keyframes kslotPop { 0% { transform: scale(.4); } 100% { transform: scale(1); } }
@keyframes kslotTick { 0% { transform: translateY(-14px); opacity: .4; } 100% { transform: none; opacity: 1; } }
@keyframes kslotUse { 0% { transform: scale(1); opacity: 1; } 35% { transform: scale(1.35); opacity: 1; } 100% { transform: scale(.2) translateY(-30px); opacity: 0; } }
@keyframes kslotFlash { 0% { opacity: 1; transform: scale(.7); } 100% { opacity: 0; transform: scale(1.5); } }
@keyframes kslotHint { 0%, 100% { transform: translateX(-50%) translateY(0); } 50% { transform: translateX(-50%) translateY(-3px); } }
`;

/** Item slot bottom right: big icon in a rounded box, a short roulette on pickup, a pop when used. */
class ItemSlot {
  root = document.createElement('div');
  private ic = document.createElement('div');
  private q = document.createElement('div');
  private name = document.createElement('div');
  private hint = document.createElement('div');
  private flash = document.createElement('div');
  private shown = -1;
  private roll = 0; // remaining roulette time
  private rollNext = 0;
  private rollIdx = 1;
  private target = 0;
  private usedT = 0;
  onTick: (() => void) | null = null;
  onLand: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    if (!document.getElementById('kslot-css')) {
      const css = document.createElement('style');
      css.id = 'kslot-css';
      css.textContent = SLOT_CSS;
      document.head.append(css);
    }
    this.root.className = 'kslot empty';
    const box = document.createElement('div');
    box.className = 'box';
    this.q.className = 'q'; this.q.textContent = '?';
    this.ic.className = 'ic';
    this.name.className = 'name';
    this.hint.className = 'hint'; this.hint.append(renderHint('Klick'));
    this.flash.className = 'flash';
    this.root.append(box, this.flash, this.q, this.ic, this.name, this.hint);
    parent.append(this.root);
  }
  private restart(el: HTMLElement, cls: string) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
  private show(it: number, anim: 'pop' | 'tick' | '') {
    this.ic.innerHTML = ITEM_SVG[it] ?? '';
    this.ic.classList.remove('used');
    if (anim) this.restart(this.ic, anim);
    this.shown = it;
  }
  /** a box was picked up: spin through the icons, land on `it` */
  pick(it: number) {
    if (this.roll > 0) return;
    this.target = it;
    this.roll = 1.0; this.rollNext = 0; this.usedT = 0;
    this.root.className = 'kslot rolling';
    this.q.style.display = 'none';
  }
  /** the held item was fired */
  use() {
    if (this.shown <= 0 && !this.roll) return;
    this.roll = 0; this.target = 0;
    this.restart(this.ic, 'used');
    this.restart(this.flash, 'go');
    this.usedT = 0.38;
    this.root.className = 'kslot empty';
    this.q.style.display = 'none';
  }
  /** every frame with the authoritative held item (0 = none) */
  update(dt: number, item: number, visible: boolean) {
    this.root.style.display = visible ? '' : 'none';
    if (this.roll > 0) {
      if (!item) { this.roll = 0; } // used (or lost) mid-spin
      else {
        this.target = item;
        this.roll -= dt; this.rollNext -= dt;
        if (this.roll <= 0) { this.roll = 0; this.land(); return; }
        if (this.rollNext <= 0) {
          // slows down towards the end
          this.rollNext = 0.06 + (1 - this.roll) * 0.12;
          this.rollIdx = this.rollIdx % 3 + 1;
          this.show(this.rollIdx, 'tick');
          this.onTick?.();
        }
        return;
      }
    }
    if (this.usedT > 0) { this.usedT -= dt; if (this.usedT > 0) return; }
    if (item !== this.shown || (item && !this.root.classList.contains('full'))) {
      if (item && this.shown <= 0) { this.pick(item); return; } // got one (state came before the event)
      if (item) { this.target = item; this.land(false); }
      else if (this.shown !== 0) { this.ic.innerHTML = ''; this.shown = 0; this.root.className = 'kslot empty'; this.q.style.display = ''; }
    }
  }
  private land(sound = true) {
    this.show(this.target, 'pop');
    this.name.textContent = ITEM_NAMES[this.target] ?? '';
    this.root.className = 'kslot full';
    this.q.style.display = 'none';
    if (sound) this.onLand?.();
  }
  dispose() { this.root.remove(); }
}

/**
 * Kart-Chaos view: track meshes, spinning item boxes, oil slicks, homing rockets (shared), race HUD +
 * item slot per local player (split-screen ready: SeatView; the chase cam is the seat's default
 * vehicle camera, firing the item goes to the server through each seat's own input stream).
 */
export function createKartView(): MinigameView {
  const K = KART_TRACK;
  let tm: TrackMeshes | null = null;
  let boom: Boom | null = null;
  const mats: StandardMaterial[] = [];
  const own: Mesh[] = [];
  const boxes: { inst: InstancedMesh; x: number; y: number; z: number; off: boolean; pop: number; phase: number }[] = [];
  const oils = new Map<number, InstancedMesh>();
  let oilProto: Mesh | null = null;
  const rockets: RocketV[] = [];
  let racers = 1, t = 0;
  /** debug (?free): fake item pickups per seat for headless screenshots */
  const debugItem = new Map<number, (it: number) => void>();

  const mat = (ctx: MgViewContext, hex: string, emissive = 0, unlit = false) => {
    const m = new StandardMaterial('kartMat', ctx.scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c; m.emissiveColor = c.scale(emissive); m.specularColor = new Color3(0.1, 0.1, 0.1);
    m.disableLighting = unlit;
    mats.push(m);
    return m;
  };

  const rocketFor = (i: number) => rockets.find((r) => r.live && r.i === i);
  const spawnRocket = (ctx: MgViewContext, i: number, x: number, y: number, z: number, dx: number, dz: number) => {
    if (rocketFor(i)) return;
    const r = rockets.find((q) => !q.live);
    if (!r) return;
    Object.assign(r, { i, x, y, z, dx, dz, sx: x, sy: y, sz: z, st: ctx.playTime(), live: true, trail: 0 });
    r.mesh.position.set(x, y, z);
    r.mesh.setEnabled(true);
  };
  const killRocket = (i: number) => { const r = rocketFor(i); if (r) { r.live = false; r.mesh.setEnabled(false); } };

  const addOil = (i: number, x: number, y: number, z: number) => {
    if (oils.has(i) || !oilProto) return;
    const m = oilProto.createInstance('kartOil' + i);
    m.position.set(x, y + 0.05, z);
    m.rotation.y = (i * 1.7) % Math.PI;
    m.scaling.setAll(0.2);
    oils.set(i, m);
  };
  const removeOil = (i: number) => { const m = oils.get(i); if (m) { m.dispose(); oils.delete(i); } };

  return {
    mount(ctx) {
      tm = buildTrackMeshes(ctx.scene, K, {
        road: '#555a70', road2: '#5c6178', band: '#ff9f40', under: '#2c3044',
        curbA: '#ff5a5f', curbB: '#f4f4f4', wallA: '#f4f4f4', wallB: '#4aa8ff',
        rock: '#b48a6a', grass: '#9be27a', pad: '#ffb02e', ramp: '#ffd36e',
        cp: '#c9a2ff', banner: '#ffd36e',
      }, 'kart');
      boom = new Boom(ctx.scene);
      // --- item boxes: one rainbow cube, instanced ---
      const mb = new MeshBuf();
      const cols = ['#ff5a5f', '#ffd36e', '#9be27a', '#7fd1ff', '#c9a2ff', '#ff9fd1'].map((h) => Color3.FromHexString(h));
      const s = 0.6;
      const P = (x: number, y: number, z: number): [number, number, number] => [x * s, y * s, z * s];
      mb.quad(P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1), cols[0], [0, 1, 0]);
      mb.quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), cols[1], [0, -1, 0]);
      mb.quad(P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), cols[2], [0, 0, -1]);
      mb.quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), cols[3], [0, 0, 1]);
      mb.quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), cols[4], [-1, 0, 0]);
      mb.quad(P(1, -1, -1), P(1, -1, 1), P(1, 1, 1), P(1, 1, -1), cols[5], [1, 0, 0]);
      const boxProto = mb.build('kartBox', ctx.scene);
      const bm = mat(ctx, '#ffffff', 0.35);
      bm.diffuseColor = Color3.White();
      boxProto.material = bm;
      boxProto.setEnabled(false);
      own.push(boxProto);
      let bi = 0;
      for (const row of K.items) for (const lat of row.lats) {
        const p = trackAt(K, row.d, lat);
        const inst = boxProto.createInstance('kartBoxI');
        inst.position.set(p.x, p.y + 1.1, p.z);
        inst.isPickable = false;
        ctx.shadow.addShadowCaster(inst, false);
        boxes.push({ inst, x: p.x, y: p.y + 1.1, z: p.z, off: false, pop: 1, phase: bi++ * 0.7 });
      }
      // --- oil slick prototype (dark hexagon puddle) ---
      oilProto = MeshBuilder.CreateCylinder('kartOil', { diameter: 2.8, height: 0.05, tessellation: 7 }, ctx.scene);
      oilProto.convertToFlatShadedMesh();
      const om = mat(ctx, '#2b2140', 0.1);
      om.specularColor = new Color3(0.9, 0.8, 1);
      om.specularPower = 24;
      oilProto.material = om;
      oilProto.isPickable = false;
      oilProto.setEnabled(false);
      own.push(oilProto);
      // --- rockets ---
      const rb = new MeshBuf();
      const red = Color3.FromHexString('#ff4d3a'), white = Color3.FromHexString('#f4f4f4'), dark = Color3.FromHexString('#3b3f5c');
      rb.box(0, 0, 0, 0, 0.22, 0.22, 0.6, red, red.scale(0.85));
      rb.box(0, 0, 0.72, 0, 0.15, 0.15, 0.14, white);
      rb.box(0, 0, -0.55, 0, 0.45, 0.04, 0.12, dark);
      rb.box(0, 0, -0.55, 0, 0.04, 0.35, 0.12, dark);
      const rm = mat(ctx, '#ffffff', 0.25);
      for (let i = 0; i < 10; i++) {
        const m = rb.build('kartRocket', ctx.scene);
        m.material = rm;
        m.setEnabled(false);
        own.push(m);
        rockets.push({ mesh: m, i: -1, x: 0, y: 0, z: 0, dx: 0, dz: 1, sx: 0, sy: 0, sz: 0, st: 0, live: false, trail: 0 });
      }
      if (new URLSearchParams(location.search).has('free')) {
        Object.assign(window, { kartItem: (it: number, seat = 0) => debugItem.get(seat)?.(it) });
      }
    },

    state(ctx, s) {
      const st = s as KState;
      racers = st.p.length / 4;
      for (let i = 0; i < boxes.length; i++) {
        const off = (st.b & (1 << i)) !== 0;
        if (boxes[i].off && !off) boxes[i].pop = 0;
        boxes[i].off = off;
      }
      const seen = new Set<number>();
      for (let k = 0; k < st.o.length; k += 4) { seen.add(st.o[k]); addOil(st.o[k], st.o[k + 1], st.o[k + 2], st.o[k + 3]); }
      for (const i of [...oils.keys()]) if (!seen.has(i)) removeOil(i);
      const now = ctx.playTime();
      const live = new Set<number>();
      for (let k = 0; k < st.r.length; k += 6) {
        const i = st.r[k];
        live.add(i);
        let r = rocketFor(i);
        if (!r) { spawnRocket(ctx, i, st.r[k + 1], st.r[k + 2], st.r[k + 3], st.r[k + 4], st.r[k + 5]); r = rocketFor(i); }
        if (r) { r.sx = st.r[k + 1]; r.sy = st.r[k + 2]; r.sz = st.r[k + 3]; r.dx = st.r[k + 4]; r.dz = st.r[k + 5]; r.st = now; }
      }
      for (const r of rockets) if (r.live && !live.has(r.i) && now - r.st > 0.5) killRocket(r.i);
    },

    /** shared side: world visuals + sounds of remote players (a local player's own sounds: its SeatView) */
    event(ctx, e) {
      const ev = e as Ev;
      const remote = ev.id === undefined || !ctx.isLocal(ev.id);
      const at = ev.id !== undefined ? ctx.posOf(ev.id) : undefined;
      const there = (gain: number) => ({ at, gain: gain * 0.45 });
      const flinch = remote || ctx.locals().length > 1; // a local player's figure only shows in the other seats
      switch (ev.k) {
        case 'boost': if (remote) ctx.audio.play('turbo', { ...there(0.5), pitch: 0.8 }); break;
        case 'jump': if (remote) ctx.audio.play('hop', { ...there(0.7), pitch: 0.6 }); break;
        case 'box': {
          const b = ev.i !== undefined ? boxes[ev.i] : undefined;
          if (b) { b.off = true; ctx.effects.spawn('spark', b, { x: 0, y: 3, z: 0 }, 0.25, 0.4, 6, 1); }
          if (remote) ctx.audio.play('tick', there(0.5));
          break;
        }
        case 'use': if (remote) ctx.audio.play('turbo', { ...there(0.8), pitch: 0.8 }); break;
        case 'oil':
          if (ev.i !== undefined && ev.x !== undefined) addOil(ev.i, ev.x, ev.y!, ev.z!);
          if (remote) ctx.audio.play('trapSet', { ...there(0.7), pitch: 0.6 });
          break;
        case 'oilGone': if (ev.i !== undefined) removeOil(ev.i); break;
        case 'oilHit':
          if (ev.i !== undefined) removeOil(ev.i);
          if (at) for (let k = 0; k < 6; k++) ctx.effects.spawn('smoke', at, { x: (Math.random() - 0.5) * 4, y: 2 + Math.random() * 2, z: (Math.random() - 0.5) * 4 }, 0.5, 0.7, -1, 2);
          if (remote) ctx.audio.play('trapHit', { ...there(0.8), pitch: 0.55 });
          if (flinch && ev.id !== undefined) ctx.figure(ev.id)?.hit(1.2);
          break;
        case 'rk':
          if (ev.i !== undefined && ev.x !== undefined) spawnRocket(ctx, ev.i, ev.x, ev.y!, ev.z!, ev.dx!, ev.dz!);
          if (remote) ctx.audio.play('grenadeThrow', { ...there(0.8), pitch: 0.6 });
          break;
        case 'rkHit': case 'rkGone': {
          if (ev.i !== undefined) killRocket(ev.i);
          const p = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
          boom?.fire(p, ev.k === 'rkHit' ? 1.4 : 0.8);
          ctx.audio.play('explosion', { at: p, gain: ev.k === 'rkHit' ? 0.9 : 0.4 });
          if (ev.k === 'rkHit' && flinch && ev.id !== undefined) ctx.figure(ev.id)?.hit(1.8);
          break;
        }
        case 'fin':
          if (at) ctx.effects.confetti(at);
          if (remote) ctx.audio.play('reveal', { gain: 0.4, pitch: 0.75 });
          break;
        case 'bump': {
          const p = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
          ctx.audio.play('land', { at: p, gain: 0.25 + Math.min(0.45, (ev.p ?? 0) * 0.06), pitch: 1.25 });
          for (let k = 0; k < 4; k++) ctx.effects.spawn('spark', p, { x: (Math.random() - 0.5) * 3, y: 1 + Math.random() * 2, z: (Math.random() - 0.5) * 3 }, 0.08, 0.25, 5, 2);
          break;
        }
      }
    },

    update(ctx, dt) {
      t += dt;
      boom?.update(dt);
      if (tm) { const k = 0.5 + 0.5 * Math.sin(t * 9); tm.glowMat.emissiveColor.set(1, 0.55 + 0.3 * k, 0.1 + 0.2 * k); }
      // item boxes: spin + bob, pop back in
      for (const b of boxes) {
        if (b.off) { b.inst.setEnabled(false); continue; }
        b.inst.setEnabled(true);
        b.pop = Math.min(1, b.pop + dt * 3);
        const k = b.pop < 1 ? 1 + Math.sin(b.pop * Math.PI) * 0.35 : 1;
        b.inst.scaling.setAll(b.pop * k);
        b.inst.position.y = b.y + Math.sin(t * 2.2 + b.phase) * 0.18;
        b.inst.rotation.set(0.5, t * 1.6 + b.phase, 0.35);
      }
      for (const m of oils.values()) if (m.scaling.x < 1) m.scaling.setAll(Math.min(1, m.scaling.x + dt * 5));
      // rockets: extrapolate from the last server position, blend the render position towards it
      const now = ctx.playTime();
      const blend = 1 - Math.exp(-12 * dt);
      for (const r of rockets) {
        if (!r.live) continue;
        const age = Math.min(0.4, now - r.st);
        const tx = r.sx + r.dx * ROCKET_SPEED * age, tz = r.sz + r.dz * ROCKET_SPEED * age;
        r.x += r.dx * ROCKET_SPEED * dt; r.z += r.dz * ROCKET_SPEED * dt;
        r.x += (tx - r.x) * blend; r.y += (r.sy - r.y) * blend; r.z += (tz - r.z) * blend;
        r.mesh.position.set(r.x, r.y, r.z);
        r.mesh.rotation.set(0, Math.atan2(r.dx, r.dz), t * 12);
        r.trail -= dt;
        if (r.trail <= 0) {
          r.trail = 0.035;
          const p = { x: r.x - r.dx * 0.8, y: r.y, z: r.z - r.dz * 0.8 };
          ctx.effects.spawn('fire', p, { x: -r.dx * 3, y: 0.5, z: -r.dz * 3 }, 0.22, 0.25, 0, 3);
          ctx.effects.spawn('smoke', p, { x: (Math.random() - 0.5), y: 0.8, z: (Math.random() - 0.5) }, 0.35, 0.6, -0.5, 1.5);
        }
      }
    },

    /** one local driver: race HUD (place / lap), item slot, own sounds + popups */
    seat(): SeatView {
      let hud: RaceHud | null = null;
      let slot: ItemSlot | null = null;
      let speedo: Speedo | null = null;
      let badge: PlaceBadge | null = null;
      let stand: Standings | null = null;
      let place = 0, lap = 1, item = 0, fin = false, popLock = 0;
      let me: CharState | null = null;
      let order: number[] = [];
      const finished = new Set<number>();
      const feel = new KartFeel();
      const popup = (html: string, secs = 1.6, force = false) => {
        if (!force && t < popLock) return;
        hud?.popup(html, secs);
        popLock = t + Math.min(secs, 1.2);
      };
      return {
        mount(sc) {
          slot = new ItemSlot(sc.hudRoot);
          slot.onTick = () => sc.audio.play('tick', { gain: 0.35 });
          slot.onLand = () => { sc.audio.play('itemGet', { gain: 0.7, pitch: 0.7 }); sc.rumble(0.15, 0.4, 80); };
          hud = new RaceHud(sc.hudRoot); // popups only; place / lap / speed have their own pieces
          speedo = new Speedo(sc.hudRoot, true);
          badge = new PlaceBadge(sc.hudRoot);
          stand = new Standings(sc.hudRoot);
          debugItem.set(sc.seatIndex, (it) => { if (it) { item = it; slot?.pick(it); } else { item = 0; slot?.use(); } });
        },

        state(sc, s) {
          const st = s as KState;
          order = [];
          for (let k = 0; k < st.p.length; k += 4) {
            order.push(st.p[k]);
            if (st.p[k + 3] >= 0) finished.add(st.p[k]);
            if (st.p[k] !== sc.myId) continue;
            place = k / 4 + 1;
            lap = Math.min(KART_LAPS, st.p[k + 1] + 1);
            item = st.p[k + 2];
            fin = st.p[k + 3] >= 0;
          }
        },

        event(sc, e) {
          const ev = e as Ev;
          const me = ev.id === sc.myId;
          switch (ev.k) {
            case 'boost': if (me) sc.audio.play('turbo', { gain: 0.5, pitch: 0.8 }); break;
            case 'jump': if (me) { sc.audio.play('hop', { gain: 0.7, pitch: 0.6 }); sc.rumble(0.2, 0.2, 80); } break;
            case 'resp': if (me) sc.audio.play('warp', { gain: 0.4, pitch: 0.6 }); break;
            case 'box':
              if (!me) break;
              if (ev.it) { item = ev.it; slot?.pick(ev.it); } else sc.audio.play('tick', { gain: 0.5 });
              sc.rumble(0.1, 0.3, 60);
              break;
            case 'use': if (me) { item = 0; slot?.use(); sc.audio.play('turbo', { gain: 0.8, pitch: 0.8 }); } break;
            case 'oil': if (me) { item = 0; slot?.use(); sc.audio.play('trapSet', { gain: 0.7, pitch: 0.6 }); } break;
            case 'oilHit':
              if (me) { sc.audio.play('trapHit', { gain: 0.8, pitch: 0.55 }); sc.rumble(0.7, 0.5, 450); popup('Ausgerutscht! 🛢️', 1.2, true); }
              if (ev.by === sc.myId && !me) popup('Treffer! 🛢️', 1.2, true);
              break;
            case 'rk': if (me) { item = 0; slot?.use(); sc.audio.play('grenadeThrow', { gain: 0.8, pitch: 0.6 }); sc.rumble(0.3, 0.3, 120); } break;
            case 'rkHit':
              if (me) { sc.rumble(1, 0.7, 500); popup('Getroffen! 🚀', 1.3, true); }
              if (ev.by === sc.myId && !me) { popup('Volltreffer! 🚀', 1.3, true); sc.hitmarker(); }
              break;
            case 'lap':
              if (me && ev.n !== undefined) {
                lap = ev.n;
                sc.audio.play('reveal', { gain: 0.7, pitch: 0.75 });
                sc.rumble(0.2, 0.45, 120);
                popup(ev.n >= KART_LAPS ? 'Letzte Runde!' : `Runde ${ev.n}/${KART_LAPS}`, 1.6, true);
              }
              break;
            case 'fin':
              if (ev.id !== undefined) finished.add(ev.id);
              if (me) { fin = true; sc.audio.play('trophy', { gain: 0.8, pitch: 0.8 }); sc.rumble(0.6, 0.6, 400); popup(`ZIEL! · ${ev.place}. Platz`, 4, true); }
              break;
            case 'bump':
              if (ev.a === sc.myId || ev.b === sc.myId) sc.rumble(Math.min(0.65, 0.18 + (ev.p ?? 0) * 0.05), 0.35, 110);
              break;
          }
        },

        update(sc, dt) {
          const playing = sc.meta().stage === 'play';
          hud?.update(dt, playing);
          slot?.update(dt, fin ? 0 : item, playing && !fin);
          speedo?.update(dt, me, playing && !fin, [lap, KART_LAPS]);
          badge?.update(place, racers, playing, fin ? 'im Ziel 🏁' : undefined);
          stand?.update(order, sc.myId, finished, sc.name, sc.color, playing);
          if (playing && !fin) feel.update(sc, me, dt);
        },

        /** no camera change: just read our predicted state for the speedo */
        camera(_sc, cin) { me = cin.state; return undefined; },

        hud() {
          if (fin) return 'Im Ziel!';
          return item ? '' : 'Fahr durch eine ❓-Box für ein Item';
        },

        dispose(sc) {
          debugItem.delete(sc.seatIndex);
          hud?.dispose(); hud = null;
          slot?.dispose(); slot = null;
          speedo?.dispose(); speedo = null;
          badge?.dispose(); badge = null;
          stand?.dispose(); stand = null;
        },
      };
    },

    dispose(ctx) {
      if (tm) { tm.road.dispose(); tm.glow.dispose(); for (const m of tm.mats) m.dispose(); tm = null; }
      for (const b of boxes) { ctx.shadow.removeShadowCaster(b.inst, false); b.inst.dispose(); }
      boxes.length = 0;
      for (const m of oils.values()) m.dispose();
      oils.clear();
      for (const m of own) m.dispose();
      own.length = 0; rockets.length = 0; oilProto = null;
      for (const m of mats) m.dispose();
      mats.length = 0;
      boom?.dispose(); boom = null;
      debugItem.clear();
      document.getElementById('kslot-css')?.remove();
      removeKartHudCss();
    },
  };
}
