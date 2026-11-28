import { Color3, Mesh, MeshBuilder, Quaternion, StandardMaterial, TransformNode, Vector3, type Scene, type ShadowGenerator } from '@babylonjs/core';
import { TILE_RADIUS, type BoardDef } from '@party/shared/board.ts';
import type { Vec3 } from '@party/shared/items.ts';
import { Spring } from '@party/shared/spring.ts';

/*
 * Short-lived item effects. Everything is pooled so firing never allocates meshes.
 */

interface Tracer { mesh: Mesh; mat: StandardMaterial; life: number; max: number }
interface Coin { mesh: Mesh; t: number; dur: number; from: () => Vec3; to: () => Vec3; spin: number; onArrive?: () => void; active: boolean }
interface TrapView { node: TransformNode; pop: Spring; snap: number }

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

  constructor(scene: Scene, board: BoardDef, shadow: ShadowGenerator) {
    this.scene = scene;
    this.board = board;
    this.shadow = shadow;
    for (let i = 0; i < 16; i++) {
      const mat = new StandardMaterial('tracerMat', scene);
      mat.disableLighting = true;
      mat.emissiveColor = Color3.White();
      mat.alpha = 0;
      const mesh = MeshBuilder.CreateCylinder('tracer', { height: 1, diameter: 0.05, tessellation: 5 }, scene);
      mesh.material = mat;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      mesh.rotationQuaternion = new Quaternion();
      this.tracers.push({ mesh, mat, life: 0, max: 1 });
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
  }

  /** A glowing line that fades out quickly. */
  tracer(o: Vec3, d: Vec3, len: number, color: Color3, life = 0.18) {
    const tr = this.tracers.find((x) => x.life <= 0) ?? this.tracers[0];
    const dir = new Vector3(d.x, d.y, d.z).normalize();
    tr.mesh.position.set(o.x + d.x * len / 2, o.y + d.y * len / 2, o.z + d.z * len / 2);
    Quaternion.FromUnitVectorsToRef(UP, dir, tr.mesh.rotationQuaternion!);
    tr.mesh.scaling.set(1, Math.max(0.01, len), 1);
    tr.mat.emissiveColor = color;
    tr.life = tr.max = life;
    tr.mat.alpha = 1;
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
    for (const tr of this.tracers) {
      if (tr.life <= 0) continue;
      tr.life -= dt;
      tr.mat.alpha = Math.max(0, tr.life / tr.max);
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
