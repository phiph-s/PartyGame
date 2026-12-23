import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, type Scene, type ShadowGenerator } from '@babylonjs/core';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, VEH_CYCLE, VEH_KART, VEH_TANK } from '@party/shared/movement.ts';
import { Spring } from '@party/shared/spring.ts';

/*
 * Low-poly vehicles a figure sits in (MODE_VEHICLE): kart, tank (turret follows yaw), light cycle.
 * Built from a handful of flat-shaded boxes/cylinders in the player's color, one material per
 * vehicle, so it costs a few draw calls. The root sits on the ground under the capsule.
 */

const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
let darkMat: StandardMaterial | null = null;
let glowMat: StandardMaterial | null = null;

export interface VehiclePose {
  x: number; y: number; z: number;
  /** hull heading */
  hd: number;
  /** turret / look yaw (tank) */
  yaw: number;
  /** forward speed (wheel spin, lean) */
  speed: number;
  /** sideways speed (drift lean) */
  side: number;
  boost: boolean;
  grounded: boolean;
}

export class VehicleModel {
  readonly kind: number;
  readonly root: TransformNode;
  /** where the driver's body goes (figure pivot is parented here) */
  readonly seat: TransformNode;
  private meshes: Mesh[] = [];
  private wheels: Mesh[] = [];
  private turret: TransformNode | null = null;
  private flames: Mesh[] = [];
  private lean = new Spring(4, 0.5);
  private pitchS = new Spring(4, 0.5);
  private spin = 0;

  constructor(scene: Scene, kind: number, color: string, shadow: ShadowGenerator) {
    this.kind = kind;
    if (!darkMat) {
      darkMat = new StandardMaterial('vehDark', scene);
      darkMat.diffuseColor = new Color3(0.12, 0.12, 0.14);
      darkMat.specularColor = new Color3(0.1, 0.1, 0.1);
      glowMat = new StandardMaterial('vehGlow', scene);
      glowMat.diffuseColor = new Color3(1, 0.6, 0.1);
      glowMat.emissiveColor = new Color3(1, 0.55, 0.1);
      glowMat.disableLighting = true;
    }
    const mat = new StandardMaterial('veh', scene);
    mat.diffuseColor = Color3.FromHexString(color);
    mat.specularColor = new Color3(0.25, 0.25, 0.25);
    const light = new StandardMaterial('vehLight', scene);
    light.emissiveColor = Color3.FromHexString(color);
    light.disableLighting = true;
    const headMat = new StandardMaterial('vehHead', scene);
    headMat.emissiveColor = Color3.White(); headMat.disableLighting = true;
    const rearMat = new StandardMaterial('vehRear', scene);
    rearMat.emissiveColor = Color3.FromHexString('#ff2f45'); rearMat.disableLighting = true;
    this.mats = [mat, light, headMat, rearMat];

    this.root = new TransformNode('vehicle', scene);
    const body = new TransformNode('vehBody', scene);
    body.parent = this.root;
    this.seat = new TransformNode('vehSeat', scene);
    this.seat.parent = body;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: StandardMaterial, parent: TransformNode = body) => {
      const b = MeshBuilder.CreateBox('vb', { width: w, height: h, depth: d }, scene);
      b.position.set(x, y, z); b.material = m; b.parent = parent; this.meshes.push(b); return b;
    };
    const wheel = (r: number, w: number, x: number, y: number, z: number) => {
      const c = MeshBuilder.CreateCylinder('vw', { diameter: r * 2, height: w, tessellation: 8 }, scene);
      c.rotation.z = Math.PI / 2;
      const hub = new TransformNode('vwHub', scene);
      hub.parent = body; hub.position.set(x, y, z);
      c.parent = hub; c.material = darkMat!;
      this.meshes.push(c); this.wheels.push(c);
      return hub;
    };

    if (kind === VEH_KART) {
      box(1.3, 0.28, 2.1, 0, 0.32, 0, mat);           // chassis
      box(1.1, 0.22, 0.5, 0, 0.42, 1.05, mat).rotation.x = -0.25; // nose
      box(1.5, 0.08, 0.35, 0, 0.62, -1.05, mat);       // spoiler
      box(0.08, 0.3, 0.08, 0.5, 0.48, -1.05, darkMat!); box(0.08, 0.3, 0.08, -0.5, 0.48, -1.05, darkMat!);
      box(0.6, 0.06, 0.06, 0, 0.75, 0.55, darkMat!);   // steering wheel
      for (const [x, z] of [[0.72, 0.72], [-0.72, 0.72], [0.75, -0.75], [-0.75, -0.75]]) wheel(0.26, 0.28, x, 0.26, z);
      for (const x of [0.28, -0.28]) {
        const f = MeshBuilder.CreateCylinder('vf', { diameterTop: 0, diameterBottom: 0.22, height: 0.6, tessellation: 5 }, scene);
        f.rotation.x = -Math.PI / 2; f.position.set(x, 0.35, -1.35); f.parent = body; f.material = glowMat!;
        f.isPickable = false; this.flames.push(f);
      }
      this.seat.position.set(0, 0.05, -0.15);
    } else if (kind === VEH_TANK) {
      // compact toy tank (~1.2 x 1.5 m): close to the 0.4 m capsule so it doesn't sink into walls
      box(0.95, 0.4, 1.3, 0, 0.42, 0, mat);
      box(0.8, 0.12, 0.34, 0, 0.6, 0.55, light); // glowing front plate: shows the hull direction from above
      box(0.2, 0.12, 0.08, 0.27, 0.47, 0.72, headMat); box(0.2, 0.12, 0.08, -0.27, 0.47, 0.72, headMat); // headlights
      box(0.18, 0.1, 0.06, 0.28, 0.46, -0.68, rearMat); box(0.18, 0.1, 0.06, -0.28, 0.46, -0.68, rearMat); // rear lamps
      box(0.26, 0.4, 1.5, 0.6, 0.26, 0, darkMat!); box(0.26, 0.4, 1.5, -0.6, 0.26, 0, darkMat!); // tracks
      const tur = new TransformNode('turret', scene);
      tur.parent = this.root; tur.position.y = 0.72;
      this.turret = tur;
      const dome = MeshBuilder.CreateCylinder('vtur', { diameter: 0.8, height: 0.3, tessellation: 8 }, scene);
      dome.position.y = 0.12; dome.parent = tur; dome.material = mat; this.meshes.push(dome);
      const barrel = MeshBuilder.CreateCylinder('vbar', { diameter: 0.17, height: 1.05, tessellation: 6 }, scene);
      barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.14, 0.72); barrel.parent = tur; barrel.material = darkMat!;
      this.meshes.push(barrel);
      box(0.24, 0.1, 0.1, 0, 0.14, 1.22, light, tur); // muzzle light
      box(0.09, 0.03, 0.5, -0.15, 0.31, 0.18, headMat, tur).rotation.y = -0.55;
      box(0.09, 0.03, 0.5, 0.15, 0.31, 0.18, headMat, tur).rotation.y = 0.55; // bright chevron points forward
      this.seat.position.set(0, 0.42, -0.42);
    } else if (kind === VEH_CYCLE) {
      box(0.5, 0.5, 2.3, 0, 0.55, 0, mat);
      box(0.56, 0.08, 2.0, 0, 0.82, -0.05, light);    // glowing spine
      box(0.4, 0.3, 0.6, 0, 0.75, 0.75, darkMat!);
      wheel(0.45, 0.32, 0, 0.45, 0.95); wheel(0.45, 0.32, 0, 0.45, -0.95);
      this.seat.position.set(0, 0.25, -0.35);
    }
    for (const m of this.meshes) { m.isPickable = false; shadow.addShadowCaster(m, false); }
    this.body = body;
  }

  private body: TransformNode;
  private mats: StandardMaterial[];

  update(p: VehiclePose, dt: number) {
    this.root.position.set(p.x, p.y - FOOT, p.z);
    this.root.rotation.y = p.hd;
    this.spin += p.speed * dt / 0.3;
    for (const w of this.wheels) w.rotation.x = this.spin;
    // lean out of corners / when drifting, pitch with acceleration
    this.lean.target = Math.max(-0.22, Math.min(0.22, p.side * 0.03)) * (this.kind === VEH_CYCLE ? -2 : 1);
    this.body.rotation.z = this.lean.update(dt);
    this.pitchS.target = p.grounded ? 0 : -0.08;
    this.body.rotation.x = this.pitchS.update(dt);
    if (this.turret) this.turret.rotation.y = p.yaw - p.hd;
    for (const f of this.flames) {
      f.setEnabled(p.boost);
      if (p.boost) f.scaling.set(1, 0.7 + Math.random() * 0.6, 1);
    }
  }

  setVisible(on: boolean) { this.root.setEnabled(on); }

  dispose() {
    this.root.dispose(false, false);
    for (const m of this.mats) m.dispose();
  }
}
