import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, type Scene, type ShadowGenerator } from '@babylonjs/core';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, MOVE } from '@party/shared/movement.ts';
import { damp, lerpAngle, Spring } from '@party/shared/spring.ts';
import type { RemoteView } from './remotes.ts';
import { VehicleModel } from './vehicle.ts';
import { PIP_HIDDEN_LAYER, SEAT_LAYERS, WORLD_LAYERS } from './rig.ts';

/*
 * Player figure made of a few rigid parts (body, head, floating hands),
 * animated purely procedurally with springs: lean into velocity, hop-bob
 * while running, squash on landing, stretch on takeoff. No skeleton, no
 * clips, no blend times -> reacts on the very frame the motion changes.
 */

const FOOT_OFFSET = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS; // capsule center -> feet

let eyeMat: StandardMaterial | null = null;

export class Figure {
  private root: TransformNode;
  private pivot: TransformNode;
  private head: TransformNode;
  private handL: Mesh;
  private handR: Mesh;
  private meshes: Mesh[] = [];
  private mat: StandardMaterial;

  private leanF = new Spring(3.2, 0.45);
  private leanS = new Spring(3.2, 0.45);
  private squash = new Spring(4.2, 0.32);
  private handLift = new Spring(5, 0.5);
  private yaw = 0;
  private phase = 0;
  private wasGrounded = true;
  private lastVy = 0;
  private shadow: ShadowGenerator;
  private tag: Mesh;
  private tagTex: DynamicTexture;
  private tagMat: StandardMaterial;
  private tagText = '';
  private color: string;
  private flash = 0;
  private targeted = false;
  private scene: Scene;
  private vehicle: VehicleModel | null = null;

  constructor(scene: Scene, color: string, shadow: ShadowGenerator) {
    this.shadow = shadow;
    this.color = color;
    this.scene = scene;
    // name tag: billboard with its own little canvas, unlit and unfogged so it stays readable
    this.tagTex = new DynamicTexture('tag', { width: 512, height: 128 }, scene, true);
    this.tagTex.hasAlpha = true;
    this.tagMat = new StandardMaterial('tagMat', scene);
    this.tagMat.diffuseTexture = this.tagTex;
    this.tagMat.emissiveColor = Color3.White();
    this.tagMat.disableLighting = true;
    this.tagMat.useAlphaFromDiffuseTexture = true;
    this.tagMat.fogEnabled = false;
    this.tag = MeshBuilder.CreatePlane('tagPlane', { width: 1.6, height: 0.4 }, scene);
    this.tag.material = this.tagMat;
    this.tag.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.tag.isPickable = false;
    this.mat = new StandardMaterial('fig', scene);
    this.mat.diffuseColor = Color3.FromHexString(color);
    this.mat.specularColor = new Color3(0.15, 0.15, 0.15);
    this.mat.specularPower = 24;
    if (!eyeMat) {
      eyeMat = new StandardMaterial('eye', scene);
      eyeMat.diffuseColor = new Color3(0.08, 0.08, 0.1);
      eyeMat.specularColor = new Color3(0.6, 0.6, 0.6);
    }

    this.root = new TransformNode('figure', scene);
    this.pivot = new TransformNode('pivot', scene);
    this.pivot.parent = this.root;

    const body = MeshBuilder.CreateIcoSphere('body', { radius: 0.42, subdivisions: 1, flat: true }, scene);
    body.scaling.set(1, 1.12, 0.92);
    body.position.y = 0.55;
    body.parent = this.pivot;

    this.head = new TransformNode('headPivot', scene);
    this.head.parent = this.pivot;
    this.head.position.y = 1.28;
    const head = MeshBuilder.CreateIcoSphere('head', { radius: 0.34, subdivisions: 1, flat: true }, scene);
    head.parent = this.head;
    for (const sx of [-1, 1]) {
      const eye = MeshBuilder.CreateIcoSphere('eye', { radius: 0.06, subdivisions: 1, flat: true }, scene);
      eye.scaling.set(0.8, 1.3, 0.6);
      eye.position.set(sx * 0.12, 0.04, 0.3);
      eye.parent = this.head;
      eye.material = eyeMat;
      this.meshes.push(eye);
    }

    this.handL = MeshBuilder.CreateIcoSphere('hand', { radius: 0.13, subdivisions: 1, flat: true }, scene);
    this.handR = MeshBuilder.CreateIcoSphere('hand', { radius: 0.13, subdivisions: 1, flat: true }, scene);
    this.handL.parent = this.pivot;
    this.handR.parent = this.pivot;

    for (const m of [body, head, this.handL, this.handR]) { m.material = this.mat; this.meshes.push(m); }
    for (const m of this.meshes) { m.isPickable = false; shadow.addShadowCaster(m, false); }
  }

  /** death animation: seconds since death (-1 = alive) */
  private deadT = -1;
  private ghost: Mesh | null = null;
  private lastX = 0;
  private lastZ = 0;
  private baseColor = new Color3();

  /** Collapse, turn grey, a little ghost rises. Ends on its own or when the player is teleported. */
  die() {
    this.deadT = 0;
    this.tag.setEnabled(false);
    this.baseColor.copyFrom(this.mat.diffuseColor);
    if (!this.ghost) {
      const scene = this.root.getScene();
      const g = MeshBuilder.CreateIcoSphere('ghost', { radius: 0.32, subdivisions: 1, flat: true }, scene);
      g.scaling.set(1, 1.25, 1);
      const gm = new StandardMaterial('ghostMat', scene);
      gm.diffuseColor = Color3.White();
      gm.emissiveColor = new Color3(0.7, 0.75, 0.85);
      gm.alpha = 0.6;
      g.material = gm;
      g.isPickable = false;
      for (const sx of [-1, 1]) {
        const eye = MeshBuilder.CreateIcoSphere('ghostEye', { radius: 0.05, subdivisions: 1 }, scene);
        eye.position.set(sx * 0.11, 0.06, 0.28);
        eye.material = eyeMat;
        eye.parent = g;
      }
      this.ghost = g;
    }
    this.ghost.setEnabled(true);
  }

  private revive() {
    this.deadT = -1;
    this.tag.setEnabled(true);
    this.ghost?.setEnabled(false);
    this.mat.diffuseColor.copyFrom(this.baseColor);
    this.pivot.rotation.z = 0;
  }

  update(v: RemoteView, dt: number) {
    // split-screen: things other code attached to this figure (e.g. a minigame's held gun) follow the
    // seat mask too; checked a few times per second, only while the figure is hidden somewhere
    if (this.seatHidden && ++this.maskCheck >= 15) {
      this.maskCheck = 0;
      for (const m of this.root.getChildMeshes(false)) if (m.layerMask !== this.mask && m !== this.tag) m.layerMask = this.mask;
    }
    // a big jump in position = teleported (graveyard): the death animation is over
    if (this.deadT >= 0 && Math.hypot(v.x - this.lastX, v.z - this.lastZ) > 3) this.revive();
    this.lastX = v.x; this.lastZ = v.z;
    this.root.position.set(v.x, v.y - FOOT_OFFSET, v.z);
    // in a vehicle: the body faces the hull heading and sits in the seat
    const inVeh = v.vc > 0;
    if ((this.vehicle?.kind ?? 0) !== v.vc) {
      this.vehicle?.dispose();
      this.vehicle = inVeh ? new VehicleModel(this.scene, v.vc, this.color, this.shadow) : null;
      this.root.scaling.setAll(inVeh ? 0.78 : 1);
    }
    this.yaw = lerpAngle(this.yaw, inVeh ? v.hd : v.yaw, 1 - Math.exp(-28 * dt));
    this.root.rotation.y = this.yaw;
    if (this.vehicle) {
      const sn = Math.sin(v.hd), cs = Math.cos(v.hd);
      this.vehicle.update({
        x: v.x, y: v.y, z: v.z, hd: v.hd, yaw: v.yaw,
        speed: v.vx * sn + v.vz * cs, side: v.vx * cs - v.vz * sn,
        boost: v.bt > 0, grounded: v.grounded,
      }, dt);
      const st = this.vehicle.seat.position; // local to the (unrotated-in-x/z) body
      this.root.position.set(v.x + st.x * cs + st.z * sn, v.y - FOOT_OFFSET + st.y, v.z - st.x * sn + st.z * cs);
    }

    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const fwd = v.vx * sin + v.vz * cos;
    const side = v.vx * cos - v.vz * sin;
    const speed = inVeh ? 0 : Math.hypot(v.vx, v.vz); // seated: no running animation
    const run = Math.min(1, speed / MOVE.walkSpeed);

    // landing squash / takeoff stretch
    if (v.grounded && !this.wasGrounded) this.squash.impulse(Math.min(9, Math.max(2, -this.lastVy * 0.45)));
    if (!v.grounded && this.wasGrounded && v.vy > 1) this.squash.impulse(-5);
    this.wasGrounded = v.grounded;
    this.lastVy = v.vy;

    this.leanF.target = inVeh ? 0 : Math.max(-0.32, Math.min(0.32, fwd * 0.045));
    this.leanS.target = Math.max(-0.25, Math.min(0.25, -side * (inVeh ? 0.015 : 0.035)));
    this.handLift.target = v.grounded || inVeh ? 0 : 1;
    const sq = this.squash.update(dt);
    this.pivot.rotation.x = this.leanF.update(dt);
    this.pivot.rotation.z = this.leanS.update(dt);
    const lift = this.handLift.update(dt);

    // hop-run cycle: ~2.6 steps/s at full speed
    if (v.grounded && speed > 0.3) this.phase += dt * (4 + run * 6);
    else this.phase = damp(this.phase, Math.round(this.phase / Math.PI) * Math.PI, 12, dt);
    const s = Math.sin(this.phase);
    this.crouch = damp(this.crouch, v.sneak && !inVeh && this.deadT < 0 ? 1 : 0, 12, dt);
    const bob = v.grounded ? Math.abs(s) * 0.12 * run * (1 - 0.6 * this.crouch) : 0;

    const sy = Math.max(0.6, 1 - sq * 0.09);
    const sxz = 1 + (1 - sy) * 0.6;
    this.pivot.scaling.set(sxz, sy * (1 - 0.28 * this.crouch), sxz);
    this.pivot.rotation.x += 0.25 * this.crouch;
    this.pivot.position.y = bob;

    const swing = s * 0.32 * run;
    this.handL.position.set(-0.52, 0.55 + lift * 0.5 + Math.max(0, -swing) * 0.1, swing);
    this.handR.position.set(0.52, 0.55 + lift * 0.5 + Math.max(0, swing) * 0.1, -swing);

    this.head.rotation.x = v.pitch * 0.55;
    this.head.position.y = 1.28 + sq * -0.03;

    if (this.deadT >= 0) {
      this.deadT += dt;
      const e = Math.min(1, this.deadT / 0.45);
      const fall = e * e * (3 - 2 * e);
      this.pivot.rotation.z = fall * 1.45;      // topple over sideways
      this.pivot.rotation.x = 0;
      this.pivot.position.y = -fall * 0.25;
      const grey = (this.baseColor.r + this.baseColor.g + this.baseColor.b) / 3 * 0.6;
      const k = Math.min(1, this.deadT / 0.8);
      this.mat.diffuseColor.set(
        this.baseColor.r + (grey - this.baseColor.r) * k,
        this.baseColor.g + (grey - this.baseColor.g) * k,
        this.baseColor.b + (grey - this.baseColor.b) * k,
      );
      if (this.ghost) {
        const rise = Math.max(0, this.deadT - 0.35);
        this.ghost.position.set(v.x + Math.sin(this.deadT * 4) * 0.15, v.y - FOOT_OFFSET + 0.8 + rise * 1.4, v.z);
        (this.ghost.material as StandardMaterial).alpha = Math.max(0, 0.65 - rise * 0.3);
      }
      if (this.deadT > 3) this.revive();
    }
    this.mat.alpha = v.connected ? 1 : 0.35;
    this.flash = Math.max(0, this.flash - dt * 4);
    const glow = Math.max(this.flash, this.targeted ? 0.35 + Math.sin(performance.now() / 90) * 0.1 : 0);
    this.mat.emissiveColor.set(glow, glow * 0.15, glow * 0.15);
    this.tag.scaling.setAll(this.targeted ? 1.3 : 1);
    this.tag.position.set(v.x, v.y - FOOT_OFFSET + 2.05 + this.pivot.position.y - 0.4 * this.crouch, v.z);
    this.tagMat.alpha = v.connected ? 1 : 0.5;
  }

  /** Got hit: flash + recoil squash. */
  hit(strength = 1) {
    this.flash = 1;
    this.squash.impulse(-6 * strength);
    this.leanF.impulse(-4 * strength);
  }

  /** Node that moves with the body (lean/squash) — bullet holes attach here. */
  get attach(): TransformNode { return this.pivot; }

  private pipHidden = false;
  private seatHidden = 0;
  private mask = 0x0fffffff;
  private maskCheck = 0;
  private crouch = 0;

  /** Hide this figure in the PiP (it is the person the PiP looks out of). */
  setPipHidden(on: boolean) { this.pipHidden = on; this.applyMask(); }

  /** Split-screen: hide this figure in the seat cameras whose SEAT_LAYERS bits are set (its own first-person view). */
  setSeatHidden(bits: number) { this.seatHidden = bits; this.applyMask(); }

  private applyMask() {
    // seat 0's camera also sees the PiP-hidden layer (bit 27): clear it too when hidden for seat 0
    const hidden = this.seatHidden & SEAT_LAYERS[0] ? this.seatHidden | PIP_HIDDEN_LAYER : this.seatHidden;
    const mask = this.pipHidden ? PIP_HIDDEN_LAYER : WORLD_LAYERS & ~hidden;
    if (mask === this.mask) return;
    this.mask = mask;
    for (const m of this.meshes) m.layerMask = mask;
    this.tag.layerMask = mask;
    for (const m of this.root.getChildMeshes(false)) m.layerMask = mask;
  }

  /** Crosshair is on this player while aiming. */
  setTargeted(on: boolean) { this.targeted = on; }

  /** Draw the name tag (only when the text actually changes). */
  setName(name: string, connected: boolean) {
    const text = connected ? name : `${name} (getrennt)`;
    if (text === this.tagText) return;
    this.tagText = text;
    const ctx = this.tagTex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 512, 128);
    ctx.font = 'bold 54px system-ui, sans-serif';
    const w = Math.min(500, ctx.measureText(text).width + 56);
    const x = (512 - w) / 2;
    ctx.fillStyle = 'rgba(12, 28, 50, 0.72)';
    ctx.beginPath(); ctx.roundRect(x, 22, w, 84, 42); ctx.fill();
    ctx.fillStyle = this.color;
    ctx.beginPath(); ctx.arc(x + 34, 64, 13, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 58, 66, w - 70);
    this.tagTex.update();
  }

  dispose() {
    this.vehicle?.dispose();
    this.ghost?.dispose();
    this.tag.dispose();
    this.tagMat.dispose();
    this.tagTex.dispose();
    for (const m of this.meshes) { this.shadow.removeShadowCaster(m, false); m.dispose(); }
    this.pivot.dispose();
    this.root.dispose();
    this.mat.dispose();
  }
}
