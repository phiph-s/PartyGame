import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3, VertexBuffer, VertexData, type Scene } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { TRON, tronHalf } from '@party/shared/minigames/tron.ts';
import { Boom } from './coinrain.ts';
import type { MinigameView, SeatView } from './types.ts';

/** segments per player trail (8 vertices each); ~70 s of hard turning fits */
const CAP = 5000;

/**
 * One player's light wall as a single mesh: every trail segment is a thin box (two sides + top,
 * 8 vertices) written into a preallocated buffer. New segments upload only their 24 floats
 * (`updateDirectly`), and the draw range (`indexCount`) grows with the trail: one draw call per
 * player, no per-frame allocations. The last segment is "live": it follows the cycle every frame.
 */
class TrailMesh {
  readonly mesh: Mesh;
  private pos: Float32Array;
  private vb: VertexBuffer;
  private n = 0;
  private live = false;
  private lx = 0; private lz = 0; private has = false;
  private y0: number; private y1: number;

  constructor(scene: Scene, mat: StandardMaterial, color: Color3) {
    this.y0 = TRON.floorY; this.y1 = TRON.floorY + TRON.trailH;
    this.pos = new Float32Array(CAP * 8 * 3);
    const col = new Float32Array(CAP * 8 * 4);
    const top = Color3.Lerp(color, Color3.White(), 0.5), bot = color.scale(0.75);
    const idx = new Uint32Array(CAP * 18);
    const tri = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 1, 5, 7, 1, 7, 3];
    for (let s = 0; s < CAP; s++) {
      for (let v = 0; v < 8; v++) {
        const c = v & 1 ? top : bot;
        col.set([c.r, c.g, c.b, 1], (s * 8 + v) * 4);
      }
      for (let k = 0; k < 18; k++) idx[s * 18 + k] = s * 8 + tri[k];
    }
    this.mesh = new Mesh('tronTrail', scene);
    const vd = new VertexData();
    vd.positions = this.pos; vd.colors = col; vd.indices = idx;
    vd.applyToMesh(this.mesh, true);
    this.vb = this.mesh.getVertexBuffer(VertexBuffer.PositionKind)!;
    this.mesh.material = mat;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.doNotSyncBoundingInfo = true;
    this.sync();
  }

  private write(s: number, ax: number, az: number, bx: number, bz: number) {
    let dx = bx - ax, dz = bz - az;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const w = TRON.trailW;
    // overlap the neighbours a little so joints have no gaps
    ax -= dx * w; az -= dz * w; bx += dx * w; bz += dz * w;
    const nx = dz * w, nz = -dx * w;
    const p = this.pos, o = s * 24, y0 = this.y0, y1 = this.y1;
    // left side: A bottom, A top, B bottom, B top; right side the same
    p[o] = ax - nx; p[o + 1] = y0; p[o + 2] = az - nz;
    p[o + 3] = ax - nx; p[o + 4] = y1; p[o + 5] = az - nz;
    p[o + 6] = bx - nx; p[o + 7] = y0; p[o + 8] = bz - nz;
    p[o + 9] = bx - nx; p[o + 10] = y1; p[o + 11] = bz - nz;
    p[o + 12] = ax + nx; p[o + 13] = y0; p[o + 14] = az + nz;
    p[o + 15] = ax + nx; p[o + 16] = y1; p[o + 17] = az + nz;
    p[o + 18] = bx + nx; p[o + 19] = y0; p[o + 20] = bz + nz;
    p[o + 21] = bx + nx; p[o + 22] = y1; p[o + 23] = bz + nz;
    this.vb.updateDirectly(p.subarray(o, o + 24), o);
  }

  private sync() {
    const segs = this.n + (this.live ? 1 : 0);
    this.mesh.subMeshes[0].indexCount = segs * 18;
    this.mesh.setEnabled(segs > 0);
  }

  add(x: number, z: number) {
    if (this.has && this.n < CAP - 1) { this.write(this.n, this.lx, this.lz, x, z); this.n++; }
    this.lx = x; this.lz = z; this.has = true;
    this.live = false;
    this.sync();
  }

  /** live piece from the last point to the cycle (null: none) */
  head(x: number | null, z = 0) {
    const want = x !== null && this.has && this.n < CAP - 1 && Math.hypot(x - this.lx, z - this.lz) > 0.02;
    if (want) this.write(this.n, this.lx, this.lz, x!, z);
    if (want !== this.live) { this.live = want; this.sync(); }
  }

  dispose() { this.mesh.dispose(); }
}

/**
 * Lichtrenner view: neon grid floor, one TrailMesh per player fed by the server's point events
 * plus a live piece to the cycle, a glowing border that closes in, crash explosions, and a
 * top-down camera that follows your cycle a little.
 */
export function createTronView(): MinigameView {
  const trails = new Map<number, TrailMesh>();
  const mats: StandardMaterial[] = [];
  const meshes: Mesh[] = [];
  const border: Mesh[] = [];
  const danger: Mesh[] = [];
  let boom: Boom | null = null;
  let ready: Record<number, number> = {};
  let clock = 0, lastHalf = -1;

  const unlit = (scene: Scene, c: Color3, alpha = 1) => {
    const m = new StandardMaterial('tronMat', scene);
    m.diffuseColor = Color3.Black(); m.specularColor = Color3.Black();
    m.emissiveColor = c; m.disableLighting = true; m.alpha = alpha;
    mats.push(m);
    return m;
  };

  const placeBorder = (h: number) => {
    const { x: ox, z: oz } = ARENA_ORIGIN, y = TRON.floorY + 0.3, F = TRON.floorHalf;
    const t = 0.25;
    // N, S, E, W bars
    border[0].position.set(ox, y, oz + h + t); border[0].scaling.set(h + t * 2, 1, 1);
    border[1].position.set(ox, y, oz - h - t); border[1].scaling.set(h + t * 2, 1, 1);
    border[2].position.set(ox + h + t, y, oz); border[2].scaling.set(1, 1, h + t * 2);
    border[3].position.set(ox - h - t, y, oz); border[3].scaling.set(1, 1, h + t * 2);
    // red zone outside the border
    const d = Math.max(0.01, F - h), my = TRON.floorY + 0.015;
    danger[0].position.set(ox, my, oz + h + d / 2); danger[0].scaling.set(F * 2, 1, d);
    danger[1].position.set(ox, my, oz - h - d / 2); danger[1].scaling.set(F * 2, 1, d);
    danger[2].position.set(ox + h + d / 2, my, oz); danger[2].scaling.set(d, 1, h * 2);
    danger[3].position.set(ox - h - d / 2, my, oz); danger[3].scaling.set(d, 1, h * 2);
    for (const m of danger) m.setEnabled(d > 0.05);
  };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      boom = new Boom(scene);
      const trailMat = new StandardMaterial('tronTrailMat', scene);
      trailMat.disableLighting = true;
      // unlit: final color = emissive (white) x vertex color
      trailMat.diffuseColor = Color3.Black(); trailMat.specularColor = Color3.Black();
      trailMat.emissiveColor = Color3.White();
      trailMat.backFaceCulling = false;
      mats.push(trailMat);
      for (const id of ctx.meta().participants) trails.set(id, new TrailMesh(scene, trailMat, Color3.FromHexString(ctx.color(id))));
      // neon grid: one line system
      const F = TRON.floorHalf, { x: ox, z: oz } = ARENA_ORIGIN, y = TRON.floorY + 0.01;
      const lines: Vector3[][] = [];
      for (let v = -F + 1; v <= F - 1 + 1e-6; v += 2) {
        lines.push([new Vector3(ox + v, y, oz - F), new Vector3(ox + v, y, oz + F)]);
        lines.push([new Vector3(ox - F, y, oz + v), new Vector3(ox + F, y, oz + v)]);
      }
      const grid = MeshBuilder.CreateLineSystem('tronGrid', { lines }, scene);
      grid.color = Color3.FromHexString('#3d5fa8');
      grid.isPickable = false;
      meshes.push(grid);
      const bm = unlit(scene, Color3.FromHexString('#9ff3ff'));
      for (let i = 0; i < 4; i++) {
        const b = MeshBuilder.CreateBox('tronBorder', { width: i < 2 ? 2 : 0.5, height: 0.6, depth: i < 2 ? 0.5 : 2 }, scene);
        b.material = bm; b.isPickable = false; meshes.push(b); border.push(b);
        const z = MeshBuilder.CreateBox('tronDanger', { width: 1, height: 0.01, depth: 1 }, scene);
        z.material = unlit(scene, Color3.FromHexString('#ff3b5c'), 0.35); z.isPickable = false; meshes.push(z); danger.push(z);
      }
      placeBorder(TRON.half0);
    },

    state(_ctx, s) { ready = (s as { r: Record<number, number> }).r ?? ready; },

    event(ctx, e) {
      const ev = e as { k: string; p?: number[]; id?: number; x?: number; z?: number; by?: number };
      if (ev.k === 'p' && ev.p) {
        for (let i = 0; i + 2 < ev.p.length; i += 3) trails.get(ev.p[i])?.add(ev.p[i + 1], ev.p[i + 2]);
      } else if (ev.k === 'x' && ev.id !== undefined) {
        const at = { x: ev.x!, y: TRON.floorY + 0.6, z: ev.z! };
        trails.get(ev.id)?.head(null);
        boom?.fire(at, 1.8);
        ctx.audio.play('trapHit', { at, gain: ctx.isLocal(ev.id) ? 1 : 0.7, pitch: 0.8 });
      } else if (ev.k === 'boost' && ev.id !== undefined) {
        ctx.audio.play('magnet', { at: ctx.posOf(ev.id), gain: ctx.isLocal(ev.id) ? 0.8 : 0.4, pitch: 1.4 });
      }
    },

    update(ctx, dt) {
      clock += dt;
      boom?.update(dt);
      const m = ctx.meta();
      const t = ctx.playTime();
      const h = tronHalf(Math.max(0, t));
      if (Math.abs(h - lastHalf) > 1e-3) { placeBorder(h); lastHalf = h; }
      if (t > TRON.shrinkStart - 4 && t < TRON.shrinkEnd) {
        const k = 0.6 + 0.4 * Math.sin(clock * 10);
        for (const b of border) b.scaling.y = k * 1.2;
      }
      if (m.stage !== 'play') return;
      for (const [id, tr] of trails) {
        if (m.out.includes(id)) { tr.head(null); continue; }
        const p = ctx.posOf(id);
        if (p) tr.head(p.x, p.z); else tr.head(null);
      }
    },

    /** one local rider: own follow camera + turbo HUD line */
    seat(): SeatView {
      let camX: number = ARENA_ORIGIN.x, camZ: number = ARENA_ORIGIN.z, camH = 40;
      return {
        camera(sc, me) {
          const { x: ox, z: oz } = ARENA_ORIGIN;
          const out = sc.meta().out.includes(sc.myId) || sc.meta().stage === 'results';
          const h = tronHalf(Math.max(0, sc.playTime()));
          // follow my cycle part of the way; when out, look at the whole (remaining) arena
          const tx = out ? ox : ox + (me.pos.x - ox) * 0.55, tz = out ? oz : oz + (me.pos.z - oz) * 0.55;
          const th = out ? 22 + h * 1.4 : 26 + h * 0.45;
          const k = Math.min(1, me.dt * 3);
          camX += (tx - camX) * k; camZ += (tz - camZ) * k; camH += (th - camH) * k;
          return { pos: { x: camX, y: TRON.floorY + camH, z: camZ - camH * 0.36 }, target: { x: camX, y: TRON.floorY, z: camZ + 1 }, fov: 1.05, fitV: true };
        },

        hud(sc) {
          const m = sc.meta();
          if (m.out.includes(sc.myId)) return 'Ausgeschieden – schau zu!';
          if (m.stage !== 'play') return '';
          const left = (ready[sc.myId] ?? 0) - sc.playTime();
          return left > 0 ? `Turbo in ${Math.ceil(left)} s` : 'Turbo bereit · Leertaste';
        },
      };
    },

    dispose() {
      for (const tr of trails.values()) tr.dispose();
      trails.clear();
      for (const m of meshes) m.dispose();
      for (const m of mats) m.dispose();
      boom?.dispose();
    },
  };
}
