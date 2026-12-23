import { AbstractMesh, Color3, Mesh, MeshBuilder, StandardMaterial, VertexBuffer, type Camera, type Scene, type ShadowGenerator, type TransformNode } from '@babylonjs/core';
import type RAPIER from '@dimforge/rapier3d-compat';
import { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { getMinigame } from '@party/shared/minigames/index.ts';
import { ARENA_ORIGIN, type ArenaDef, type MinigameDef, type MinigameMeta } from '@party/shared/minigames/types.ts';
import { SEAT_LAYERS, SEAT_VIEWMODEL_LAYERS } from '../rig.ts';
import type { CameraInput, CameraPose, MgAction, MgViewContext, MinigameView, SeatContext, SeatView } from './types.ts';
import { MINIGAME_VIEWS } from './index.ts';
import { faceTint } from '../world/environment.ts';
import { fancy } from '../gfx/quality.ts';

type CtxBase = Omit<MgViewContext, 'def' | 'arena' | 'meshes' | 'meta' | 'playTime' | 'locals' | 'isLocal' | 'hideFor'>;

/** What the host needs from one local player (split-screen seat); main provides one per seat. */
export interface SeatLink {
  index: number;
  readonly myId: number;
  hudRoot: HTMLElement;
  camera: Camera;
  eye: MgViewContext['eye'];
  name: MgViewContext['name'];
  color: MgViewContext['color'];
  hitmarker: MgViewContext['hitmarker'];
  rumble: MgViewContext['rumble'];
  cooldown: MgViewContext['cooldown'];
  aiming: MgViewContext['aiming'];
  fireHeld: MgViewContext['fireHeld'];
  gunInHand: MgViewContext['gunInHand'];
  send: MgViewContext['send'];
  hotbar: MgViewContext['hotbar'];
  view: SeatContext['view'];
}

interface SeatSlot { key: string; index: number; ctx: SeatContext; view: SeatView }

/** the node itself (if it is a mesh) and every mesh below it */
function meshesOf(n: AbstractMesh | TransformNode): AbstractMesh[] {
  const out = n.getChildMeshes(false);
  if (n instanceof AbstractMesh) out.push(n);
  return out;
}

/** A bug in one minigame view must not take down the whole client: log once per hook, carry on. */
const reported = new Set<string>();
function safe<T>(label: string, fn: () => T): T | undefined {
  try { return fn(); } catch (err) {
    if (!reported.has(label)) { reported.add(label); console.error(`[minigame] ${label} failed`, err); }
    return undefined;
  }
}

interface Falling { mesh: Mesh; t: number }

/**
 * Client side of the minigame framework: builds the arena (meshes + prediction
 * colliders) when a minigame starts, keeps switched-off/kinematic objects in sync,
 * forwards state/events to the minigame's view and cleans everything up afterwards.
 */
export class MinigameHost {
  private scene: Scene;
  private shadow: ShadowGenerator;
  private world: RAPIER.World;
  private base: CtxBase;
  private serverTick: () => number;
  private key = '';
  private def: MinigameDef | null = null;
  private arena: ArenaDef | null = null;
  private meshes: (Mesh | null)[] = [];
  private colliders: ArenaColliders | null = null;
  private view: MinigameView | null = null;
  private ctx: MgViewContext | null = null;
  /** local players (seat order), see setSeats */
  private links: SeatLink[] = [];
  /** per-seat parts of a split-screen ready view (MinigameView.seat) */
  private seatViews: SeatSlot[] = [];
  private meta: MinigameMeta | null = null;
  private off = new Set<number>();
  private falling: Falling[] = [];
  private mat: StandardMaterial;

  constructor(scene: Scene, shadow: ShadowGenerator, world: RAPIER.World, base: CtxBase, serverTick: () => number) {
    this.scene = scene;
    this.shadow = shadow;
    this.world = world;
    this.base = base;
    this.serverTick = serverTick;
    this.mat = new StandardMaterial('arenaMat', scene);
    this.mat.diffuseColor = Color3.White();
    this.mat.specularColor = new Color3(0.08, 0.08, 0.08);
    // fancy levels have darker shadows: lift the sides facing away from the sun
    if (fancy) this.mat.ambientColor = new Color3(0.5, 0.5, 0.5);
  }

  /** a local player got eliminated in the running minigame */
  onOut: (id: number) => void = () => {};

  /** called when we enter a new minigame with the yaw our spawn faces */
  onEnter: (yaw: number) => void = () => {};

  get active() { return !!this.view; }
  /** the running view is a gun game: it handles the 'reload' action, pad X doesn't shoot */
  get reloads() { return !!this.view?.reloads; }
  /** the running view has per-seat parts (MinigameView.seat): its DOM lives in the seats' HUDs */
  get perSeat() { return !!this.view?.seat; }

  /** Local players changed (seat added / removed / got its id). Cheap when nothing changed. */
  setSeats(links: SeatLink[]) {
    this.links = links;
    this.syncSeatViews();
  }

  isLocal(id: number) { return id >= 0 && this.links.some((l) => l.myId === id); }

  private slotOf(seat: number) { return this.seatViews.find((s) => s.index === seat); }

  /** the running view's camera wish for one seat (see MinigameView.camera / SeatView.camera) */
  camera(seat: number, me: CameraInput): CameraPose | null | undefined {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view) return undefined;
    if (view.seat) {
      const sl = this.slotOf(seat);
      return sl?.view.camera ? safe('seat.camera', () => sl.view.camera!(sl.ctx, me)) : undefined;
    }
    if (seat !== 0 || !view.camera) return undefined;
    return safe('camera', () => view.camera!(ctx, me));
  }

  /** extra HUD line of one seat */
  hudLine(seat: number): string {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view) return '';
    if (view.seat) {
      const sl = this.slotOf(seat);
      return sl?.view.hud ? safe('seat.hud', () => sl.view.hud!(sl.ctx)) ?? '' : '';
    }
    return seat === 0 && view.hud ? safe('hud', () => view.hud!(ctx)) ?? '' : '';
  }

  /** Called with every GameView: starts, syncs and ends minigames. */
  setMeta(meta: MinigameMeta | null) {
    const key = meta ? `${meta.id}:${meta.seed}` : '';
    this.meta = meta; // set first: views may read ctx.meta() in mount()
    if (key !== this.key) {
      this.teardown();
      this.key = key;
      if (meta) this.setup(meta);
    }
    if (meta) this.syncOff(meta.off);
  }

  /** local button press of one seat during the minigame (instant feedback only) */
  action(seat: number, a: MgAction, slot?: number): boolean {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view || this.meta?.stage !== 'play') return false;
    if (view.seat) {
      const sl = this.slotOf(seat);
      if (sl?.view.action) return safe('seat.action', () => sl.view.action!(sl.ctx, a, slot)) === true;
    } else if (seat === 0 && view.action) safe('action', () => view.action!(ctx, a, slot));
    return false;
  }

  /** the running view's look-yaw override for one seat (see MinigameView.aimYaw) */
  aimYaw(seat: number, me: CameraInput): number | undefined {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view || this.meta?.stage !== 'play') return undefined;
    if (view.seat) {
      const sl = this.slotOf(seat);
      return sl?.view.aimYaw ? safe('seat.aimYaw', () => sl.view.aimYaw!(sl.ctx, me)) : undefined;
    }
    if (seat !== 0 || !view.aimYaw) return undefined;
    return safe('aimYaw', () => view.aimYaw!(ctx, me));
  }

  onState(s: unknown) {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view) return;
    if (view.state) safe('state', () => view.state!(ctx, s));
    for (const sl of this.seatViews) if (sl.view.state) safe('seat.state', () => sl.view.state!(sl.ctx, s));
  }

  /** public events (everyone got them): the shared view, then every seat view */
  onEvents(es: unknown[]) {
    if (!this.ctx) return;
    for (const e of es) {
      const ev = e as { k?: string; id?: number };
      if (ev.k === 'out' && typeof ev.id === 'number') {
        const mine = this.isLocal(ev.id);
        this.base.audio.play('death', { gain: mine ? 1 : 0.5 });
        if (mine) this.onOut(ev.id);
      }
      const ctx = this.ctx, view = this.view;
      if (view?.event) safe('event', () => view.event!(ctx, e));
      for (const sl of this.seatViews) if (sl.view.event) safe('seat.event', () => sl.view.event!(sl.ctx, e, false));
    }
  }

  /** private events sent to one seat's player (ctx.emitTo on the server) */
  onPrivate(seat: number, es: unknown[]) {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view) return;
    if (view.seat) {
      const sl = this.slotOf(seat);
      if (sl?.view.event) for (const e of es) safe('seat.event', () => sl.view.event!(sl.ctx, e, true));
    } else if (seat === 0 && view.event) {
      // not split-screen ready: the primary's private events go to the (primary's) view, as always
      for (const e of es) safe('event', () => view.event!(ctx, e));
    }
  }

  /** create / drop the per-seat parts so there is exactly one per local player */
  private syncSeatViews() {
    const ctx = this.ctx, view = this.view;
    const want = ctx && view?.seat ? this.links.filter((l) => l.myId >= 0) : [];
    const keys = new Set(want.map((l) => `${l.index}:${l.myId}`));
    for (const sl of [...this.seatViews]) {
      if (keys.has(sl.key)) continue;
      this.seatViews.splice(this.seatViews.indexOf(sl), 1);
      if (sl.view.dispose) safe('seat.dispose', () => sl.view.dispose!(sl.ctx));
    }
    if (!ctx || !view?.seat) return;
    for (const l of want) {
      const key = `${l.index}:${l.myId}`;
      if (this.seatViews.some((sl) => sl.key === key)) continue;
      const sctx = this.seatContext(ctx, l);
      const sv = safe('seat', () => view.seat!(sctx));
      if (!sv) continue;
      const slot: SeatSlot = { key, index: l.index, ctx: sctx, view: sv };
      this.seatViews.push(slot);
      this.seatViews.sort((a, b) => a.index - b.index);
      if (sv.mount) safe('seat.mount', () => sv.mount!(sctx));
    }
  }

  private seatContext(shared: MgViewContext, l: SeatLink): SeatContext {
    const idx = l.index;
    return {
      ...shared,
      myId: l.myId,
      seatIndex: idx,
      hudRoot: l.hudRoot,
      camera: l.camera,
      eye: l.eye, name: l.name, color: l.color,
      hitmarker: l.hitmarker, rumble: l.rumble, cooldown: l.cooldown, aiming: l.aiming, fireHeld: l.fireHeld, gunInHand: l.gunInHand, send: l.send, hotbar: l.hotbar,
      view: l.view,
      attachViewmodel: (n) => {
        n.parent = l.camera;
        for (const m of meshesOf(n)) { m.renderingGroupId = 1; m.layerMask = SEAT_VIEWMODEL_LAYERS[idx]; m.isPickable = false; }
      },
      onlyMe: (n) => { for (const m of meshesOf(n)) m.layerMask = SEAT_LAYERS[idx]; },
    };
  }

  private hideFor(n: AbstractMesh | TransformNode, playerId: number, hidden = true) {
    const l = this.links.find((x) => x.myId === playerId && playerId >= 0);
    if (!l) return;
    const bit = SEAT_LAYERS[l.index];
    for (const m of meshesOf(n)) {
      const mask = hidden ? m.layerMask & ~bit : m.layerMask | bit;
      if (mask !== m.layerMask) m.layerMask = mask;
    }
  }

  /** the yaw a participant's spawn faces in the running arena (undefined: not playing) */
  spawnYawFor(id: number): number | undefined {
    const a = this.arena, meta = this.meta;
    const idx = meta ? meta.participants.indexOf(id) : -1;
    if (!a || idx < 0 || !a.spawns.length) return undefined;
    const s = a.spawns[idx % a.spawns.length];
    const cx = a.spawns.reduce((acc, p) => acc + p.x, 0) / a.spawns.length;
    const cz = a.spawns.reduce((acc, p) => acc + p.z, 0) / a.spawns.length;
    return a.spawnYaw ?? Math.atan2(cx - s.x, cz - s.z);
  }

  /** key of the running minigame (`id:seed`, '' = none) */
  get runningKey() { return this.key; }

  private playTime(): number {
    if (!this.meta || this.meta.stage === 'intro') return -1;
    return (this.serverTick() - this.meta.playTick) / 60;
  }

  private setup(meta: MinigameMeta) {
    const def = getMinigame(meta.id);
    if (!def) return;
    this.def = def;
    this.arena = def.buildArena(meta.seed);
    this.colliders = new ArenaColliders(this.world, this.arena);
    this.meshes = this.buildMeshes(this.arena);
    this.off.clear();
    this.ctx = {
      ...this.base,
      def,
      arena: this.arena,
      meshes: this.meshes,
      meta: () => this.meta!,
      playTime: () => this.playTime(),
      locals: () => this.links.filter((l) => l.myId >= 0).map((l) => l.myId),
      isLocal: (id) => this.isLocal(id),
      hideFor: (n, id, hidden) => this.hideFor(n, id, hidden),
    };
    // face the arena like the server's spawn yaw (the client owns the camera direction)
    const yaw = this.spawnYawFor(this.base.myId);
    if (yaw !== undefined) this.onEnter(yaw);
    const factory = MINIGAME_VIEWS[def.info.id];
    this.view = factory ? factory() : {};
    const ctx = this.ctx, view = this.view;
    if (view.mount) safe('mount', () => view.mount!(ctx));
    this.syncSeatViews();
  }

  private buildMeshes(arena: ArenaDef): (Mesh | null)[] {
    const meshes = arena.objects.map((o, i) => {
      if (o.visible === false) return null;
      const m = o.kind === 'box'
        ? MeshBuilder.CreateBox('arena' + i, { width: o.hx * 2, height: o.hy * 2, depth: o.hz * 2 }, this.scene)
        : MeshBuilder.CreateCylinder('arena' + i, { diameter: o.hx * 2, height: o.hy * 2, tessellation: o.tess ?? 12 }, this.scene);
      m.convertToFlatShadedMesh();
      const c = Color3.FromHexString(o.color);
      const n = m.getTotalVertices(), col = new Float32Array(n * 4);
      const nrm = m.getVerticesData(VertexBuffer.NormalKind)!;
      for (let v = 0; v < n; v++) {
        // each face a slightly different shade: reads well from above
        const k = 0.92 + faceTint(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) * 0.12;
        col.set([c.r * k, c.g * k, c.b * k, 1], v * 4);
      }
      m.setVerticesData(VertexBuffer.ColorKind, col);
      m.material = this.mat;
      m.position.set(o.x, o.y, o.z);
      m.rotation.y = o.yaw ?? 0;
      m.rotation.x = o.pitch ?? 0;
      m.receiveShadows = true;
      m.isPickable = false;
      this.shadow.addShadowCaster(m, false);
      if (!o.kinematic) m.freezeWorldMatrix();
      return m;
    });
    return arena.merge ? this.mergeStatic(arena, meshes) : meshes;
  }

  /** big arenas: one mesh per quarter instead of hundreds of draw calls (appended after the object slots) */
  private mergeStatic(arena: ArenaDef, meshes: (Mesh | null)[]): (Mesh | null)[] {
    const quarters: Mesh[][] = [[], [], [], []];
    meshes.forEach((m, i) => {
      const o = arena.objects[i];
      if (!m || o.kinematic) return;
      quarters[(o.x > ARENA_ORIGIN.x ? 1 : 0) + (o.z > ARENA_ORIGIN.z ? 2 : 0)].push(m);
      this.shadow.removeShadowCaster(m, false);
      meshes[i] = null;
    });
    for (const q of quarters) {
      if (!q.length) continue;
      for (const m of q) m.unfreezeWorldMatrix();
      const m = Mesh.MergeMeshes(q, true, true)!;
      m.material = this.mat;
      m.receiveShadows = true;
      m.isPickable = false;
      this.shadow.addShadowCaster(m, false);
      m.freezeWorldMatrix();
      meshes.push(m);
    }
    return meshes;
  }

  /** Main menu backdrop: just the arena's look (no collision, no game logic). */
  private previewMeshes: (Mesh | null)[] = [];
  preview(id: string | null, seed = 1) {
    for (const m of this.previewMeshes) if (m) { this.shadow.removeShadowCaster(m, false); m.dispose(); }
    this.previewMeshes = [];
    const def = id ? getMinigame(id) : null;
    if (def) this.previewMeshes = this.buildMeshes(def.buildArena(seed));
  }

  private syncOff(off: number[]) {
    const want = new Set(off);
    for (const i of want) {
      if (this.off.has(i)) continue;
      const m = this.meshes[i];
      if (m) { m.unfreezeWorldMatrix(); this.falling.push({ mesh: m, t: 0 }); }
    }
    for (const i of this.off) {
      if (want.has(i)) continue;
      const m = this.meshes[i], o = this.arena?.objects[i];
      if (m && o) {
        this.falling = this.falling.filter((f) => f.mesh !== m);
        m.setEnabled(true);
        m.position.set(o.x, o.y, o.z);
        m.scaling.setAll(1);
      }
    }
    this.off = want;
    this.colliders?.setOff(off);
  }

  update(dt: number) {
    if (!this.ctx || !this.def || !this.arena) return;
    const t = this.playTime();
    if (this.def.animate && t >= 0) {
      this.def.animate(this.arena, t, (i, x, y, z, yaw) => {
        this.colliders?.move(i, x, y, z, yaw);
        const m = this.meshes[i];
        if (m) { m.position.set(x, y, z); m.rotation.y = yaw; }
      });
      this.colliders?.refresh();
    }
    // switched-off objects drop away and shrink
    for (const f of this.falling) {
      f.t += dt;
      f.mesh.position.y -= dt * (2 + f.t * 18);
      f.mesh.scaling.setAll(Math.max(0.01, 1 - f.t * 0.9));
      if (f.t > 1.1) f.mesh.setEnabled(false);
    }
    this.falling = this.falling.filter((f) => f.t <= 1.1);
    const ctx = this.ctx, view = this.view;
    if (view?.update) safe('update', () => view.update!(ctx, dt));
    for (const sl of this.seatViews) if (sl.view.update) safe('seat.update', () => sl.view.update!(sl.ctx, dt));
  }

  private teardown() {
    const ctx = this.ctx, view = this.view;
    for (const sl of this.seatViews) if (sl.view.dispose) safe('seat.dispose', () => sl.view.dispose!(sl.ctx));
    this.seatViews = [];
    if (ctx && view?.dispose) safe('dispose', () => view.dispose!(ctx));
    for (const m of this.meshes) if (m) { this.shadow.removeShadowCaster(m, false); m.dispose(); }
    this.meshes = [];
    this.colliders?.dispose();
    this.colliders = null;
    this.view = null;
    this.ctx = null;
    this.def = null;
    this.arena = null;
    this.falling = [];
    this.off.clear();
  }
}

