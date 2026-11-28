import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, type Scene } from '@babylonjs/core';
import { TILE_RADIUS, type BoardDef } from '@party/shared/board.ts';
import { throwArc, type Vec3 } from '@party/shared/items.ts';
import type { Effects } from './effects.ts';

/*
 * Visuals for the newer items (grenade, meteor, boomerang, swap, warp, tornado,
 * item theft, shield bubbles, aim previews). These are rare one-shot events, so
 * meshes are created per effect and disposed when it ends; particles come from
 * the shared pool in Effects.
 */

/** A running effect: return false when finished (then `end` runs). */
interface Anim { step(dt: number): boolean; end?(): void }

const rnd = (a: number) => (Math.random() - 0.5) * a;

export class ItemFx {
  private scene: Scene;
  private fx: Effects;
  private board: () => BoardDef;
  private anims: Anim[] = [];
  private t = 0;
  private mats: Record<'fire' | 'shock' | 'rock' | 'pillarV' | 'pillarC' | 'wind' | 'boom' | 'grenade' | 'dot' | 'ringR' | 'orbV' | 'scorch', StandardMaterial>;
  private dots: Mesh[] = [];
  private rings: Mesh[] = [];
  private areaRing: Mesh;
  private shields = new Map<number, { mesh: Mesh; mat: StandardMaterial; flash: number; pop: number }>();

  constructor(scene: Scene, fx: Effects, board: () => BoardDef) {
    this.scene = scene;
    this.fx = fx;
    this.board = board;
    const m = (name: string, c: string, alpha = 1, unlit = true) => {
      const mat = new StandardMaterial(name, scene);
      mat.diffuseColor = Color3.FromHexString(c);
      mat.emissiveColor = unlit ? Color3.FromHexString(c) : Color3.FromHexString(c).scale(0.25);
      mat.specularColor = Color3.Black();
      mat.disableLighting = unlit;
      mat.alpha = alpha;
      return mat;
    };
    this.mats = {
      fire: m('fxFire', '#ffb13b', 0.9), shock: m('fxShock', '#fff1c4', 0.8), rock: m('fxRock', '#5a3b2a', 1, false),
      pillarV: m('fxPillarV', '#c47dff', 0.55), pillarC: m('fxPillarC', '#7fe9ff', 0.55), wind: m('fxWind', '#d9e2ea', 0.45, false),
      boom: m('fxBoom', '#ffb21f', 1, true), grenade: m('fxGrenade', '#3d6b35', 1, false), dot: m('fxDot', '#ffe08a', 0.85),
      ringR: m('fxRingR', '#ff5b3b', 0.9), orbV: m('fxOrbV', '#d6a2ff', 1), scorch: m('fxScorch', '#1a1410', 0.55),
    };
    this.mats.scorch.zOffset = -2;
    this.mats.rock.emissiveColor = Color3.FromHexString('#ff5a1a').scale(0.35);
    for (const k of ['fire', 'shock', 'pillarV', 'pillarC', 'wind'] as const) this.mats[k].backFaceCulling = false;
    for (let i = 0; i < 30; i++) {
      const d = MeshBuilder.CreateSphere('arcDot', { diameter: 0.1, segments: 4 }, scene);
      d.material = this.mats.dot;
      d.isPickable = false;
      d.setEnabled(false);
      this.dots.push(d);
    }
    for (let i = 0; i < 8; i++) {
      const r = MeshBuilder.CreateTorus('fxRing', { diameter: TILE_RADIUS * 2.1, thickness: 0.1, tessellation: 6 }, scene);
      r.material = this.mats.ringR;
      r.isPickable = false;
      r.rotation.y = Math.PI / 6;
      r.setEnabled(false);
      this.rings.push(r);
    }
    this.areaRing = MeshBuilder.CreateTorus('fxArea', { diameter: 2, thickness: 0.05, tessellation: 32 }, scene);
    this.areaRing.material = this.mats.ringR;
    this.areaRing.isPickable = false;
    this.areaRing.setEnabled(false);
  }

  private add(a: Anim) { this.anims.push(a); }

  // ---------------- aim previews ----------------

  /** Dotted predicted throw arc (grenade). null hides it. */
  arcPreview(from: Vec3 | null, to: Vec3 | null) {
    if (!from || !to) { for (const d of this.dots) d.setEnabled(false); return; }
    const arc = throwArc(from, to);
    const n = this.dots.length;
    const scroll = (this.t * 1.5) % 1; // dots crawl along the arc
    for (let i = 0; i < n; i++) {
      const u = Math.min(1, (i + scroll) / n);
      const p = arc.at(u);
      const d = this.dots[i];
      d.position.set(p.x, p.y, p.z);
      const near = Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z) < 1.6; // not right in front of the eyes
      d.scaling.setAll(near ? 0.01 : 1);
      d.setEnabled(true);
    }
  }

  /** Danger area while aiming: red rings on tiles (meteor) and/or a radius circle (grenade). */
  dangerPreview(tiles: number[], area: { at: Vec3; radius: number } | null) {
    const nodes = this.board().nodes;
    this.rings.forEach((r, i) => {
      const n = nodes[tiles[i]];
      r.setEnabled(!!n);
      if (n) r.position.set(n.x, n.y + 0.1 + Math.sin(this.t * 7 + i) * 0.04, n.z);
    });
    this.areaRing.setEnabled(!!area);
    if (area) {
      this.areaRing.position.set(area.at.x, area.at.y + 0.12, area.at.z);
      this.areaRing.scaling.set(area.radius, 1, area.radius);
    }
  }

  // ---------------- grenade / meteor ----------------

  /** Grenade flying along the shared throw arc; lands after `dur` (the blast event follows from the server). */
  throwGrenade(o: Vec3, to: Vec3, dur: number) {
    const g = MeshBuilder.CreateSphere('grenade', { diameter: 0.22, segments: 6 }, this.scene);
    g.material = this.mats.grenade;
    g.isPickable = false;
    const arc = throwArc(o, to);
    let t = 0;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / dur);
        const p = arc.at(u);
        g.position.set(p.x, p.y, p.z);
        g.rotation.x += dt * 9; g.rotation.z += dt * 5;
        if (Math.random() < 0.5) this.fx.spawn('smoke', p, { x: rnd(0.4), y: 0.3, z: rnd(0.4) }, 0.06, 0.5, -0.5, 1);
        return u < 1;
      },
      end: () => g.dispose(),
    });
  }

  /** Fireball + shock ring + embers + scorch mark. */
  explosion(at: Vec3, radius: number, big = false) {
    const ball = MeshBuilder.CreateSphere('blastBall', { diameter: 2, segments: 8 }, this.scene);
    ball.material = this.mats.fire.clone('blastFire');
    ball.isPickable = false;
    const ring = MeshBuilder.CreateTorus('blastRing', { diameter: 2, thickness: 0.12, tessellation: 28 }, this.scene);
    ring.material = this.mats.shock.clone('blastShock');
    ring.isPickable = false;
    ball.position.set(at.x, at.y + 0.4, at.z);
    ring.position.set(at.x, at.y + 0.15, at.z);
    const n = big ? 30 : 40;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 8;
      this.fx.spawn('fire', { x: at.x, y: at.y + 0.3, z: at.z }, { x: Math.cos(a) * s, y: 2 + Math.random() * 8, z: Math.sin(a) * s },
        0.14 + Math.random() * 0.16, 0.6 + Math.random() * 0.5, 12, 1.4);
    }
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 2;
      this.fx.spawn('smoke', { x: at.x + Math.cos(a) * 0.6, y: at.y + 0.4, z: at.z + Math.sin(a) * 0.6 }, { x: Math.cos(a) * s, y: 2 + Math.random() * 2.5, z: Math.sin(a) * s },
        0.14 + Math.random() * 0.16, 1.0 + Math.random() * 0.6, -0.6, 1.2);
    }
    // scorch mark: translucent, fades out after a while
    const scorch = MeshBuilder.CreateDisc('scorch', { radius: Math.min(1.4, radius * 0.3), tessellation: 9 }, this.scene);
    const sm = this.mats.scorch.clone('scorchMat');
    scorch.material = sm;
    scorch.isPickable = false;
    scorch.rotation.set(Math.PI / 2, Math.random() * 6, 0);
    scorch.position.set(at.x, at.y + 0.05, at.z);
    let st = 0;
    this.add({ step: (dt) => { st += dt; sm.alpha = 0.55 * Math.min(1, Math.max(0, (8 - st) / 2)); return st < 8; }, end: () => { sm.dispose(); scorch.dispose(); } });
    let t = 0;
    const dur = 0.7;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / dur);
        const e = 1 - (1 - u) * (1 - u);
        ball.scaling.setAll(0.3 + e * radius * 0.75);
        (ball.material as StandardMaterial).alpha = 0.95 * (1 - u);
        ring.scaling.set(0.2 + e * radius, 1, 0.2 + e * radius);
        (ring.material as StandardMaterial).alpha = 0.9 * (1 - u);
        return u < 1;
      },
      end: () => { ball.material?.dispose(); ring.material?.dispose(); ball.dispose(); ring.dispose(); },
    });
  }

  /** Meteors falling from the sky onto points, all landing after `dur`. */
  meteors(points: Vec3[], dur: number) {
    for (const p of points) {
      const rock = MeshBuilder.CreateIcoSphere('meteor', { radius: 0.55 + Math.random() * 0.2, subdivisions: 1, flat: true }, this.scene);
      rock.material = this.mats.rock;
      rock.isPickable = false;
      const a = Math.random() * Math.PI * 2;
      const start = { x: p.x + Math.cos(a) * 14, y: p.y + 45 + Math.random() * 6, z: p.z + Math.sin(a) * 14 };
      const delay = Math.random() * 0.15;
      let t = -delay;
      rock.setEnabled(false);
      this.add({
        step: (dt) => {
          t += dt;
          if (t < 0) return true;
          rock.setEnabled(true);
          const u = Math.min(1, t / (dur - delay));
          const e = u * u; // accelerating
          const x = start.x + (p.x - start.x) * e, y = start.y + (p.y - start.y) * e, z = start.z + (p.z - start.z) * e;
          rock.position.set(x, y + 0.3, z);
          rock.rotation.x += dt * 4; rock.rotation.y += dt * 3;
          for (let i = 0; i < 2; i++) this.fx.spawn(i ? 'smoke' : 'fire', { x: x + rnd(0.5), y: y + 0.3 + rnd(0.5), z: z + rnd(0.5) }, { x: rnd(1), y: 1, z: rnd(1) }, i ? 0.3 : 0.2, i ? 1.2 : 0.4, -0.5, 1.5);
          return u < 1;
        },
        end: () => rock.dispose(),
      });
    }
  }

  // ---------------- boomerang ----------------

  /** Out along d (curving a little) and back to the (moving) owner in ~1 s. */
  boomerang(o: Vec3, d: Vec3, len: number, owner: () => Vec3 | undefined) {
    const parts = [
      MeshBuilder.CreateBox('boomA', { width: 0.5, height: 0.04, depth: 0.1 }, this.scene),
      MeshBuilder.CreateBox('boomB', { width: 0.5, height: 0.04, depth: 0.1 }, this.scene),
    ];
    parts[0].position.x = 0.2; parts[0].rotation.y = 0.5;
    parts[1].position.x = -0.2; parts[1].rotation.y = -0.5;
    const node = new TransformNode('boomerang', this.scene);
    for (const p of parts) { p.material = this.mats.boom; p.parent = node; p.isPickable = false; }
    node.scaling.setAll(2.4);
    // sideways vector for the curve
    let sx = -d.z, sz = d.x;
    const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
    const T = 1.0;
    let t = 0;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / T);
        const out = Math.sin(u * Math.PI) * len;
        const side = Math.sin(u * Math.PI * 2) * Math.min(3, len * 0.12);
        const back = owner() ?? o;
        const w = u > 0.5 ? (u - 0.5) * 2 : 0; // pull the return leg towards the owner
        const bx = o.x + (back.x - o.x) * w, by = o.y + (back.y + 0.6 - o.y) * w, bz = o.z + (back.z - o.z) * w;
        node.position.set(bx + d.x * out + sx * side, by + d.y * out, bz + d.z * out + sz * side);
        node.rotation.y += dt * 26;
        if (Math.random() < 0.6) this.fx.spawn('gold', { x: node.position.x, y: node.position.y, z: node.position.z }, { x: 0, y: 0.2, z: 0 }, 0.04, 0.3, 0, 2);
        return u < 1;
      },
      end: () => { for (const p of parts) p.dispose(); node.dispose(); },
    });
  }

  // ---------------- swap / warp / theft ----------------

  /** Column of light at a spot (teleports). */
  pillar(at: Vec3, color: 'violet' | 'cyan' = 'violet') {
    const c = MeshBuilder.CreateCylinder('pillar', { height: 9, diameter: 1.6, tessellation: 16, cap: Mesh.NO_CAP }, this.scene);
    c.material = (color === 'violet' ? this.mats.pillarV : this.mats.pillarC).clone('pillarMat');
    c.isPickable = false;
    c.position.set(at.x, at.y + 4, at.z);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2;
      this.fx.spawn(color === 'violet' ? 'spark' : 'ice', { x: at.x + Math.cos(a) * 0.7, y: at.y - 0.6 + Math.random(), z: at.z + Math.sin(a) * 0.7 },
        { x: Math.cos(a) * 0.6, y: 3 + Math.random() * 4, z: Math.sin(a) * 0.6 }, 0.07 + Math.random() * 0.05, 0.9 + Math.random() * 0.5, -1, 0.8);
    }
    let t = 0;
    const dur = 0.9;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / dur);
        const w = Math.sin(u * Math.PI);
        c.scaling.set(w, 1, w);
        c.rotation.y += dt * 3;
        (c.material as StandardMaterial).alpha = 0.6 * w;
        return u < 1;
      },
      end: () => { c.material?.dispose(); c.dispose(); },
    });
  }

  /** Glowing orb flying in an arc from one (moving) point to another, with a sparkle trail. */
  orbFlight(from: () => Vec3 | undefined, to: () => Vec3 | undefined, dur = 0.9, onArrive?: () => void, kind: 'spark' | 'ice' = 'spark') {
    const orb = MeshBuilder.CreateSphere('orb', { diameter: 0.55, segments: 6 }, this.scene);
    orb.material = this.mats.orbV;
    orb.isPickable = false;
    let t = 0;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / dur);
        const a = from(), b = to();
        if (!a || !b) return false;
        const e = u * u * (3 - 2 * u);
        const p = { x: a.x + (b.x - a.x) * e, y: a.y + 0.5 + (b.y - a.y) * e + Math.sin(u * Math.PI) * 3, z: a.z + (b.z - a.z) * e };
        orb.position.set(p.x, p.y, p.z);
        orb.scaling.setAll(0.8 + Math.sin(this.t * 20) * 0.2);
        this.fx.spawn(kind, p, { x: rnd(1), y: rnd(1), z: rnd(1) }, 0.06, 0.4, 0, 2);
        if (u >= 1) onArrive?.();
        return u < 1;
      },
      end: () => orb.dispose(),
    });
  }

  /** Both players flash, two orbs cross over. */
  swap(a: () => Vec3 | undefined, b: () => Vec3 | undefined) {
    const pa = a(), pb = b();
    if (pa) this.pillar(pa, 'violet');
    if (pb) this.pillar(pb, 'cyan');
    this.orbFlight(a, b, 0.5, undefined, 'spark');
    this.orbFlight(b, a, 0.5, undefined, 'ice');
    // arrival flashes after the server's teleport (0.5 s)
    let t = 0, fired = false;
    this.add({
      step: (dt) => {
        t += dt;
        if (t > 0.55 && !fired) { fired = true; const x = a(), y = b(); if (x) this.pillar(x, 'cyan'); if (y) this.pillar(y, 'violet'); }
        return !fired;
      },
    });
  }

  // ---------------- tornado ----------------

  /** A whirling funnel that carries the trophy from one tile to another. */
  tornado(from: Vec3, to: Vec3, dur = 1.7) {
    const node = new TransformNode('tornado', this.scene);
    const rings: Mesh[] = [];
    for (let i = 0; i < 9; i++) {
      const r = MeshBuilder.CreateTorus('twister', { diameter: 0.5 + i * 0.42, thickness: 0.12 + i * 0.03, tessellation: 14 }, this.scene);
      r.material = this.mats.wind;
      r.isPickable = false;
      r.parent = node;
      r.position.y = i * 0.55;
      rings.push(r);
    }
    let t = 0;
    this.add({
      step: (dt) => {
        t += dt;
        const u = Math.min(1, t / dur);
        const e = u * u * (3 - 2 * u);
        const grow = Math.min(1, t / 0.3, (dur - t) / 0.3 + 0.05);
        node.position.set(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e + Math.sin(u * Math.PI) * 2.5, from.z + (to.z - from.z) * e);
        node.scaling.setAll(Math.max(0.05, grow));
        rings.forEach((r, i) => {
          r.rotation.y += dt * (8 + i);
          r.position.x = Math.sin(this.t * 5 + i * 0.7) * 0.15 * i;
          r.position.z = Math.cos(this.t * 4 + i * 0.6) * 0.15 * i;
        });
        if (Math.random() < 0.8) {
          const a = Math.random() * Math.PI * 2;
          this.fx.spawn('dust', { x: node.position.x + Math.cos(a), y: node.position.y + 0.1, z: node.position.z + Math.sin(a) },
            { x: -Math.sin(a) * 4, y: 2 + Math.random() * 3, z: Math.cos(a) * 4 }, 0.08 + Math.random() * 0.08, 0.8, 1, 1);
        }
        return u < 1;
      },
      end: () => { for (const r of rings) r.dispose(); node.dispose(); },
    });
  }

  // ---------------- shield bubbles ----------------

  /** Bubbles around shielded players (call every frame). Our own is fainter (we're inside it). */
  setShields(list: { id: number; pos: Vec3 | undefined; own: boolean }[]) {
    const want = new Set(list.filter((s) => s.pos).map((s) => s.id));
    for (const [id, s] of this.shields) if (!want.has(id)) { s.mat.dispose(); s.mesh.dispose(); this.shields.delete(id); }
    for (const s of list) {
      if (!s.pos) continue;
      let b = this.shields.get(s.id);
      if (!b) {
        const mesh = MeshBuilder.CreateIcoSphere('shield', { radius: 1.15, subdivisions: 2, flat: true }, this.scene);
        const mat = new StandardMaterial('shieldMat', this.scene);
        mat.diffuseColor = Color3.FromHexString('#7fe9ff');
        mat.emissiveColor = Color3.FromHexString('#3fc8ff');
        mat.specularColor = Color3.White();
        mat.backFaceCulling = false;
        mat.alpha = 0.2;
        mesh.material = mat;
        mesh.isPickable = false;
        b = { mesh, mat, flash: 0, pop: 0 };
        this.shields.set(s.id, b);
      }
      b.mesh.position.set(s.pos.x, s.pos.y + 0.05, s.pos.z);
      b.mesh.rotation.y = this.t * 0.6;
      b.mesh.scaling.setAll(Math.max(0.05, b.pop) * (1 + Math.sin(this.t * 3) * 0.02 + b.flash * 0.12));
      b.mat.alpha = (s.own ? 0.06 : 0.2) + b.flash * 0.55;
    }
  }

  /** The shield absorbed a hit. */
  shieldFlash(id: number, at: Vec3 | undefined) {
    const b = this.shields.get(id);
    if (b) b.flash = 1;
    if (at) for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2, e = rnd(2);
      this.fx.spawn('ice', { x: at.x + Math.cos(a) * 1.1, y: at.y + e * 0.5, z: at.z + Math.sin(a) * 1.1 }, { x: Math.cos(a) * 3, y: 1 + Math.random() * 2, z: Math.sin(a) * 3 }, 0.06, 0.5, 4, 2);
    }
  }

  update(dt: number) {
    this.t += dt;
    for (let i = this.anims.length - 1; i >= 0; i--) {
      const a = this.anims[i];
      if (!a.step(dt)) { a.end?.(); this.anims.splice(i, 1); }
    }
    for (const b of this.shields.values()) {
      b.flash = Math.max(0, b.flash - dt * 2.5);
      b.pop = Math.min(1, b.pop + dt * 4);
    }
  }
}
