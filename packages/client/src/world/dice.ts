import RAPIER from '@dimforge/rapier3d-compat';
import { Color3, Matrix, Mesh, MeshBuilder, Quaternion, StandardMaterial, Vector3, VertexBuffer, type Scene, type ShadowGenerator } from '@babylonjs/core';
import type { DiceThrow } from '@party/shared/game.ts';
import { addLevelColliders, type Level, type LevelColliders } from '@party/shared/level.ts';
import { Spring } from '@party/shared/spring.ts';

/*
 * Physical dice, server-authoritative result:
 *  1. The throw (origin, velocity, spin) is simulated to completion in one go in a
 *     private Rapier world (~150 steps, well under a millisecond).
 *  2. We check which local face ends up on top and rotate the *pip labels* (a cube
 *     symmetry, invisible) so that the server's value is the one on top.
 *  3. The recorded frames are played back in real time. Impacts become sound events.
 */

export const DIE_HALF = 0.22;
const SIM_DT = 1 / 60;
const MAX_FRAMES = 150; // 2.5 s of simulation
const TIP_FRAMES = 14; // reserve for the tip-over fix-up
const GRAVITY = -22; // a bit stronger than real: snappier, less floaty tumble

/** Local face normal for each value (opposite faces sum to 7). */
const FACE: Record<number, Vector3> = {
  1: new Vector3(0, 0, 1), 6: new Vector3(0, 0, -1),
  2: new Vector3(1, 0, 0), 5: new Vector3(-1, 0, 0),
  3: new Vector3(0, 1, 0), 4: new Vector3(0, -1, 0),
};
const PIPS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  5: [[-1, -1], [-1, 1], [0, 0], [1, -1], [1, 1]],
  6: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]],
};

function colorize(m: Mesh, c: Color3) {
  m.convertToFlatShadedMesh();
  const n = m.getTotalVertices();
  const col = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b, 1], i * 4);
  m.setVerticesData(VertexBuffer.ColorKind, col);
}

let dieMat: StandardMaterial | null = null;

/** White die with sunken dark pips, merged into one vertex-colored mesh. */
export function createDieMesh(scene: Scene, name = 'die'): Mesh {
  const parts: Mesh[] = [];
  const body = MeshBuilder.CreateBox('dieBody', { size: DIE_HALF * 2 }, scene);
  colorize(body, new Color3(0.97, 0.96, 0.93));
  parts.push(body);
  const g = DIE_HALF * 0.5;
  for (let v = 1; v <= 6; v++) {
    const n = FACE[v];
    // tangent basis on the face
    const u = Math.abs(n.y) > 0.5 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const w = Vector3.Cross(n, u);
    for (const [a, b] of PIPS[v]) {
      const pip = MeshBuilder.CreateCylinder('pip', { height: 0.02, diameter: DIE_HALF * 0.36, tessellation: 8 }, scene);
      // cylinder axis is +Y: rotate it onto the face normal
      const q = new Quaternion();
      Quaternion.FromUnitVectorsToRef(Vector3.Up(), n, q);
      pip.rotationQuaternion = q;
      pip.position = n.scale(DIE_HALF - 0.004).add(u.scale(a * g)).add(w.scale(b * g));
      pip.bakeCurrentTransformIntoVertices();
      colorize(pip, v === 1 ? new Color3(0.85, 0.15, 0.2) : new Color3(0.12, 0.14, 0.2));
      parts.push(pip);
    }
  }
  const die = Mesh.MergeMeshes(parts, true, true)!;
  die.name = name;
  if (!dieMat) {
    dieMat = new StandardMaterial('dieMat', scene);
    dieMat.diffuseColor = Color3.White();
    dieMat.specularColor = new Color3(0.35, 0.35, 0.35);
    dieMat.specularPower = 48;
  }
  die.material = dieMat;
  die.isPickable = false;
  die.rotationQuaternion = Quaternion.Identity();
  return die;
}

export interface DiceCallbacks {
  onImpact(strength: number, pos: Vector3): void;
  /** all dice of the throw came to rest; values in throw order */
  onSettle(values: number[]): void;
}

const MAX_DICE = 3;

interface Die {
  mesh: Mesh;
  frames: Float32Array;
  frameCount: number;
  impacts: { frame: number; strength: number }[];
  nextImpact: number;
  remap: Quaternion;
  remapFirst: boolean;
  value: number;
  settled: boolean;
  pop: Spring;
}

/**
 * Throws 1-3 dice. All dice of a throw are simulated together in one world, so they
 * bump into each other, then played back.
 */
export class DiceRoller {
  private world: RAPIER.World;
  readonly dice: Die[] = [];
  private count = 0;
  private t = 0;
  private playing = false;
  private settledFired = false;
  private hideAt = Infinity;
  private cb: DiceCallbacks;
  private tmpQ = new Quaternion();
  private tmpQ2 = new Quaternion();

  private statics: LevelColliders;

  constructor(scene: Scene, level: Level, shadow: ShadowGenerator, cb: DiceCallbacks) {
    this.world = new RAPIER.World({ x: 0, y: GRAVITY, z: 0 });
    this.statics = addLevelColliders(this.world, level);
    this.world.timestep = SIM_DT;
    for (let i = 0; i < MAX_DICE; i++) {
      const mesh = createDieMesh(scene, 'thrownDie');
      mesh.setEnabled(false);
      shadow.addShadowCaster(mesh, false);
      this.dice.push({
        mesh, frames: new Float32Array((MAX_FRAMES + TIP_FRAMES) * 7), frameCount: 1, impacts: [], nextImpact: 0,
        remap: Quaternion.Identity(), remapFirst: true, value: 0, settled: false, pop: new Spring(5, 0.5, 1),
      });
    }
    this.cb = cb;
  }

  /** new map: swap the static colliders the dice bounce on */
  setLevel(level: Level) {
    this.statics.dispose();
    this.statics = addLevelColliders(this.world, level);
  }
  setGates(blocked: readonly string[]) { this.statics.setGates(blocked); }

  get active() { return this.playing; }
  /** first die mesh (tests / debugging) */
  get mesh() { return this.dice[0].mesh; }

  /** Start a throw. `values` may be null if the server's result is not known yet (local throw). */
  throw(thrs: DiceThrow[], values: number[] | null) {
    this.count = Math.min(MAX_DICE, thrs.length);
    this.simulate(thrs.slice(0, this.count));
    this.t = 0;
    this.playing = true;
    this.settledFired = false;
    this.hideAt = Infinity;
    this.dice.forEach((d, i) => {
      const on = i < this.count;
      d.mesh.setEnabled(on);
      d.value = 0; d.settled = false; d.nextImpact = 0;
      d.remap.copyFrom(Quaternion.Identity());
      d.pop.snap(1);
      d.mesh.scaling.setAll(1);
      if (on) this.applyFrame(d, 0, 0, 0);
    });
    if (values) this.setValues(values);
  }

  setValues(values: number[]) {
    for (let i = 0; i < this.count; i++) if (values[i]) this.setValue(this.dice[i], values[i]);
  }

  /** Relabel the die so `value` ends on top of the simulated rest pose. */
  private setValue(d: Die, value: number) {
    d.value = value;
    const last = (d.frameCount - 1) * 7;
    const q = new Quaternion(d.frames[last + 3], d.frames[last + 4], d.frames[last + 5], d.frames[last + 6]);
    const upOf = (rot: Quaternion, n: Vector3) => {
      const m = Matrix.Identity();
      rot.toRotationMatrix(m); // same convention Babylon uses to render rotationQuaternion
      return Vector3.TransformNormal(n, m).y;
    };
    let top = FACE[3], best = -Infinity;
    for (const v of [1, 2, 3, 4, 5, 6]) {
      const y = upOf(q, FACE[v]);
      if (y > best) { best = y; top = FACE[v]; }
    }
    // cube-symmetry rotation (in die-local space) taking the wanted face onto that face
    const from = FACE[value];
    const r = new Quaternion();
    if (Vector3.Dot(from, top) < -0.5) {
      Quaternion.RotationAxisToRef(Math.abs(from.y) > 0.5 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0), Math.PI, r);
    } else {
      Quaternion.FromUnitVectorsToRef(from, top, r);
    }
    d.remap.copyFrom(r);
    // Which multiplication order means "local first"? Check against the render convention.
    d.remapFirst = upOf(q.multiply(r), from) > 0.9;
  }

  private simulate(thrs: DiceThrow[]) {
    const bodies = thrs.map((thr) => {
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(thr.ox, thr.oy, thr.oz)
          .setLinvel(thr.vx, thr.vy, thr.vz)
          .setAngvel({ x: thr.wx, y: thr.wy, z: thr.wz })
          .setLinearDamping(0.15)
          .setAngularDamping(0.6)
          .setCcdEnabled(true),
      );
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(DIE_HALF, DIE_HALF, DIE_HALF).setRestitution(0.32).setFriction(0.75).setDensity(2), body);
      return body;
    });
    const st = thrs.map((thr, i) => {
      const d = this.dice[i];
      d.impacts = [];
      return { still: 0, prevV: { x: thr.vx, y: thr.vy, z: thr.vz }, lastImpact: -10, done: false };
    });
    let n = 0;
    for (; n < MAX_FRAMES; n++) {
      this.world.step();
      let allDone = true;
      bodies.forEach((body, i) => {
        const d = this.dice[i], s = st[i];
        const p = body.translation(), r = body.rotation(), v = body.linvel(), w = body.angvel();
        d.frames.set([p.x, p.y, p.z, r.x, r.y, r.z, r.w], n * 7);
        const dv = Math.hypot(v.x - s.prevV.x, v.y - s.prevV.y + -GRAVITY * SIM_DT, v.z - s.prevV.z);
        if (dv > 1.2 && n - s.lastImpact > 3) { d.impacts.push({ frame: n, strength: Math.min(1, dv / 8) }); s.lastImpact = n; }
        s.prevV = v;
        const lin = Math.hypot(v.x, v.y, v.z), ang = Math.hypot(w.x, w.y, w.z);
        s.still = lin < 0.06 && ang < 0.15 ? s.still + 1 : 0;
        if (s.still > 10 || p.y < -2) s.done = true;
        if (!s.done) allDone = false;
      });
      if (allDone) { n++; break; }
    }
    for (const b of bodies) this.world.removeRigidBody(b);
    for (let i = 0; i < thrs.length; i++) {
      this.dice[i].frameCount = Math.max(1, Math.min(n, MAX_FRAMES));
      this.tipOverIfCocked(this.dice[i]);
    }
  }

  /**
   * A die can come to rest leaning on an edge (tile rim, slope, tree). Then no face is
   * clearly up. Like a real die it should fall flat: append a short tip-over to the
   * nearest flat orientation.
   */
  private tipOverIfCocked(d: Die) {
    const last = (d.frameCount - 1) * 7, fr = d.frames;
    const q = new Quaternion(fr[last + 3], fr[last + 4], fr[last + 5], fr[last + 6]);
    const m = Matrix.Identity();
    q.toRotationMatrix(m);
    let topWorld = Vector3.Up(), best = -Infinity;
    for (const v of [1, 2, 3, 4, 5, 6]) {
      const w = Vector3.TransformNormal(FACE[v], m);
      if (w.y > best) { best = w.y; topWorld = w; }
    }
    if (best > 0.985) return;
    const corr = new Quaternion();
    Quaternion.FromUnitVectorsToRef(topWorld.normalize(), Vector3.Up(), corr);
    let target = corr.multiply(q);
    target.toRotationMatrix(m);
    if (Math.max(...[1, 2, 3, 4, 5, 6].map((v) => Vector3.TransformNormal(FACE[v], m).y)) < 0.985) target = q.multiply(corr);
    const tmp = new Quaternion();
    for (let i = 1; i <= TIP_FRAMES; i++) {
      const u = i / TIP_FRAMES, e = u * u * (3 - 2 * u);
      Quaternion.SlerpToRef(q, target, e, tmp);
      const o = (d.frameCount - 1 + i) * 7;
      fr[o] = fr[last]; fr[o + 2] = fr[last + 2];
      fr[o + 1] = fr[last + 1] + Math.sin(u * Math.PI) * DIE_HALF * 0.35 + (DIE_HALF * (1 - best)) * e * 0.5;
      fr[o + 3] = tmp.x; fr[o + 4] = tmp.y; fr[o + 5] = tmp.z; fr[o + 6] = tmp.w;
    }
    d.frameCount += TIP_FRAMES;
  }

  private applyFrame(d: Die, f: number, next: number, alpha: number) {
    const a = f * 7, b = next * 7, fr = d.frames;
    d.mesh.position.set(
      fr[a] + (fr[b] - fr[a]) * alpha,
      fr[a + 1] + (fr[b + 1] - fr[a + 1]) * alpha,
      fr[a + 2] + (fr[b + 2] - fr[a + 2]) * alpha,
    );
    this.tmpQ.set(fr[a + 3], fr[a + 4], fr[a + 5], fr[a + 6]);
    this.tmpQ2.set(fr[b + 3], fr[b + 4], fr[b + 5], fr[b + 6]);
    Quaternion.SlerpToRef(this.tmpQ, this.tmpQ2, alpha, this.tmpQ);
    if (d.remapFirst) this.tmpQ.multiplyToRef(d.remap, d.mesh.rotationQuaternion!);
    else d.remap.multiplyToRef(this.tmpQ, d.mesh.rotationQuaternion!);
  }

  /** Fade the dice out (e.g. once the player starts hopping). */
  dismiss(delay = 0) { if (this.playing) this.hideAt = Math.min(this.hideAt, this.t + delay); }

  update(dt: number) {
    if (!this.playing) return;
    this.t += dt;
    const ft = this.t / SIM_DT;
    let allSettled = true, anyVisible = false;
    for (let i = 0; i < this.count; i++) {
      const d = this.dice[i];
      const f = Math.min(d.frameCount - 1, Math.floor(ft));
      this.applyFrame(d, f, Math.min(d.frameCount - 1, f + 1), Math.min(1, ft - f));
      while (d.nextImpact < d.impacts.length && d.impacts[d.nextImpact].frame <= f) {
        this.cb.onImpact(d.impacts[d.nextImpact++].strength, d.mesh.position);
      }
      if (!d.settled && f >= d.frameCount - 1 && d.value) {
        d.settled = true;
        d.pop.x = 1; d.pop.v = 7; // little "ta-da" bounce
      }
      if (!d.settled) allSettled = false;
      if (d.settled) d.mesh.scaling.setAll(Math.max(0.05, d.pop.update(dt)));
      if (this.t >= this.hideAt) {
        d.pop.target = 0;
        if (d.pop.x < 0.08) d.mesh.setEnabled(false);
      }
      if (d.mesh.isEnabled()) anyVisible = true;
    }
    if (allSettled && !this.settledFired) {
      this.settledFired = true;
      this.cb.onSettle(this.dice.slice(0, this.count).map((d) => d.value));
    }
    if (!anyVisible) this.playing = false;
  }
}
