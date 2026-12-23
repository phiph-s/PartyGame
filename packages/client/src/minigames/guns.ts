import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, Vector3, type Scene, type UniversalCamera } from '@babylonjs/core';
import { coneDir, rayCharacter, type Vec3 } from '@party/shared/items.ts';
import { Spring } from '@party/shared/spring.ts';
import { GUN, W_MG, W_RIFLE, W_SHOTGUN, WEAPON_LABEL, type WeaponDef } from '@party/shared/minigames/guns.ts';
import { W_TURRET } from '@party/shared/minigames/turrets.ts';
import type { Figure } from '../figure.ts';
import { createHeldItemModel } from '../rig.ts';
import type { CameraInput, CameraPose, MgAction, MgViewContext, SeatContext } from './types.ts';

/*
 * Shared client side of the gun games (Teamkampf, Deathmatch, Verräter), matching server/guns.ts:
 * - viewmodel rifle/shotgun parented to the first-person camera, recoil + switch pop
 * - aim on RMB / LT: rifle = scope (20° FOV + overlay), shotgun = mild ADS (76°, gun centered)
 * - weapon switch on keys 1/2 / D-pad, mouse wheel / Q / pad B cycles (instant locally, server via ctx.send({ w: slot }));
 *   weapons are shown in the normal hotbar (ctx.hotbar)
 * - instant local shot feedback; MG tracers follow the authoritative server rays, hits/kills/respawns
 *   always come from the server
 * - markers on other players (floor ring + floating diamond, color from the game, may be none),
 *   held gun on every figure, shield bubble during spawn protection, death anim via Figure.die()
 * - damage numbers, hitmarkers, hurt flash, HP bar, weapon bar, kill feed, death/respawn overlay,
 *   death cam while waiting for the respawn
 * Split-screen ready: GunView is the SHARED part (one per client: held guns on figures, spawn bubbles,
 * other players' tracers, hit/death effects on figures); GunSeat (from gunView.seat()) is ONE LOCAL
 * PLAYER's part (viewmodel, scope, weapon switch, own shots, HUD, markers + damage numbers only in that
 * player's view, death cam). The game view forwards its shared hooks (mount/state/event/update/dispose)
 * to GunView and its SeatView hooks (mount/event/action/update/camera/dispose) to a GunSeat, and adds
 * its own per-player HUD into `gunSeat.root`.
 */

export interface GunState {
  hp?: Record<string, number>;
  w?: Record<string, number>;
  d?: Record<string, number>;
  p?: Record<string, number>;
}

export interface GunViewOpts {
  weapon(w: number): WeaponDef;
  loadout: readonly number[];
  /** seconds until respawn, null = none (dead = spectator) */
  respawn: number | null;
  /** tracer / name color of a player */
  color(ctx: MgViewContext, id: number): string;
  /** local prediction only: can my shots hit `id` */
  canHit?(ctx: MgViewContext, id: number): boolean;
  /** marker color over another player, null = no marker (asked every frame) */
  markColor?(ctx: MgViewContext, id: number): string | null;
  /** may I fire right now (e.g. not in a prep phase) */
  canFire?(ctx: MgViewContext): boolean;
  /** `id` mans a turret: own weapon put away (no viewmodel, no aim, no gun on the figure) */
  holstered?(ctx: MgViewContext, id: number): boolean;
  maxHp(ctx: MgViewContext): number;
  hpColor(ctx: MgViewContext): string;
  weaponLabel?(w: number): string;
  /** the heavy sniper rifle (TDM sniper mode): deeper sound, more recoil */
  heavyRifle?: boolean;
  /** kill feed entries for kills (default true; TTT: no) */
  killFeed?: boolean;
}

/** shared per player: spawn bubble + held guns on the figure */
interface Gear { id: number; bubble: Mesh; guns: (Mesh | null)[]; fig: Figure | undefined }
/** per seat: marker over another player (only in that seat's view) */
interface Mark { id: number; ring: Mesh; gem: Mesh; mat: StandardMaterial; col: string }
interface Popup { mesh: Mesh; tex: DynamicTexture; t: number; x: number; y: number; z: number }
interface Feed { el: HTMLDivElement; until: number }
export interface GunEvent {
  k: string; id?: number; by?: number; v?: number; w?: number; d?: number; hd?: number; hp?: number;
  x?: number; y?: number; z?: number; o?: number[]; r?: number[][]; p?: number[];
}

const VM_GROUP = 1;
const SCOPE_FOV = (20 * Math.PI) / 180;
const ADS_FOV = (76 * Math.PI) / 180;

const GUN_EVENTS = new Set(['s', 'h', 'hm', 'k', 'kc', 'kb', 'sp']);

function gunMat(scene: Scene, mats: StandardMaterial[], hex: string, glow: number, alpha = 1) {
  const m = new StandardMaterial('gunMat', scene);
  const c = Color3.FromHexString(hex);
  m.diffuseColor = c;
  m.emissiveColor = c.scale(glow);
  m.specularColor = new Color3(0.1, 0.1, 0.1);
  m.alpha = alpha;
  mats.push(m);
  return m;
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Shared part of a gun game (one per client). */
export class GunView {
  st: GunState | null = null;
  clock = 0;
  private gear = new Map<number, Gear>();
  private mats: StandardMaterial[] = [];
  private owned: Mesh[] = [];
  private gunMeshes: Mesh[] = [];
  private scene: Scene | null = null;

  readonly o: GunViewOpts;

  constructor(o: GunViewOpts) {
    this.o = o;
  }

  now(ctx: MgViewContext) { return ctx.playTime(); }

  isOut(ctx: MgViewContext, id: number) { return ctx.meta().out.includes(id); }

  /** dead by the server's word: waiting for the respawn, or out (GunSeat.isDead adds its own prediction) */
  isDead(ctx: MgViewContext, id: number) {
    const d = this.st?.d?.[String(id)];
    return (d !== undefined && d > this.now(ctx)) || this.isOut(ctx, id);
  }

  nameHtml(ctx: MgViewContext, id: number, color = this.o.color(ctx, id)) {
    return `<b style="color:${color}">${esc(ctx.name(id))}</b>`;
  }

  /** one local player's part (call from MinigameView.seat) */
  seat(): GunSeat { return new GunSeat(this); }

  private heldGuns(): (Mesh | null)[] {
    const s = this.scene!;
    const guns = [createHeldItemModel(s, 'rifle'), createHeldItemModel(s, 'shotgun'), createHeldItemModel(s, 'mg')];
    for (const g of guns) if (g) { g.isPickable = false; g.scaling.setAll(1.6); g.setEnabled(false); this.gunMeshes.push(g); }
    return guns;
  }

  mount(ctx: MgViewContext) {
    const s = ctx.scene;
    this.scene = s;
    for (const id of ctx.meta().participants) {
      const bm = gunMat(s, this.mats, this.o.color(ctx, id), 0.6, 0.28);
      bm.backFaceCulling = false;
      const bubble = MeshBuilder.CreateIcoSphere('gunBubble', { radius: 1.05, subdivisions: 2, flat: true }, s);
      bubble.scaling.set(1, 1.25, 1);
      bubble.material = bm;
      bubble.isPickable = false;
      bubble.setEnabled(false);
      this.owned.push(bubble);
      this.gear.set(id, { id, bubble, guns: this.heldGuns(), fig: undefined });
    }
  }

  state(s: GunState) {
    this.st = s;
  }

  /** shared effects of the gun events (see server/guns.ts); returns true if it was one */
  event(ctx: MgViewContext, e: unknown): boolean {
    const ev = e as GunEvent;
    if (!GUN_EVENTS.has(ev.k)) return false;
    const split = ctx.locals().length > 1;
    if (ev.k === 's' && ev.o && ev.r && ev.id !== undefined) {
      if (ev.w === W_TURRET) return true; // drawn by the turret view
      const local = ctx.isLocal(ev.id);
      if (local && ev.w !== W_MG) return true; // other weapons are predicted by their seat
      const col = Color3.FromHexString(this.o.color(ctx, ev.id));
      const o = { x: ev.o[0], y: ev.o[1] - 0.18, z: ev.o[2] };
      // MG tracers follow the authoritative server rays: client and server spread need not match.
      for (const r of ev.r) ctx.effects.bullet(o, { x: r[0], y: r[1], z: r[2] }, r[3], col, ev.w === W_MG ? 190 : 150);
      if (!local) ctx.audio.play(ev.w === W_SHOTGUN ? 'shotgun' : ev.w === W_MG ? 'mg' : 'rifle', { at: o, gain: ev.w === W_MG ? 0.38 : 0.55, pitch: ev.w === W_MG ? 0.96 + Math.random() * 0.08 : 1 });
      return true;
    }
    if (ev.k === 'h' && ev.v !== undefined && (ev.d ?? 0) > 0 && (!ctx.isLocal(ev.v) || split)) {
      // the victim's figure flinches + bleeds (a local victim's figure only exists for the other seats)
      const p = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
      const head = !!ev.hd;
      ctx.figure(ev.v)?.hit(head ? 0.9 : 0.6);
      const from = ev.by !== undefined ? ctx.posOf(ev.by) : undefined;
      const d = from ? { x: p.x - from.x, y: p.y - from.y - 0.6, z: p.z - from.z } : { x: 0, y: -0.3, z: 1 };
      const l = Math.hypot(d.x, d.y, d.z) || 1;
      ctx.effects.impactBody(p, { x: d.x / l, y: d.y / l, z: d.z / l }, head ? 1.4 : 0.8);
      return true;
    }
    if (ev.k === 'k' && ev.v !== undefined) {
      if (!ctx.isLocal(ev.v)) {
        ctx.figure(ev.v)?.die();
        ctx.audio.play('death', { at: ctx.posOf(ev.v), gain: 0.5 });
      } else if (split) ctx.figure(ev.v)?.die();
    }
    return true;
  }

  update(ctx: MgViewContext, dt: number) {
    this.clock += dt;
    const t = this.now(ctx);
    // held guns on every figure, spawn protection bubbles
    for (const gr of this.gear.values()) {
      const p = ctx.posOf(gr.id);
      const vis = !!p && !this.isDead(ctx, gr.id);
      const prot = vis && (this.st?.p?.[String(gr.id)] ?? 0) > t;
      if (gr.bubble.isEnabled() !== prot) gr.bubble.setEnabled(prot);
      if (prot && p) { gr.bubble.position.set(p.x, p.y, p.z); gr.bubble.rotation.y = this.clock; }
      const fig = ctx.figure(gr.id);
      if (fig !== gr.fig) {
        // new figure (or none: e.g. a local player's own figure comes and goes with the death cam);
        // a disposed figure took our guns with it
        if (gr.guns.some((g) => g?.isDisposed())) gr.guns = this.heldGuns();
        for (const g of gr.guns) if (g) { g.parent = fig?.attach ?? null; g.position.set(0.3, 0.72, 0.32); }
        gr.fig = fig;
      }
      const ww = this.st?.w?.[String(gr.id)] ?? this.o.loadout[0];
      const carried = vis && !!fig && !this.o.holstered?.(ctx, gr.id);
      gr.guns.forEach((g, i) => { if (g) { const on = carried && i === ww; if (g.isEnabled() !== on) g.setEnabled(on); } });
    }
  }

  dispose() {
    for (const o of this.owned) o.dispose();
    for (const g of this.gunMeshes) if (!g.isDisposed()) g.dispose(false, true);
    for (const m of this.mats) m.dispose();
    this.gunMeshes.length = 0; this.owned.length = 0; this.mats.length = 0;
    this.gear.clear();
    this.st = null;
    this.scene = null;
  }
}

/** One local player's part of a gun game (create with GunView.seat(), one per SeatView). */
export class GunSeat {
  readonly g: GunView;
  root: HTMLDivElement | null = null;
  killerId = -1;
  private marks = new Map<number, Mark>();
  private popups: Popup[] = [];
  private mats: StandardMaterial[] = [];
  private owned: Mesh[] = [];
  private vm: (Mesh | null)[] = [null, null, null];
  private recoil = new Spring(6, 0.45, 0);
  private cameraKick = new Spring(11, 0.72, 0);
  private cameraYaw = new Spring(10, 0.75, 0);
  private shake = 0;
  private shakeTime = 0;
  private pop = new Spring(7, 0.55, 1);
  private localWeapon: number;
  private localWeaponUntil = -9;
  private lastFire = -9;
  private switchUntil = -9;
  private aimK = 0;
  private hurt = 0;
  private deathPos: Vec3 | null = null;
  private localDeadUntil = -9;
  private gone = false;
  private hpEl: HTMLDivElement | null = null;
  private hpFill: HTMLDivElement | null = null;
  private hpText: HTMLSpanElement | null = null;
  private feedEl: HTMLDivElement | null = null;
  private deadEl: HTMLDivElement | null = null;
  private flashEl: HTMLDivElement | null = null;
  private scopeEl: HTMLDivElement | null = null;
  private feed: Feed[] = [];
  private lastHp = '';
  private lastDead = '';

  constructor(g: GunView) {
    this.g = g;
    this.localWeapon = g.o.loadout[0];
  }

  get o() { return this.g.o; }
  get clock() { return this.g.clock; }
  nameHtml(ctx: MgViewContext, id: number, color?: string) { return this.g.nameHtml(ctx, id, color); }

  /** dead: waiting for the respawn, or out (own death predicted from the kill event) */
  isDead(ctx: SeatContext, id: number) {
    return this.g.isDead(ctx, id) || (id === ctx.myId && (this.localDeadUntil > ctx.playTime() || this.gone));
  }

  weapon(ctx: SeatContext) {
    const srv = this.g.st?.w?.[String(ctx.myId)];
    if (this.clock < this.localWeaponUntil || srv === undefined) return this.localWeapon;
    return srv;
  }

  popup(text: string, color: string, x: number, y: number, z: number, big = false) {
    if (!this.popups.length) return;
    const p = this.popups.find((q) => q.t < 0) ?? this.popups.reduce((a, b) => (a.t > b.t ? a : b));
    const g = p.tex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 256, 128);
    g.font = `900 ${big ? 92 : 76}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 12;
    g.strokeStyle = 'rgba(20,24,40,0.9)';
    g.strokeText(text, 128, 66);
    g.fillStyle = color;
    g.fillText(text, 128, 66);
    p.tex.update();
    p.t = 0; p.x = x + (Math.random() - 0.5) * 0.3; p.y = y; p.z = z + (Math.random() - 0.5) * 0.3;
    p.mesh.position.set(p.x, p.y, p.z);
    p.mesh.scaling.setAll(big ? 1.2 : 1);
    p.mesh.setEnabled(true);
  }

  addFeed(html: string, seconds = 5) {
    if (!this.feedEl) return;
    const el = document.createElement('div');
    el.style.cssText = 'background:rgba(14,20,36,0.72);color:#fff;padding:4px 10px;border-radius:8px;font:600 14px system-ui,sans-serif;margin-bottom:4px;white-space:nowrap;';
    el.innerHTML = html;
    this.feedEl.prepend(el);
    this.feed.unshift({ el, until: this.clock + seconds });
    while (this.feed.length > 6) this.feed.pop()!.el.remove();
  }

  /** muzzle in world space of the current viewmodel gun */
  private muzzle(w: number): Vec3 | null {
    const g = this.vm[w];
    if (!g || !g.isEnabled()) return null;
    g.computeWorldMatrix(true);
    const p = Vector3.TransformCoordinates(new Vector3(0, 0.03, w === W_RIFLE ? 0.63 : w === W_MG ? 0.6 : 0.42), g.getWorldMatrix());
    return { x: p.x, y: p.y, z: p.z };
  }

  /** first hittable player along a ray (client prediction, only for cutting tracers short) */
  private localRay(ctx: SeatContext, o: Vec3, d: Vec3, range: number) {
    const hit = ctx.effects.rayHit(o, d, range);
    let best = hit ? Math.hypot(hit.point.x - o.x, hit.point.y - o.y, hit.point.z - o.z) : range;
    let body = false;
    for (const id of ctx.meta().participants) {
      if (id === ctx.myId || this.isDead(ctx, id) || (this.o.canHit && !this.o.canHit(ctx, id))) continue;
      const p = ctx.posOf(id);
      if (!p) continue;
      const t = rayCharacter(o, d, p, !!(p as { sneak?: boolean }).sneak);
      if (t >= 0 && t < best) { best = t; body = true; }
    }
    return { len: best, body, world: !!hit && !body };
  }

  private buildMark(ctx: SeatContext, id: number): Mark {
    const s = ctx.scene;
    const tm = gunMat(s, this.mats, this.o.color(ctx, id), 1);
    tm.disableLighting = true;
    const ring = MeshBuilder.CreateTorus('gunRing', { diameter: 1.15, thickness: 0.09, tessellation: 12 }, s);
    ring.material = tm;
    ring.isPickable = false;
    const gem = MeshBuilder.CreatePolyhedron('gunGem', { type: 1, size: 0.16 }, s);
    gem.scaling.set(1, 1.5, 1);
    gem.material = tm;
    gem.isPickable = false;
    ctx.onlyMe(ring); ctx.onlyMe(gem); // what I know about the others (TTT: fellow traitors) is mine
    this.owned.push(ring, gem);
    return { id, ring, gem, mat: tm, col: '' };
  }

  mount(ctx: SeatContext) {
    const s = ctx.scene;
    for (const w of [W_RIFLE, W_SHOTGUN, W_MG]) {
      if (!this.o.loadout.includes(w)) continue;
      const g = createHeldItemModel(s, w === W_RIFLE ? 'rifle' : w === W_MG ? 'mg' : 'shotgun');
      if (!g) continue;
      ctx.attachViewmodel(g);
      g.setEnabled(false);
      this.vm[w] = g;
    }
    for (const id of ctx.meta().participants) if (id !== ctx.myId) this.marks.set(id, this.buildMark(ctx, id));
    for (let i = 0; i < 10; i++) {
      const tex = new DynamicTexture('gunPop', { width: 256, height: 128 }, s, true);
      tex.hasAlpha = true;
      const m = new StandardMaterial('gunPopMat', s);
      m.diffuseTexture = tex;
      m.emissiveColor = Color3.White();
      m.disableLighting = true;
      m.useAlphaFromDiffuseTexture = true;
      m.fogEnabled = false;
      this.mats.push(m);
      const mesh = MeshBuilder.CreatePlane('gunPopPlane', { width: 1.3, height: 0.65 }, s);
      mesh.material = m;
      mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
      mesh.isPickable = false;
      mesh.renderingGroupId = VM_GROUP; // always readable, never hidden behind cover
      ctx.onlyMe(mesh); // my damage numbers
      mesh.setEnabled(false);
      this.owned.push(mesh);
      this.popups.push({ mesh, tex, t: -1, x: 0, y: 0, z: 0 });
    }
    if (typeof document === 'undefined') return;
    const root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4;font-family:system-ui,sans-serif;';
    const div = (css: string) => { const d = document.createElement('div'); d.style.cssText = css; return d; };
    this.flashEl = div('position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center, transparent 40%, rgba(255,30,40,0.6) 100%);');
    this.scopeEl = div('position:absolute;inset:0;opacity:0;transition:opacity 0.08s;' +
      'background:radial-gradient(circle at center, transparent 0 31cqh, rgba(0,0,0,0.92) 31.3cqh),' +
      'linear-gradient(to right, transparent calc(50% - 1px), rgba(0,0,0,0.85) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px)),' +
      'linear-gradient(to bottom, transparent calc(50% - 1px), rgba(0,0,0,0.85) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px));');
    this.hpEl = div('position:absolute;bottom:26px;left:50%;transform:translateX(-50%);width:260px;height:22px;border-radius:11px;background:rgba(14,20,36,0.7);overflow:hidden;border:2px solid rgba(255,255,255,0.6);');
    this.hpFill = div(`position:absolute;left:0;top:0;bottom:0;width:100%;background:${this.o.hpColor(ctx)};transition:width 0.12s;`);
    this.hpText = document.createElement('span');
    this.hpText.style.cssText = 'position:absolute;inset:0;text-align:center;font:800 14px/22px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;';
    this.hpEl.append(this.hpFill, this.hpText);
    this.feedEl = div('position:absolute;top:110px;right:16px;display:flex;flex-direction:column;align-items:flex-end;');
    this.deadEl = div('position:absolute;top:30%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;font:800 26px system-ui,sans-serif;text-shadow:0 3px 8px rgba(0,0,0,0.7);display:none;');
    root.append(this.flashEl, this.scopeEl, this.hpEl, this.feedEl, this.deadEl);
    ctx.hudRoot.appendChild(root);
    this.root = root;
  }

  /** this player's side of the gun events (public ones and the private 'hm' / 'kc' / 'kb'); true if it was one */
  event(ctx: SeatContext, e: unknown): boolean {
    const ev = e as GunEvent;
    if (!GUN_EVENTS.has(ev.k)) return false;
    const me = ctx.myId;
    if ((ev.k === 'h' || ev.k === 'hm') && ev.v !== undefined) {
      const p = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
      const head = !!ev.hd;
      const blocked = (ev.d ?? 0) <= 0;
      if (ev.k === 'hm' || ev.by === me) {
        if (!blocked) {
          ctx.hitmarker(head);
          ctx.audio.play('hitMarker', { gain: head ? 1 : 0.8, pitch: head ? 1.3 : 1 });
        } else ctx.audio.play('shieldHit', { gain: 0.6 });
        this.popup(blocked ? '🛡' : String(ev.d), blocked ? '#cfd8e6' : head ? '#ff4a3a' : '#ffe07a', p.x, p.y + 0.5, p.z, head);
      }
      if (ev.k === 'h' && ev.v === me) {
        if (!blocked) {
          this.hurt = Math.min(1, this.hurt + 0.35 + (ev.d ?? 0) / 100);
          ctx.audio.play('damage', { gain: 0.8 });
          ctx.rumble(Math.min(1, 0.35 + (ev.d ?? 0) / 60), head ? 0.8 : 0.45, 160 + (ev.d ?? 0) * 3);
        } else ctx.audio.play('shieldHit', { gain: 0.7 });
      }
      return true;
    }
    if (ev.k === 'k' && ev.v !== undefined) {
      if (ev.by !== undefined && this.o.killFeed !== false) {
        const icon = ev.w === W_TURRET ? '🗼' : ev.hd ? '🎯' : ev.w === W_SHOTGUN ? '💥' : ev.w === W_MG ? '🔥' : '🔫';
        this.addFeed(`${this.nameHtml(ctx, ev.by)} ${icon} ${this.nameHtml(ctx, ev.v)}`);
      }
      if (ev.v === me) {
        if (ev.by !== undefined) this.killerId = ev.by;
        this.deathPos = ctx.posOf(me) ?? null;
        if (this.o.respawn !== null) this.localDeadUntil = ctx.playTime() + this.o.respawn;
        else this.gone = true;
        this.hurt = 1;
        ctx.audio.play('death', { gain: 0.9 });
        ctx.rumble(1, 0.7, 550);
      }
      if (ev.by === me && ev.v !== me) this.confirmKill(ctx, ev.v, !!ev.hd);
      return true;
    }
    if (ev.k === 'kc' && ev.v !== undefined) { this.confirmKill(ctx, ev.v, !!ev.hd); return true; }
    if (ev.k === 'kb' && ev.by !== undefined) { this.killerId = ev.by; return true; }
    if (ev.k === 'sp' && ev.id === me) {
      this.localDeadUntil = -9;
      this.killerId = -1;
      this.deathPos = null;
      this.hurt = 0;
      ctx.audio.play('shieldUp', { gain: 0.6 });
    }
    return true;
  }

  private confirmKill(ctx: SeatContext, v: number, head: boolean) {
    ctx.audio.play('coin', { gain: 0.8, pitch: head ? 1.3 : 1.1 });
    const vp = ctx.posOf(v);
    if (vp) this.popup(head ? 'KOPF!' : '+1', head ? '#ff4a3a' : this.o.color(ctx, ctx.myId), vp.x, vp.y + 1.4, vp.z, true);
  }

  action(ctx: SeatContext, a: MgAction, slot?: number) {
    const t = ctx.playTime();
    if (t < 0 || this.isDead(ctx, ctx.myId)) return;
    if (a === 'cycle') {
      // mouse wheel / Q / pad B: next (or previous) weapon
      const lo = this.o.loadout;
      if (lo.length < 2) return;
      const i = Math.max(0, lo.indexOf(this.weapon(ctx)));
      this.action(ctx, 'slot', (i + (slot && slot < 0 ? lo.length - 1 : 1)) % lo.length);
      return;
    }
    if (a === 'slot') {
      const lo = this.o.loadout;
      if (slot === undefined || slot < 0 || slot >= lo.length) return;
      const w = lo[slot];
      if (w === this.weapon(ctx)) return;
      this.localWeapon = w;
      this.localWeaponUntil = this.clock + 0.6;
      this.switchUntil = t + GUN.switchTime;
      this.pop.x = 0; this.pop.v = 0; this.pop.target = 1;
      ctx.audio.play('equip', { gain: 0.6 });
      ctx.send({ w: slot });
      return;
    }
    if (a !== 'fire') return;
    if (t < this.switchUntil) return;
    if (this.o.canFire && !this.o.canFire(ctx)) return;
    const w = this.weapon(ctx);
    const wd = this.o.weapon(w);
    if (t - this.lastFire < wd.cooldown) return;
    this.lastFire = t;
    const { pos, dir } = ctx.eye();
    const o = { x: pos.x, y: pos.y, z: pos.z };
    const m = this.muzzle(w) ?? { x: o.x, y: o.y - 0.15, z: o.z };
    const col = Color3.FromHexString(this.o.color(ctx, ctx.myId)).scale(1.2);
    for (let i = 0; i < wd.pellets; i++) {
      const d = wd.pellets > 1 || wd.spread > 0 ? coneDir(dir, wd.spread * (this.aimK > 0.5 ? 0.6 : 1), Math.random) : dir;
      const r = this.localRay(ctx, o, d, wd.range);
      // MG rays arrive with the server event; its spread is authoritative.
      if (w !== W_MG) {
        const ex = o.x + d.x * r.len, ey = o.y + d.y * r.len, ez = o.z + d.z * r.len;
        const tx = ex - m.x, ty = ey - m.y, tz = ez - m.z, tl = Math.hypot(tx, ty, tz) || 1;
        ctx.effects.bullet(m, { x: tx / tl, y: ty / tl, z: tz / tl }, tl, col, w === W_SHOTGUN ? 125 : 170);
      }
      if (r.world && (w !== W_SHOTGUN || i % 2 === 0)) ctx.effects.impactWorld(o, d, r.len);
    }
    ctx.effects.spawn('fire', m, { x: 0, y: 0.25, z: 0 }, w === W_SHOTGUN ? 0.22 : 0.13, 0.075, 0, 0);
    const heavy = this.o.heavyRifle && w === W_RIFLE;
    if (w === W_MG) ctx.audio.play('mg', { gain: 0.65, pitch: 0.96 + Math.random() * 0.08 });
    else ctx.audio.play(w === W_SHOTGUN ? 'shotgun' : 'rifle', { gain: 0.9, pitch: heavy ? 0.85 : 1 });
    const aimScale = this.aimK > 0.5 ? 0.65 : 1;
    this.recoil.impulse((w === W_SHOTGUN ? 28 : heavy ? 25 : w === W_MG ? 8 : 17) * aimScale);
    this.cameraKick.impulse((w === W_SHOTGUN ? 3.1 : heavy ? 3.5 : w === W_MG ? 0.55 : 1.9) * aimScale);
    this.cameraYaw.impulse((Math.random() - 0.5) * (w === W_SHOTGUN ? 1.3 : w === W_MG ? 0.32 : 0.75) * aimScale);
    this.shake = Math.min(1, this.shake + (w === W_SHOTGUN ? 0.8 : heavy ? 0.75 : w === W_MG ? 0.15 : 0.35));
    if (w === W_MG) ctx.rumble(0.16, 0.3, 70);
    else if (w === W_SHOTGUN) ctx.rumble(0.55, 0.5, 130);
    else if (heavy) ctx.rumble(0.45, 0.35, 120);
    else ctx.rumble(0.06, 0.3, 45);
  }

  update(ctx: SeatContext, dt: number) {
    const t = ctx.playTime();
    const meta = ctx.meta();
    const st = this.g.st;
    const playing = meta.stage === 'play';
    const iAmOut = this.g.isOut(ctx, ctx.myId);
    const dead = this.isDead(ctx, ctx.myId);
    // ---- viewmodel + aiming ----
    const w = this.weapon(ctx);
    // full auto: keep firing while the button is held (the press itself comes through action())
    if (playing && !dead && this.o.weapon(w).auto && ctx.fireHeld()) this.action(ctx, 'fire');
    const holstered = !!this.o.holstered?.(ctx, ctx.myId);
    const aimWanted = ctx.aiming() && playing && !dead && !holstered && t >= this.switchUntil;
    this.aimK = Math.max(0, Math.min(1, this.aimK + (aimWanted ? dt : -dt) / 0.12));
    const scope = w === W_RIFLE ? this.aimK : 0, ads = w !== W_RIFLE ? this.aimK : 0;
    const r = this.recoil.update(dt), pp = Math.max(0.01, this.pop.update(dt));
    const view = ctx.view();
    for (const ww of [W_RIFLE, W_SHOTGUN, W_MG]) {
      const g = this.vm[ww];
      if (!g) continue;
      const show = ww === w && !dead && !holstered && meta.stage !== 'results' && scope < 0.85;
      if (g.isEnabled() !== show) g.setEnabled(show);
      if (!show) continue;
      ctx.gunInHand();
      const k = ww === W_RIFLE ? scope : ads;
      const adsY = ww === W_RIFLE ? -0.118 : ww === W_MG ? -0.15 : -0.165;
      g.position.set(0.2 * (1 - k) * view.vmX, -0.19 * (1 - k) * view.vmY + adsY * k - (1 - pp) * 0.25 + r * 0.004, 0.38 - k * 0.06 - r * 0.02);
      g.rotation.set(-r * 0.05, -0.06 * (1 - k), 0);
    }
    if (this.aimK > 0) {
      const cam = ctx.camera;
      const f = (w === W_RIFLE ? SCOPE_FOV : ADS_FOV) * view.fovScale;
      cam.fov = cam.fov * (1 - this.aimK) + f * this.aimK;
    }
    const ck = this.cameraKick.update(dt), cy = this.cameraYaw.update(dt);
    this.shakeTime += dt;
    this.shake = Math.max(0, this.shake - dt * (w === W_MG ? 3.8 : 5.5));
    const sx = Math.sin(this.shakeTime * 83) * this.shake * 0.004;
    const sy = Math.sin(this.shakeTime * 67 + 1.7) * this.shake * 0.003;
    const cam = ctx.camera as UniversalCamera;
    cam.rotation.x -= ck + sx;
    cam.rotation.y += cy + sy;
    cam.rotation.z += Math.sin(this.shakeTime * 59 + 0.4) * this.shake * 0.0025;
    if (this.scopeEl) this.scopeEl.style.opacity = scope > 0.85 ? '1' : '0';
    // cooldown ring
    if (playing && !dead) {
      const cd = this.o.weapon(w).cooldown;
      const left = Math.max(t - this.lastFire < cd ? 1 - (t - this.lastFire) / cd : 0, t < this.switchUntil ? (this.switchUntil - t) / GUN.switchTime : 0);
      if (left > 0) ctx.cooldown(left);
    }
    // ---- markers over the others (this view only) ----
    const clock = this.clock;
    for (const mk of this.marks.values()) {
      const p = ctx.posOf(mk.id);
      const vis = !!p && !this.isDead(ctx, mk.id);
      const col = vis && this.o.markColor ? this.o.markColor(ctx, mk.id) : vis ? this.o.color(ctx, mk.id) : null;
      const showMark = !!col;
      if (mk.ring.isEnabled() !== showMark) { mk.ring.setEnabled(showMark); mk.gem.setEnabled(showMark); }
      if (col && col !== mk.col) {
        mk.col = col;
        const c = Color3.FromHexString(col);
        mk.mat.diffuseColor = c;
        mk.mat.emissiveColor = c;
      }
      if (!p || !showMark) continue;
      mk.ring.position.set(p.x, p.y - 0.86, p.z);
      mk.gem.position.set(p.x, p.y + 1.62 + Math.sin(clock * 3 + mk.id) * 0.06, p.z);
      mk.gem.rotation.y = clock * 2;
    }
    // ---- popups ----
    for (const p of this.popups) {
      if (p.t < 0) continue;
      p.t += dt;
      p.mesh.position.set(p.x, p.y + p.t * 1.1, p.z);
      const k = p.t < 0.1 ? 0.6 + p.t * 6 : Math.max(0, 1 - (p.t - 0.6) / 0.4);
      p.mesh.scaling.setAll(Math.max(0.01, k));
      if (p.t > 1) { p.t = -1; p.mesh.setEnabled(false); }
    }
    // ---- DOM ----
    if (!this.root) return;
    const max = this.o.maxHp(ctx);
    const hp = dead ? 0 : (st?.hp?.[String(ctx.myId)] ?? max);
    const hpKey = `${hp}/${max}/${this.o.hpColor(ctx)}`;
    if (hpKey !== this.lastHp && this.hpFill && this.hpText) {
      this.lastHp = hpKey;
      this.hpFill.style.width = `${Math.max(0, Math.min(100, (hp / max) * 100))}%`;
      this.hpFill.style.background = hp / max < 0.35 ? '#ff7a3a' : this.o.hpColor(ctx);
      this.hpText.textContent = `❤ ${hp}`;
    }
    const showBars = !iAmOut && !this.gone;
    if (this.hpEl) this.hpEl.style.display = showBars ? '' : 'none';
    const label = this.o.weaponLabel ?? ((x: number) => WEAPON_LABEL[x] ?? '');
    const lo = this.o.loadout;
    // weapons live in the normal hotbar (same slots/keys as the board's items)
    ctx.hotbar(showBars ? lo.map((x) => {
      const l = label(x), sp = l.indexOf(' ');
      return sp > 0 ? { icon: l.slice(0, sp), name: l.slice(sp + 1) } : { icon: '', name: l };
    }) : null, lo.indexOf(w));
    // death overlay (respawn games)
    let deadText = '';
    if (playing && this.o.respawn !== null && dead && !iAmOut) {
      const until = Math.max(this.localDeadUntil, st?.d?.[String(ctx.myId)] ?? 0);
      const left = Math.max(0, until - t);
      deadText = `💀 Erledigt${this.killerId >= 0 ? ` von ${this.nameHtml(ctx, this.killerId)}` : ''}<div style="font:700 18px system-ui,sans-serif;margin-top:6px">Zurück in ${left.toFixed(1)} s</div>`;
    }
    if (deadText !== this.lastDead && this.deadEl) { this.deadEl.innerHTML = deadText; this.deadEl.style.display = deadText ? '' : 'none'; this.lastDead = deadText; }
    this.hurt = Math.max(0, this.hurt - dt * (dead ? 0.4 : 1.6));
    if (this.flashEl) this.flashEl.style.opacity = String(Math.min(1, this.hurt));
    for (let i = this.feed.length - 1; i >= 0; i--) if (clock > this.feed[i].until) { this.feed[i].el.remove(); this.feed.splice(i, 1); }
  }

  /** death cam while waiting for the respawn (respawn games) */
  camera(ctx: SeatContext, me: CameraInput): CameraPose | null {
    if (this.o.respawn === null) return null;
    if (!this.isDead(ctx, ctx.myId) || ctx.meta().stage !== 'play' || this.g.isOut(ctx, ctx.myId)) return null;
    const base = this.deathPos ?? me.pos;
    const kp = this.killerId >= 0 ? ctx.posOf(this.killerId) : undefined;
    let dx = 0, dz = 1;
    if (kp) { dx = kp.x - base.x; dz = kp.z - base.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; }
    const until = Math.max(this.localDeadUntil, this.g.st?.d?.[String(ctx.myId)] ?? 0);
    const k = Math.min(1, (this.o.respawn - Math.max(0, until - ctx.playTime())) / 0.5);
    const e = k * k * (3 - 2 * k);
    return {
      pos: { x: base.x - dx * 3.2 * e, y: base.y + 0.6 + 2.6 * e, z: base.z - dz * 3.2 * e },
      target: kp ? { x: kp.x, y: kp.y + 0.4, z: kp.z } : { x: base.x + dx, y: base.y, z: base.z + dz },
    };
  }

  dispose(ctx?: SeatContext) {
    for (const o of this.owned) o.dispose();
    for (const g of this.vm) g?.dispose(false, true);
    for (const m of this.mats) m.dispose();
    for (const p of this.popups) p.tex.dispose();
    this.owned.length = 0; this.mats.length = 0; this.popups.length = 0;
    this.marks.clear(); this.feed.length = 0;
    this.vm[0] = this.vm[1] = this.vm[2] = null;
    this.root?.remove();
    this.root = null;
    ctx?.hotbar(null);
  }
}
