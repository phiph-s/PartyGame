import { Color3, Mesh, MeshBuilder, StandardMaterial, VertexBuffer, type Scene, type ShadowGenerator } from '@babylonjs/core';
import type RAPIER from '@dimforge/rapier3d-compat';
import { ArenaColliders } from '@party/shared/minigames/arena.ts';
import { getMinigame } from '@party/shared/minigames/index.ts';
import type { ArenaDef, MinigameDef, MinigameMeta } from '@party/shared/minigames/types.ts';
import type { CameraInput, CameraPose, MgViewContext, MinigameView } from './types.ts';
import { MINIGAME_VIEWS } from './index.ts';

type CtxBase = Omit<MgViewContext, 'def' | 'arena' | 'meshes' | 'meta' | 'playTime'>;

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
  }

  /** we got eliminated in the running minigame */
  onOut: () => void = () => {};

  /** called when we enter a new minigame with the yaw our spawn faces */
  onEnter: (yaw: number) => void = () => {};

  get active() { return !!this.view; }
  /** the running view's camera wish (see MinigameView.camera) */
  camera(me: CameraInput): CameraPose | null | undefined {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view?.camera) return undefined;
    return safe('camera', () => view.camera!(ctx, me));
  }
  get hudLine(): string {
    const ctx = this.ctx, view = this.view;
    return ctx && view?.hud ? safe('hud', () => view.hud!(ctx)) ?? '' : '';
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

  /** local button press during the minigame (instant feedback only) */
  action(a: 'fire' | 'alt' | 'jump' | 'slot' | 'cycle', slot?: number) {
    const ctx = this.ctx, view = this.view;
    if (ctx && view?.action && this.meta?.stage === 'play') safe('action', () => view.action!(ctx, a, slot));
  }

  /** the running view's look-yaw override (see MinigameView.aimYaw) */
  aimYaw(me: CameraInput): number | undefined {
    const ctx = this.ctx, view = this.view;
    if (!ctx || !view?.aimYaw || this.meta?.stage !== 'play') return undefined;
    return safe('aimYaw', () => view.aimYaw!(ctx, me));
  }

  onState(s: unknown) {
    const ctx = this.ctx, view = this.view;
    if (ctx && view?.state) safe('state', () => view.state!(ctx, s));
  }
  onEvents(es: unknown[]) {
    if (!this.ctx) return;
    for (const e of es) {
      const ev = e as { k?: string; id?: number };
      if (ev.k === 'out' && typeof ev.id === 'number') {
        this.base.audio.play('death', { gain: ev.id === this.base.myId ? 1 : 0.5 });
        if (ev.id === this.base.myId) this.onOut();
      }
      const ctx = this.ctx, view = this.view;
      if (view?.event) safe('event', () => view.event!(ctx, e));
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
    };
    // face the arena like the server's spawn yaw (the client owns the camera direction)
    const yaw = this.spawnYawFor(this.base.myId);
    if (yaw !== undefined) this.onEnter(yaw);
    const factory = MINIGAME_VIEWS[def.info.id];
    this.view = factory ? factory() : {};
    const ctx = this.ctx, view = this.view;
    if (view.mount) safe('mount', () => view.mount!(ctx));
  }

  private buildMeshes(arena: ArenaDef): (Mesh | null)[] {
    return arena.objects.map((o, i) => {
      if (o.visible === false) return null;
      const m = o.kind === 'box'
        ? MeshBuilder.CreateBox('arena' + i, { width: o.hx * 2, height: o.hy * 2, depth: o.hz * 2 }, this.scene)
        : MeshBuilder.CreateCylinder('arena' + i, { diameter: o.hx * 2, height: o.hy * 2, tessellation: o.tess ?? 12 }, this.scene);
      m.convertToFlatShadedMesh();
      const c = Color3.FromHexString(o.color);
      const n = m.getTotalVertices(), col = new Float32Array(n * 4);
      for (let v = 0; v < n; v++) {
        // faces facing up a bit brighter, sides darker: reads well from above
        const k = 0.92 + ((Math.floor(v / 3) * 2654435761) >>> 0) / 4294967296 * 0.12;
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
  }

  private teardown() {
    const ctx = this.ctx, view = this.view;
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

