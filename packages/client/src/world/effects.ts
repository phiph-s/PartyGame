import { Color3, Matrix, Mesh, MeshBuilder, Quaternion, StandardMaterial, TransformNode, Vector3, type Scene, type ShadowGenerator } from '@babylonjs/core';
import { makeTrophy } from './board.ts';
import { TILE_RADIUS, type BoardDef } from '@party/shared/board.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { Spring } from '@party/shared/spring.ts';

/*
 * Short-lived item effects. Everything is pooled so firing never allocates meshes.
 */

interface Tracer {
  mesh: Mesh; mat: StandardMaterial; life: number; max: number;
  from: Vector3; dir: Vector3; len: number; speed: number; trail: number;
}
interface Coin { mesh: Mesh; t: number; dur: number; from: () => Vec3; to: () => Vec3; spin: number; onArrive?: () => void; active: boolean }
interface TrapView { node: TransformNode; pop: Spring; snap: number }
interface Particle {
  mesh: Mesh; active: boolean; life: number; max: number;
  p: Vector3; v: Vector3; spin: Vector3; gravity: number; drag: number;
  /** blood: leave a splat where it lands */
  splat: boolean;
}
/** Raycast against the static world: hit point + surface normal, or null. */
export type ParticleKind = 'blood' | 'dust' | 'gold' | 'fire' | 'smoke' | 'spark' | 'ice';
export type RayHitFn = (o: Vec3, d: Vec3, maxDist: number) => { point: Vec3; normal: Vec3 } | null;

const UP = new Vector3(0, 1, 0);

export class Effects {
  private scene: Scene;
  private board: BoardDef;
  private shadow: ShadowGenerator;
  private tracers: Tracer[] = [];
  private coins: Coin[] = [];
  private coinMat: StandardMaterial;
  private traps = new Map<number, TrapView>();
  private spikeMat: StandardMaterial;
  private ring: Mesh;
  private ringTile = -1;
  private t = 0;
  private particles: Particle[] = [];
  private pmat: Record<ParticleKind, StandardMaterial>;
  private confettiMats: StandardMaterial[] = [];
  private decals: Mesh[] = [];
  private decalNext = 0;
  private decalMat: Record<'hole' | 'blood', StandardMaterial>;
  private bodyDecals = new Map<number, Mesh[]>();
  private overhead: { node: TransformNode; pos: () => Vec3 | undefined; until: number; pop: Spring } | null = null;
  rayHit: RayHitFn = () => null;

  /** the map changed (lobby): traps/highlights refer to the new board's tiles */
  setBoard(board: BoardDef) { this.board = board; this.setTraps([]); this.highlightTile(-1); }

  constructor(scene: Scene, board: BoardDef, shadow: ShadowGenerator) {
    this.scene = scene;
    this.board = board;
    this.shadow = shadow;
    for (let i = 0; i < 32; i++) {
      const mat = new StandardMaterial('tracerMat', scene);
      mat.disableLighting = true;
      mat.emissiveColor = Color3.White();
      mat.alpha = 0;
      const mesh = MeshBuilder.CreateCylinder('tracer', { height: 1, diameter: 0.05, tessellation: 5 }, scene);
      mesh.material = mat;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      mesh.rotationQuaternion = new Quaternion();
      this.tracers.push({ mesh, mat, life: 0, max: 1, from: new Vector3(), dir: new Vector3(), len: 0, speed: 0, trail: 0 });
    }
    this.coinMat = new StandardMaterial('coinMat', scene);
    this.coinMat.diffuseColor = Color3.FromHexString('#ffc531');
    this.coinMat.emissiveColor = Color3.FromHexString('#7a5200');
    this.coinMat.specularColor = Color3.FromHexString('#fff3b0');
    for (let i = 0; i < 14; i++) {
      const mesh = MeshBuilder.CreateCylinder('coin', { height: 0.05, diameter: 0.32, tessellation: 10 }, scene);
      mesh.material = this.coinMat;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      this.coins.push({ mesh, t: 0, dur: 1, from: () => ({ x: 0, y: 0, z: 0 }), to: () => ({ x: 0, y: 0, z: 0 }), spin: 0, active: false });
    }
    this.spikeMat = new StandardMaterial('spikeMat', scene);
    this.spikeMat.diffuseColor = Color3.FromHexString('#5d6470');
    this.spikeMat.specularColor = Color3.FromHexString('#c8d0dc');
    this.spikeMat.specularPower = 40;

    const ringMat = new StandardMaterial('ringMat', scene);
    ringMat.disableLighting = true;
    ringMat.emissiveColor = Color3.FromHexString('#ffd34d');
    this.ring = MeshBuilder.CreateTorus('tileRing', { diameter: TILE_RADIUS * 2.1, thickness: 0.12, tessellation: 6 }, scene);
    this.ring.material = ringMat;
    this.ring.isPickable = false;
    this.ring.setEnabled(false);

    const mat = (name: string, c: string, emissive = 0, unlit = false) => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = Color3.FromHexString(c);
      m.emissiveColor = Color3.FromHexString(c).scale(emissive);
      m.specularColor = Color3.Black();
      m.disableLighting = unlit;
      return m;
    };
    this.pmat = {
      blood: mat('blood', '#6e0812', 0), dust: mat('dust', '#9a8f7c', 0.1), gold: mat('gold', '#ffc531', 0.5),
      fire: mat('fire', '#ff8a1f', 1, true), smoke: mat('smoke', '#8d8d94', 0.3), spark: mat('spark', '#c98bff', 1, true), ice: mat('ice', '#7fe9ff', 1, true),
    };
    this.confettiMats = ['#ff5a5f', '#3fa7ff', '#ffc531', '#4fd67a', '#b06bff', '#ffffff'].map((c, i) => mat('confetti' + i, c, 0.4));
    for (let i = 0; i < 180; i++) {
      const mesh = MeshBuilder.CreateBox('particle', { size: 1 }, scene);
      mesh.isPickable = false;
      mesh.setEnabled(false);
      this.particles.push({ mesh, active: false, life: 0, max: 1, p: new Vector3(), v: new Vector3(), spin: new Vector3(), gravity: 0, drag: 0, splat: false });
    }
    this.decalMat = { hole: mat('hole', '#16181d'), blood: mat('bloodDecal', '#4a0610', 0) };
    for (const m of Object.values(this.decalMat)) { m.zOffset = -2; } // draw on top of the surface without z-fighting
    for (let i = 0; i < 90; i++) {
      const d = MeshBuilder.CreateCylinder('decal', { height: 0.01, diameter: 1, tessellation: 7 }, scene);
      d.isPickable = false;
      d.setEnabled(false);
      d.rotationQuaternion = new Quaternion();
      this.decals.push(d);
    }
  }

  // ---------------- impacts, blood, decals ----------------

  /** pooled particle (also used by the item effects) */
  spawn(kind: ParticleKind | 'confetti', p: Vec3, v: Vec3, size: number, life: number, gravity: number, drag: number, splat = false) {
    const pt = this.particles.find((x) => !x.active);
    if (!pt) return;
    pt.active = true;
    pt.life = pt.max = life;
    pt.p.set(p.x, p.y, p.z);
    pt.v.set(v.x, v.y, v.z);
    pt.spin.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18);
    pt.gravity = gravity;
    pt.drag = drag;
    pt.splat = splat;
    pt.mesh.material = kind === 'confetti' ? this.confettiMats[Math.floor(Math.random() * this.confettiMats.length)] : this.pmat[kind];
    pt.mesh.scaling.set(size, kind === 'confetti' ? size * 0.25 : size, size);
    pt.mesh.position.copyFrom(pt.p);
    pt.mesh.setEnabled(true);
  }

  /** Flat mark on a surface (bullet hole or blood). Oldest marks get recycled. */
  decal(kind: 'hole' | 'blood', point: Vec3, normal: Vec3, size: number) {
    const d = this.decals[this.decalNext];
    this.decalNext = (this.decalNext + 1) % this.decals.length;
    d.parent = null;
    d.material = this.decalMat[kind];
    const n = new Vector3(normal.x, normal.y, normal.z).normalize();
    d.position.set(point.x + n.x * 0.012, point.y + n.y * 0.012, point.z + n.z * 0.012);
    Quaternion.FromUnitVectorsToRef(UP, n, d.rotationQuaternion!);
    d.rotationQuaternion!.multiplyInPlace(Quaternion.RotationAxis(UP, Math.random() * 6.28));
    const s = size * (0.75 + Math.random() * 0.5);
    d.scaling.set(s, 1, s * (kind === 'blood' ? 0.6 + Math.random() * 0.5 : 1));
    d.setEnabled(true);
  }

  /** A shot hit the world: hole + dust puff. */
  impactWorld(o: Vec3, d: Vec3, len: number) {
    const hit = this.rayHit(o, d, len + 0.6);
    const point = hit?.point ?? { x: o.x + d.x * len, y: o.y + d.y * len, z: o.z + d.z * len };
    const normal = hit?.normal ?? { x: -d.x, y: -d.y, z: -d.z };
    this.decal('hole', point, normal, 0.13);
    for (let i = 0; i < 5; i++) {
      const sp = 1.5 + Math.random() * 2.5;
      this.spawn('dust', point, {
        x: normal.x * sp + (Math.random() - 0.5) * 2, y: normal.y * sp + Math.random() * 1.5, z: normal.z * sp + (Math.random() - 0.5) * 2,
      }, 0.05 + Math.random() * 0.05, 0.45, 9, 2.5);
    }
  }

  /** A shot hit a player: blood spray along the shot that splats where it lands. */
  impactBody(point: Vec3, d: Vec3, strength = 1) {
    const n = Math.round(4 + strength * 4);
    for (let i = 0; i < n; i++) {
      const sp = 2 + Math.random() * 4;
      this.spawn('blood', point, {
        x: d.x * sp + (Math.random() - 0.5) * 2.2, y: d.y * sp + 0.5 + Math.random() * 2.2, z: d.z * sp + (Math.random() - 0.5) * 2.2,
      }, 0.05 + Math.random() * 0.06, 1.6, 14, 0.4, true);
    }
  }

  /** Bullet hole that sticks to a body (moves with the figure). */
  bodyDecal(id: number, attach: TransformNode, point: Vec3, d: Vec3) {
    const list = this.bodyDecals.get(id) ?? [];
    if (list.length >= 10) list.shift()!.dispose();
    const m = MeshBuilder.CreateCylinder('bodyHole', { height: 0.01, diameter: 0.11, tessellation: 7 }, this.decals[0].getScene());
    m.material = this.decalMat.blood;
    m.isPickable = false;
    attach.computeWorldMatrix(true);
    const inv = Matrix.Invert(attach.getWorldMatrix());
    m.parent = attach;
    m.position = Vector3.TransformCoordinates(new Vector3(point.x - d.x * 0.03, point.y - d.y * 0.03, point.z - d.z * 0.03), inv);
    const nLocal = Vector3.TransformNormal(new Vector3(-d.x, -d.y, -d.z), inv).normalize();
    m.rotationQuaternion = new Quaternion();
    Quaternion.FromUnitVectorsToRef(UP, nLocal, m.rotationQuaternion);
    list.push(m);
    this.bodyDecals.set(id, list);
  }

  /** Remove marks (holes, blood) above height `minY` – e.g. everything in the sky arenas between minigames. */
  clearDecals(minY = -Infinity) {
    for (const d of this.decals) if (d.isEnabled() && d.getAbsolutePosition().y >= minY) d.setEnabled(false);
  }

  clearBody(id: number) {
    for (const m of this.bodyDecals.get(id) ?? []) m.dispose();
    this.bodyDecals.delete(id);
  }

  // ---------------- celebrations ----------------

  confetti(p: Vec3) {
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2, r = 1 + Math.random() * 3;
      this.spawn('confetti', { x: p.x, y: p.y + 1.8, z: p.z }, { x: Math.cos(a) * r, y: 4 + Math.random() * 5, z: Math.sin(a) * r },
        0.12 + Math.random() * 0.06, 2.2 + Math.random(), 6, 1.6);
    }
  }

  /** A trophy floating above a player's head for a few seconds. */
  trophyOver(pos: () => Vec3 | undefined, seconds = 3.5) {
    if (!this.overhead) {
      const node = makeTrophy(this.decals[0].getScene());
      this.overhead = { node, pos, until: 0, pop: new Spring(5, 0.4, 0) };
    }
    const o = this.overhead;
    o.pos = pos;
    o.until = this.t + seconds;
    o.pop.x = 0; o.pop.v = 0; o.pop.target = 1;
    o.node.setEnabled(true);
  }

  /** A glowing line that fades out quickly. */
  tracer(o: Vec3, d: Vec3, len: number, color: Color3, life = 0.18) {
    const tr = this.tracers.find((x) => x.life <= 0) ?? this.tracers.reduce((a, b) => (a.life < b.life ? a : b));
    const dir = new Vector3(d.x, d.y, d.z).normalize();
    tr.mesh.position.set(o.x + d.x * len / 2, o.y + d.y * len / 2, o.z + d.z * len / 2);
    Quaternion.FromUnitVectorsToRef(UP, dir, tr.mesh.rotationQuaternion!);
    tr.mesh.scaling.set(1, Math.max(0.01, len), 1);
    tr.mat.emissiveColor = color;
    tr.life = tr.max = life;
    tr.mat.alpha = 1;
    tr.speed = 0;
    tr.mesh.setEnabled(true);
  }

  /** A short streak flying to the hit point; unlike a hitscan ray it does not paint the whole path at once. */
  bullet(o: Vec3, d: Vec3, len: number, color: Color3, speed = 150) {
    const tr = this.tracers.find((x) => x.life <= 0) ?? this.tracers.reduce((a, b) => (a.life < b.life ? a : b));
    tr.from.set(o.x, o.y, o.z);
    tr.dir.set(d.x, d.y, d.z).normalize();
    tr.len = Math.max(0.01, len);
    tr.speed = speed;
    tr.trail = Math.min(2.2, tr.len);
    tr.life = tr.max = tr.len / speed + 0.07;
    tr.mat.emissiveColor = color;
    tr.mat.alpha = 1;
    Quaternion.FromUnitVectorsToRef(UP, tr.dir, tr.mesh.rotationQuaternion!);
    tr.mesh.scaling.set(0.65, tr.trail, 0.65);
    tr.mesh.position.copyFrom(tr.from);
    tr.mesh.setEnabled(true);
  }

  /** Coins flying in an arc from one (moving) point to another, staggered. */
  coinFlight(from: () => Vec3, to: () => Vec3, count: number, onArrive: () => void) {
    let k = 0;
    for (const c of this.coins) {
      if (c.active) continue;
      if (k >= Math.min(count, this.coins.length)) break;
      c.active = true;
      c.t = -k * 0.07; // stagger
      c.dur = 0.75 + Math.random() * 0.15;
      c.from = from; c.to = to;
      c.spin = (Math.random() - 0.5) * 20;
      c.onArrive = onArrive;
      k++;
    }
  }

  /** Spikes on trapped tiles: create/remove to match the server state. */
  setTraps(traps: { tile: number; owner: number }[]) {
    const want = new Set(traps.map((t) => t.tile));
    for (const [tile, v] of this.traps) {
      if (!want.has(tile)) { v.node.dispose(); this.traps.delete(tile); }
    }
    for (const tile of want) {
      if (this.traps.has(tile)) continue;
      const n = this.board.nodes[tile];
      const node = new TransformNode('trap', this.scene);
      node.position.set(n.x, n.y + 0.02, n.z);
      for (let i = 0; i < 7; i++) {
        const a = (i / 6) * Math.PI * 2, r = i === 6 ? 0 : 0.5;
        const spike = MeshBuilder.CreateCylinder('spike', { height: 0.55, diameterTop: 0, diameterBottom: 0.22, tessellation: 4 }, this.scene);
        spike.position.set(Math.cos(a) * r, 0.27, Math.sin(a) * r);
        spike.material = this.spikeMat;
        spike.parent = node;
        spike.isPickable = false;
        this.shadow.addShadowCaster(spike, false);
      }
      const pop = new Spring(5, 0.4, 0);
      pop.target = 1;
      this.traps.set(tile, { node, pop, snap: 0 });
    }
  }

  /** Make the spikes jab up (someone stepped in). */
  trapSnap(tile: number) {
    const v = this.traps.get(tile);
    if (v) v.snap = 1;
  }

  /** Highlight ring for tile targeting (-1 = hide). */
  highlightTile(tile: number) {
    this.ringTile = tile;
    this.ring.setEnabled(tile >= 0);
  }

  update(dt: number) {
    this.t += dt;
    for (const pt of this.particles) {
      if (!pt.active) continue;
      pt.life -= dt;
      pt.v.y -= pt.gravity * dt;
      pt.v.scaleInPlace(Math.max(0, 1 - pt.drag * dt));
      const step = pt.v.scale(dt);
      if (pt.splat) {
        const len = step.length();
        if (len > 1e-4) {
          const hit = this.rayHit(pt.p, { x: step.x / len, y: step.y / len, z: step.z / len }, len);
          if (hit) { this.decal('blood', hit.point, hit.normal, 0.12 + Math.random() * 0.16); pt.life = 0; }
        }
      }
      pt.p.addInPlace(step);
      pt.mesh.position.copyFrom(pt.p);
      pt.mesh.rotation.addInPlace(pt.spin.scale(dt));
      if (pt.life <= 0) { pt.active = false; pt.mesh.setEnabled(false); continue; }
      if (pt.life < 0.3) pt.mesh.scaling.scaleInPlace(Math.max(0.5, 1 - dt * 5)); // shrink out
    }
    if (this.overhead) {
      const o = this.overhead, p = o.pos();
      if (this.t > o.until) o.pop.target = 0;
      const s = Math.max(0.01, o.pop.update(dt));
      if (!p || (this.t > o.until && s < 0.05)) o.node.setEnabled(false);
      else {
        o.node.position.set(p.x, p.y + 1.45 + Math.sin(this.t * 3) * 0.08, p.z);
        o.node.rotation.y += dt * 2.2;
        o.node.scaling.setAll(s * 0.8);
      }
    }
    for (const tr of this.tracers) {
      if (tr.life <= 0) continue;
      tr.life -= dt;
      const u = Math.max(0, tr.life / tr.max);
      tr.mat.alpha = Math.min(1, u * 1.6) * (0.35 + 0.65 * u);
      if (tr.speed > 0) {
        const age = tr.max - tr.life;
        const head = Math.min(tr.len, age * tr.speed);
        const tail = Math.max(0, head - tr.trail);
        const shown = Math.max(0.01, head - tail);
        tr.mesh.scaling.y = shown;
        tr.mesh.position.set(tr.from.x + tr.dir.x * (tail + shown / 2), tr.from.y + tr.dir.y * (tail + shown / 2), tr.from.z + tr.dir.z * (tail + shown / 2));
      }
      if (tr.life <= 0) tr.mesh.setEnabled(false);
    }
    for (const c of this.coins) {
      if (!c.active) continue;
      c.t += dt;
      if (c.t < 0) { c.mesh.setEnabled(false); continue; }
      const u = Math.min(1, c.t / c.dur);
      const a = c.from(), b = c.to();
      const e = u * u * (3 - 2 * u);
      c.mesh.setEnabled(true);
      c.mesh.position.set(a.x + (b.x - a.x) * e, a.y + 0.6 + (b.y - a.y) * e + Math.sin(u * Math.PI) * 2.2, a.z + (b.z - a.z) * e);
      c.mesh.rotation.set(Math.PI / 2, c.spin * c.t, 0);
      if (u >= 1) { c.active = false; c.mesh.setEnabled(false); c.onArrive?.(); }
    }
    for (const v of this.traps.values()) {
      const p = Math.max(0.01, v.pop.update(dt));
      v.snap = Math.max(0, v.snap - dt * 2.5);
      v.node.scaling.set(p, p * (1 + v.snap * 0.8), p);
    }
    if (this.ringTile >= 0) {
      const n = this.board.nodes[this.ringTile];
      this.ring.position.set(n.x, n.y + 0.12 + Math.sin(this.t * 6) * 0.05, n.z);
      this.ring.rotation.y = Math.PI / 6;
    }
  }
}
