import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, VertexBuffer, type Scene, type ShadowGenerator } from '@babylonjs/core';
import type { AvatarLook } from '@party/shared/avatar.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, MOVE } from '@party/shared/movement.ts';
import { damp, lerpAngle, Spring } from '@party/shared/spring.ts';
import type { RemoteView } from './remotes.ts';
import { VehicleModel } from './vehicle.ts';
import { buildAvatar, HAND_X, HAND_Y, HEAD_Y, type AvatarMeshes } from './avatar-model.ts';
import { PIP_HIDDEN_LAYER, SEAT_LAYERS, WORLD_LAYERS } from './rig.ts';

/*
 * Player figure made of a few rigid parts (body, head, floating hands; outfit and
 * accessories from the player's look, see avatar-model.ts), animated purely
 * procedurally with springs: lean into velocity, hop-bob while running, squash on
 * landing, stretch on takeoff. No skeleton, no clips, no blend times -> reacts on
 * the very frame the motion changes.
 */

const FOOT_OFFSET = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS; // capsule center -> feet

let eyeMat: StandardMaterial | null = null;

export class Figure {
  private root: TransformNode;
  private pivot: TransformNode;
  private head: TransformNode;
  private eyes: Mesh[] = [];
  private parts: AvatarMeshes | null = null;
  private meshes: Mesh[] = [];
  /** vertex colors as built, per mesh (greying out on death) */
  private colors = new Map<Mesh, Float32Array>();
  private lookKey = '';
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
  private color = '';
  private flash = 0;
  private targeted = false;
  private scene: Scene;
  private vehicle: VehicleModel | null = null;

  constructor(scene: Scene, color: string, look: AvatarLook, shadow: ShadowGenerator) {
    this.shadow = shadow;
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
    this.mat.diffuseColor = Color3.White(); // colors come from the vertices
    this.mat.useEmissiveAsIllumination = true; // the hit glow adds on top instead of being tinted by them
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

    this.head = new TransformNode('headPivot', scene);
    this.head.parent = this.pivot;
    this.head.position.y = HEAD_Y;
    for (const sx of [-1, 1]) {
      const eye = MeshBuilder.CreateIcoSphere('eye', { radius: 0.06, subdivisions: 1, flat: true }, scene);
      eye.scaling.set(0.8, 1.3, 0.6);
      eye.position.set(sx * 0.12, 0.04, 0.3);
      eye.parent = this.head;
      eye.material = eyeMat;
      eye.isPickable = false;
      shadow.addShadowCaster(eye, false);
      this.eyes.push(eye);
    }
    this.setLook(color, look);
  }

  /** Change the main color and/or the outfit in place (things attached to the figure stay). */
  setLook(color: string, look: AvatarLook) {
    const key = `${color}|${look.top}|${look.hat}|${look.glasses}|${look.face}|${look.back}`;
    if (key === this.lookKey) return;
    this.lookKey = key;
    if (color !== this.color) {
      this.color = color;
      this.tagText = '';
      this.vehicle?.dispose();
      this.vehicle = null;
    }
    this.disposeParts();
    const p = buildAvatar(this.scene, look, color);
    this.parts = p;
    p.torso.parent = this.pivot;
    if (p.back) p.back.parent = this.pivot;
    p.head.parent = this.head;
    if (p.spinner) p.spinner.parent = this.head;
    p.handL.parent = this.pivot;
    p.handR.parent = this.pivot;
    p.handL.position.set(-HAND_X, HAND_Y, 0);
    p.handR.position.set(HAND_X, HAND_Y, 0);
    const own = [p.torso, p.back, p.head, p.spinner, p.handL, p.handR].filter((m): m is Mesh => !!m);
    for (const m of own) {
      m.material = this.mat;
      m.layerMask = this.mask;
      this.shadow.addShadowCaster(m, false);
      this.colors.set(m, Float32Array.from(m.getVerticesData(VertexBuffer.ColorKind)!));
    }
    this.meshes = [...this.eyes, ...own];
    this.greyK = 0;
  }

  private disposeParts() {
    for (const m of this.colors.keys()) { this.shadow.removeShadowCaster(m, false); m.dispose(); }
    this.colors.clear();
    this.parts = null;
  }

  /** 0 = own colors, 1 = grey (dead) */
  private grey(k: number) {
    k = Math.round(k * 10) / 10;
    if (k === this.greyK) return;
    this.greyK = k;
    for (const [mesh, base] of this.colors) {
      const col = Float32Array.from(base);
      for (let i = 0; i < col.length; i += 4) {
        const g = 0.3 + (base[i] + base[i + 1] + base[i + 2]) / 3 * 0.55;
        for (let c = 0; c < 3; c++) col[i + c] = base[i + c] + (g - base[i + c]) * k;
      }
      mesh.updateVerticesData(VertexBuffer.ColorKind, col);
    }
  }

  /** death animation: seconds since death (-1 = alive) */
  private deadT = -1;
  private ghost: Mesh | null = null;
  private lastX = 0;
  private lastZ = 0;
  private greyK = 0;

  /** Collapse, turn grey, a little ghost rises. Ends on its own or when the player is teleported. */
  die() {
    this.deadT = 0;
    this.tag.setEnabled(false);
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
    this.grey(0);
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
    const parts = this.parts!;
    parts.handL.position.set(-HAND_X, HAND_Y + lift * 0.5 + Math.max(0, -swing) * 0.1, swing);
    parts.handR.position.set(HAND_X, HAND_Y + lift * 0.5 + Math.max(0, swing) * 0.1, -swing);
    parts.back?.setEnabled(!inVeh); // would clip through the seat
    if (parts.spinner) parts.spinner.rotation.y += dt * (3 + run * 14 + lift * 10);

    this.head.rotation.x = v.pitch * 0.55;
    this.head.position.y = HEAD_Y + sq * -0.03;

    if (this.deadT >= 0) {
      this.deadT += dt;
      const e = Math.min(1, this.deadT / 0.45);
      const fall = e * e * (3 - 2 * e);
      this.pivot.rotation.z = fall * 1.45;      // topple over sideways
      this.pivot.rotation.x = 0;
      this.pivot.position.y = -fall * 0.25;
      this.grey(Math.min(1, this.deadT / 0.8));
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
    const tall = Math.max(0, parts.hatTop - 0.56); // tall hats push the name tag up
    this.tag.position.set(v.x, v.y - FOOT_OFFSET + 2.05 + tall + this.pivot.position.y - 0.4 * this.crouch, v.z);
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
    this.disposeParts();
    for (const m of this.eyes) { this.shadow.removeShadowCaster(m, false); m.dispose(); }
    this.pivot.dispose();
    this.root.dispose();
    this.mat.dispose();
  }
}
