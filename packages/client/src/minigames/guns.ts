import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, Vector3, type Scene, type UniversalCamera } from '@babylonjs/core';
import { coneDir, rayCharacter, type Vec3 } from '@party/shared/items.ts';
import { Spring } from '@party/shared/spring.ts';
import { GUN, W_MG, W_RIFLE, W_SHOTGUN, WEAPON_LABEL, type WeaponDef } from '@party/shared/minigames/guns.ts';
import { W_TURRET } from '@party/shared/minigames/turrets.ts';
import type { Figure } from '../figure.ts';
import { createHeldItemModel } from '../rig.ts';
import { warmHeld } from '../gfx/held.ts';
import { GunHud, headIcon, weaponIcon, type TurretHud } from './gunhud.ts';
import type { CameraInput, CameraPose, MgAction, MgViewContext, SeatContext } from './types.ts';

/*
 * Shared client side of the gun games (Teamkampf, Deathmatch, Verräter), matching server/guns.ts:
 * - viewmodel rifle/shotgun parented to the first-person camera, recoil + switch pop
 * - aim on RMB / LT: rifle = scope (20° FOV + overlay), shotgun = mild ADS (76°, gun centered)
 * - weapon switch on keys 1/2 / D-pad, mouse wheel / Q / pad B cycles (instant locally, server via ctx.send({ w: slot }))
 * - instant local shot feedback; MG tracers follow the authoritative server rays, hits/kills/respawns
 *   always come from the server
 * - markers on other players (floor ring + floating diamond, color from the game, may be none),
 *   held gun on every figure, shield bubble during spawn protection, death anim via Figure.die()
 * - magazines + reload (R / pad X, automatic when empty), predicted here and reconciled with the server
 * - damage numbers, hitmarkers, death cam while waiting for the respawn; the whole 2D HUD (health,
 *   weapon, crosshair, damage direction, blood, kill feed, match bar) is ./gunhud.ts
 * Split-screen ready: GunView is the SHARED part (one per client: held guns on figures, spawn bubbles,
 * other players' tracers, hit/death effects on figures); GunSeat (from gunView.seat()) is ONE LOCAL
 * PLAYER's part (viewmodel, scope, weapon switch, own shots, HUD, markers + damage numbers only in that
 * player's view, death cam). The game view forwards its shared hooks (mount/state/event/update/dispose)
 * to GunView and its SeatView hooks (mount/event/action/update/camera/dispose) to a GunSeat, fills the
 * match bar / scoreboard via `gunSeat.hud` and adds its own banners into `gunSeat.root`.
 */

export interface GunState {
  hp?: Record<string, number>;
  w?: Record<string, number>;
  d?: Record<string, number>;
  p?: Record<string, number>;
  a?: Record<string, number[]>;
  rl?: Record<string, number>;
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
export interface GunEvent {
  k: string; id?: number; by?: number; v?: number; w?: number; d?: number; hd?: number; hp?: number;
  x?: number; y?: number; z?: number; o?: number[]; r?: number[][]; p?: number[];
}

const VM_GROUP = 1;
const SCOPE_FOV = (20 * Math.PI) / 180;
const ADS_FOV = (76 * Math.PI) / 180;

const GUN_EVENTS = new Set(['s', 'h', 'hm', 'k', 'kc', 'kb', 'sp', 'dmg']);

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

const smooth = (x: number) => { const k = Math.max(0, Math.min(1, x)); return k * k * (3 - 2 * k); };
/** short 0..1..0 pulse around `at` */
const bump = (p: number, at: number) => Math.max(0, 1 - Math.abs(p - at) / 0.06);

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
  /** muzzle of the latest shot: hit events follow it, so blood sprays away from the shooter */
  private shotFrom: number[] | null = null;
  private reloading = new Set<number>();
  /** local players who died: their figure only appears with the death cam and has to fall then */
  private dying = new Set<number>();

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
      this.shotFrom = ev.o;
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
      const fig = ctx.figure(ev.v);
      fig?.hit(head ? 1.2 : 0.8);
      const from = this.shotFrom;
      const d = from ? { x: p.x - from[0], y: p.y - from[1], z: p.z - from[2] } : { x: 0, y: -0.3, z: 1 };
      const l = Math.hypot(d.x, d.y, d.z) || 1;
      d.x /= l; d.y /= l; d.z /= l;
      const strength = Math.min(2.6, 0.6 + (ev.d ?? 0) / 22) * (head ? 1.5 : 1);
      ctx.effects.impactBody(p, d, strength);
      if (head) ctx.effects.impactBody(p, { x: 0, y: 1, z: 0 }, 0.6);
      // a wound that stays on the figure (not if the lag-compensated hit point is off the body by now)
      const at = ctx.posOf(ev.v);
      if (fig && at && Math.hypot(at.x - p.x, at.z - p.z) < 0.7) ctx.effects.bodyDecal(ev.v, fig.attach, p, d);
      return true;
    }
    if (ev.k === 'sp' && ev.id !== undefined) { ctx.effects.clearBody(ev.id); this.dying.delete(ev.id); }
    if (ev.k === 'k' && ev.v !== undefined) {
      const at = ctx.posOf(ev.v);
      if (at) this.bloodBurst(ctx, at);
      if (!ctx.isLocal(ev.v)) {
        ctx.figure(ev.v)?.die();
        ctx.audio.play('death', { at: ctx.posOf(ev.v), gain: 0.5 });
      } else if (split) ctx.figure(ev.v)?.die();
      else this.dying.add(ev.v);
    }
    return true;
  }

  /** death: a big spray and a pool on the floor below */
  private bloodBurst(ctx: MgViewContext, at: Vec3) {
    ctx.effects.impactBody({ x: at.x, y: at.y + 0.2, z: at.z }, { x: 0, y: 0.5, z: 0 }, 3);
    const floor = ctx.effects.rayHit({ x: at.x, y: at.y, z: at.z }, { x: 0, y: -1, z: 0 }, 4);
    if (!floor) return;
    for (let i = 0; i < 4; i++) {
      const r = i ? 0.75 : 0;
      ctx.effects.decal('blood', { x: floor.point.x + (Math.random() - 0.5) * r * 2, y: floor.point.y + i * 0.001, z: floor.point.z + (Math.random() - 0.5) * r * 2 }, floor.normal, i ? 0.4 : 1.25);
    }
  }

  update(ctx: MgViewContext, dt: number) {
    this.clock += dt;
    const t = this.now(ctx);
    // held guns on every figure, spawn protection bubbles
    for (const gr of this.gear.values()) {
      const p = ctx.posOf(gr.id);
      const vis = !!p && !this.isDead(ctx, gr.id);
      const prot = vis && (this.st?.p?.[String(gr.id)] ?? -Infinity) > t; // (t < 0 during the intro)
      if (gr.bubble.isEnabled() !== prot) gr.bubble.setEnabled(prot);
      if (prot && p) {
        gr.bubble.position.set(p.x, p.y, p.z);
        gr.bubble.rotation.y = this.clock;
        ctx.hideFor(gr.bubble, gr.id); // from the inside it only tints the own view; the HUD says "Geschützt"
      }
      const fig = ctx.figure(gr.id);
      if (fig !== gr.fig) {
        // new figure (or none: e.g. a local player's own figure comes and goes with the death cam);
        // a disposed figure took our guns with it
        if (gr.guns.some((g) => g?.isDisposed())) gr.guns = this.heldGuns();
        for (const g of gr.guns) if (g) { g.parent = fig?.attach ?? null; g.position.set(0.3, 0.72, 0.32); }
        gr.fig = fig;
        if (this.dying.delete(gr.id)) fig?.die();
      }
      const ww = this.st?.w?.[String(gr.id)] ?? this.o.loadout[0];
      // reloading: the held gun tips down (and others can hear the magazine)
      const reload = vis && (this.st?.rl?.[String(gr.id)] ?? 0) > t;
      if (reload !== this.reloading.has(gr.id)) {
        if (reload) this.reloading.add(gr.id); else this.reloading.delete(gr.id);
        if (p && vis && !ctx.isLocal(gr.id)) ctx.audio.play(reload ? 'magOut' : 'magIn', { at: p, gain: 0.45 });
      }
      gr.guns.forEach((g, i) => {
        if (!g) return;
        const on = vis && !!fig && i === ww && !this.o.holstered?.(ctx, gr.id);
        if (g.isEnabled() !== on) g.setEnabled(on);
        if (on) g.rotation.x = reload ? 0.75 : 0;
      });
    }
  }

  dispose() {
    for (const o of this.owned) o.dispose();
    for (const g of this.gunMeshes) if (!g.isDisposed()) g.dispose(false, true);
    for (const m of this.mats) m.dispose();
    this.gunMeshes.length = 0; this.owned.length = 0; this.mats.length = 0;
    this.gear.clear();
    this.reloading.clear();
    this.dying.clear();
    this.shotFrom = null;
    this.st = null;
    this.scene = null;
  }
}

/** One local player's part of a gun game (create with GunView.seat(), one per SeatView). */
export class GunSeat {
  readonly g: GunView;
  /** where the game view puts its own banners and panels */
  root: HTMLDivElement | null = null;
  hud: GunHud | null = null;
  /** seconds on the match clock instead of the time left (e.g. a prep countdown) */
  clockOverride: number | null = null;
  /** set by the game view when there are mounted guns (./turrets.ts) */
  turretHud: TurretHud | null = null;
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
  private deathPos: Vec3 | null = null;
  private localDeadUntil = -9;
  private gone = false;
  private scopeEl: HTMLDivElement | null = null;
  private deathInfo = { w: 0, head: false };
  /** predicted shots left per weapon (missing = full), reconciled with the server */
  private ammo: number[] = [];
  private reloadFrom = 0;
  private reloadEnd = -9;
  private reloadStage = 0;
  /** clock of the last local ammo change: the server's (older) numbers wait that long */
  private ammoTouched = -9;
  private bloom = 0;
  private lastDryAt = -9;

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

  addFeed(html: string, seconds = 5, mine = false) {
    this.hud?.feedEntry(html, mine, seconds);
  }

  // ---- magazine (mirrors server/guns.ts) ----

  private mag(w: number) { return this.o.weapon(w).mag ?? 0; }

  private ammoOf(w: number) { return this.mag(w) ? this.ammo[w] ?? this.mag(w) : -1; }

  private reloading(t: number) { return this.reloadEnd > t; }

  private startReload(ctx: SeatContext, w: number, from: number) {
    const wd = this.o.weapon(w);
    if (!wd.mag || this.reloadEnd > from || this.ammoOf(w) >= wd.mag) return;
    this.reloadFrom = Math.max(from, this.switchUntil);
    this.reloadEnd = this.reloadFrom + (wd.reload ?? 1.5);
    this.reloadStage = 0;
    this.ammoTouched = this.clock;
    ctx.rumble(0, 0.2, 60);
  }

  private stopReload() { this.reloadEnd = -9; }

  private refill() {
    this.ammo.length = 0;
    this.stopReload();
  }

  /** follow the server's magazine once our own recent shots / reloads had time to arrive */
  private syncAmmo(ctx: SeatContext, w: number, t: number) {
    const srv = this.g.st?.a?.[String(ctx.myId)]?.[w];
    const until = this.g.st?.rl?.[String(ctx.myId)] ?? 0;
    const quiet = this.clock - this.ammoTouched > 0.6;
    if (srv !== undefined && srv >= 0 && (quiet || srv < this.ammoOf(w) && !this.reloading(t))) this.ammo[w] = srv;
    if (!quiet || this.g.st?.w?.[String(ctx.myId)] !== w) return;
    if (until > t + 0.05) {
      if (Math.abs(until - this.reloadEnd) > 0.3) { this.reloadFrom = until - (this.o.weapon(w).reload ?? 1.5); this.reloadEnd = until; this.reloadStage = 9; }
    } else if (this.reloadEnd > t + 0.3) this.stopReload();
  }

  /** reload progress 0..1 (-1 = not reloading), with its sounds; completes the reload */
  private updateReload(ctx: SeatContext, w: number, t: number): number {
    if (this.reloadEnd < 0) return -1;
    if (t >= this.reloadEnd) {
      delete this.ammo[w];
      this.stopReload();
      this.ammoTouched = this.clock;
      return -1;
    }
    const p = Math.max(0, (t - this.reloadFrom) / (this.reloadEnd - this.reloadFrom));
    const stages = w === W_SHOTGUN
      ? [[0.14, 'shell'], [0.31, 'shell'], [0.48, 'shell'], [0.65, 'shell'], [0.84, 'bolt']] as const
      : [[0.04, 'magOut'], [0.55, 'magIn'], [0.8, 'bolt']] as const;
    const next = stages[this.reloadStage];
    if (next && p >= next[0]) {
      this.reloadStage++;
      ctx.audio.play(next[1], { gain: 0.75 });
      ctx.rumble(next[1] === 'bolt' ? 0.18 : 0.08, 0.2, 50);
    }
    return p;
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
    this.hud = new GunHud(ctx.hudRoot);
    this.root = this.hud.extra;
    this.scopeEl = document.createElement('div');
    this.scopeEl.className = 'gh-scope';
    this.hud.root.prepend(this.scopeEl);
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
          this.hud?.flash(0.1);
          ctx.audio.play('damage', { gain: 0.8 });
          ctx.rumble(Math.min(1, 0.35 + (ev.d ?? 0) / 60), head ? 0.8 : 0.45, 160 + (ev.d ?? 0) * 3);
        } else ctx.audio.play('shieldHit', { gain: 0.7 });
      }
      return true;
    }
    if (ev.k === 'dmg') {
      // where the shot that hurt me came from
      const at = ctx.posOf(me) ?? ctx.eye().pos;
      const dir = ctx.eye().dir;
      this.hud?.damage(ev.x ?? at.x, ev.z ?? at.z, ev.d ?? 0, !!ev.hd, { x: at.x, z: at.z, yaw: Math.atan2(dir.x, dir.z) });
      this.cameraKick.impulse(Math.min(2.2, 0.4 + (ev.d ?? 0) / 25));
      return true;
    }
    if (ev.k === 'k' && ev.v !== undefined) {
      if (ev.by !== undefined && this.o.killFeed !== false) {
        const html = `${this.nameHtml(ctx, ev.by)}${weaponIcon(ev.w ?? W_RIFLE)}${ev.hd ? headIcon() : ''}${this.nameHtml(ctx, ev.v)}`;
        this.addFeed(html, 5, ev.by === me || ev.v === me);
      }
      if (ev.v === me) {
        if (ev.by !== undefined) this.killerId = ev.by;
        this.deathInfo = { w: ev.w ?? W_RIFLE, head: !!ev.hd };
        this.deathPos = ctx.posOf(me) ?? null;
        if (this.o.respawn !== null) this.localDeadUntil = ctx.playTime() + this.o.respawn;
        else this.gone = true;
        this.stopReload();
        this.hud?.flash(1);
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
      this.refill();
      this.hud?.clearDamage();
      ctx.audio.play('shieldUp', { gain: 0.6 });
    }
    return true;
  }

  private confirmKill(ctx: SeatContext, v: number, head: boolean) {
    ctx.audio.play('killConfirm', { gain: 0.8, pitch: head ? 1.25 : 1 });
    this.hud?.kill(this.nameHtml(ctx, v), head);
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
      this.stopReload();
      if (this.ammoOf(w) === 0) this.startReload(ctx, w, t);
      ctx.audio.play('equip', { gain: 0.6 });
      ctx.send({ w: slot });
      return;
    }
    if (a === 'reload') { if (!this.reloading(t) && !this.o.holstered?.(ctx, ctx.myId)) this.startReload(ctx, this.weapon(ctx), t); return; }
    if (a !== 'fire') return;
    if (t < this.switchUntil) return;
    if (this.o.canFire && !this.o.canFire(ctx)) return;
    const w = this.weapon(ctx);
    const wd = this.o.weapon(w);
    if (t - this.lastFire < wd.cooldown) return;
    if (this.reloading(t + GUN.reloadSlack)) {
      if (!wd.auto && t - this.lastDryAt > 0.25) { this.lastDryAt = t; ctx.audio.play('dryFire', { gain: 0.45 }); }
      return;
    }
    const ammo = this.ammoOf(w);
    if (ammo === 0) { ctx.audio.play('dryFire', { gain: 0.6 }); this.startReload(ctx, w, t); return; }
    if (this.reloadEnd > 0) { delete this.ammo[w]; this.stopReload(); }
    this.lastFire = t;
    if (ammo > 0) {
      this.ammo[w] = this.ammoOf(w) - 1;
      this.ammoTouched = this.clock;
      if (this.ammo[w] === 0) this.startReload(ctx, w, t);
    }
    this.bloom = Math.min(16, this.bloom + (w === W_SHOTGUN ? 12 : w === W_MG ? 3.5 : 8));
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
    warmHeld(this.vm[w], w === W_MG ? 0.11 : w === W_SHOTGUN ? 0.55 : 0.4);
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
    if (holstered) this.stopReload();
    this.syncAmmo(ctx, w, t);
    const reload = playing && !dead && !holstered ? this.updateReload(ctx, w, t) : -1;
    const aimWanted = ctx.aiming() && playing && !dead && !holstered && t >= this.switchUntil && reload < 0;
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
      // reload pose: tip down and roll, a bump as the magazine seats, a jerk on the bolt
      const rp = Math.max(0, reload);
      const tilt = reload < 0 ? 0 : smooth(rp / 0.18) * (1 - smooth((rp - 0.8) / 0.2));
      const seat = reload < 0 ? 0 : bump(rp, ww === W_SHOTGUN ? 0.17 : 0.57) + (ww === W_SHOTGUN ? bump(rp, 0.34) + bump(rp, 0.51) + bump(rp, 0.68) : 0);
      const bolt = reload < 0 ? 0 : bump(rp, 0.84);
      g.position.set(0.2 * (1 - k) * view.vmX - tilt * 0.05, -0.19 * (1 - k) * view.vmY + adsY * k - (1 - pp) * 0.25 + r * 0.004 - tilt * 0.075 + seat * 0.022, 0.38 - k * 0.06 - r * 0.02 - bolt * 0.05);
      g.rotation.set(-r * 0.05 + tilt * 0.42 - seat * 0.08, -0.06 * (1 - k) - tilt * 0.3, tilt * 0.75 - bolt * 0.12);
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
    if (playing && !dead && reload < 0 && this.o.weapon(w).cooldown > 0.2) {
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
    this.bloom = Math.max(0, this.bloom - dt * (6 + this.bloom * 7));
    const hud = this.hud;
    if (!hud) return;
    const id = String(ctx.myId), max = this.o.maxHp(ctx);
    const wd = this.o.weapon(w), lo = this.o.loadout;
    const eye = ctx.eye(), at = ctx.posOf(ctx.myId) ?? eye.pos;
    // crosshair: as wide as the weapon's real spread cone on this view
    const cone = Math.tan(wd.spread) / Math.tan(ctx.camera.fov / 2) * (ctx.hudRoot.clientWidth / 2);
    const label = this.o.weaponLabel ?? ((x: number) => WEAPON_LABEL[x] ?? '');
    const showBars = !iAmOut && !this.gone;
    hud.update({
      dt,
      playing,
      dead: dead || !showBars,
      hp: dead ? 0 : (st?.hp?.[id] ?? max),
      max,
      color: this.o.hpColor(ctx),
      shield: (st?.p?.[id] ?? 0) > t,
      weapons: lo.map((x, i) => ({ w: x, name: label(x), ammo: this.ammoOf(x), mag: this.mag(x), key: `{${i + 1}|${['DLeft', 'DUp', 'DRight'][i]}}` })),
      active: Math.max(0, lo.indexOf(w)),
      reload,
      gap: (wd.pellets > 1 ? Math.max(18, cone) : 4 + cone) + this.bloom,
      ring: wd.pellets > 1,
      cross: scope < 0.5,
      clock: this.clockOverride ?? ctx.def.info.duration - Math.max(0, t),
      urgent: this.clockOverride === null,
      turret: this.turretHud,
      yaw: Math.atan2(eye.dir.x, eye.dir.z),
      x: at.x,
      z: at.z,
    });
    if (hud.beat > 0 && playing) ctx.audio.play('heartbeat', { gain: hud.beat * (ctx.locals().length > 1 ? 0.55 : 0.85) });
    // death card (respawn games)
    if (playing && this.o.respawn !== null && dead && !iAmOut) {
      const until = Math.max(this.localDeadUntil, st?.d?.[id] ?? 0);
      const by = this.killerId >= 0
        ? `von ${this.nameHtml(ctx, this.killerId)}${weaponIcon(this.deathInfo.w)}${this.deathInfo.head ? headIcon() : ''}`
        : '';
      hud.death({ by, left: Math.max(0, until - t), total: this.o.respawn });
    } else hud.death(null);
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

  dispose() {
    for (const o of this.owned) o.dispose();
    for (const g of this.vm) g?.dispose(false, true);
    for (const m of this.mats) m.dispose();
    for (const p of this.popups) p.tex.dispose();
    this.owned.length = 0; this.mats.length = 0; this.popups.length = 0;
    this.marks.clear();
    this.vm[0] = this.vm[1] = this.vm[2] = null;
    this.hud?.dispose();
    this.hud = null;
    this.root = null;
  }
}
