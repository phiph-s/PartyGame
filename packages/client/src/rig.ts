import { Camera, Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, UniversalCamera, Vector3, VertexBuffer, VertexData, type Scene } from '@babylonjs/core';
import type { ItemId } from '@party/shared/items.ts';
import { EYE_OFFSET, MOVE, SNEAK_EYE_DROP, type CharState } from '@party/shared/movement.ts';
import { damp, Spring } from '@party/shared/spring.ts';
import { createDieMesh } from './world/dice.ts';
import { applyHeldEffects, fxParts, warmHeld, type FxPart, type HeldKind } from './gfx/held.ts';
import { fancy } from './gfx/quality.ts';

const BASE_FOV = (100 * Math.PI) / 180; // horizontal, stays consistent across aspect ratios
const VIEWMODEL_GROUP = 1;
/** Viewmodel meshes live on their own layer: only the first-person camera renders them. */
export const VIEWMODEL_LAYER = 0x10000000;
/*
 * Camera layers: world meshes 0x0FFFFFFF. Seat cameras see world + their viewmodel (not the PiP gun).
 * PiP sees world minus PIP_HIDDEN (the watched player's own figure) plus its gun model.
 */
export const PIP_GUN_LAYER = 0x20000000;
export const PIP_HIDDEN_LAYER = 0x08000000;
export const PIP_CAMERA_MASK = (0x0fffffff & ~PIP_HIDDEN_LAYER) | PIP_GUN_LAYER;
/*
 * Split-screen: every seat camera sees only its own SEAT bit (all default world meshes have it,
 * 0x0FFFFFFF) plus its own viewmodel bit. A local player's own figure clears its seat's bit, so it
 * is invisible in its own view but visible in the other seats' views.
 * Seat 0 keeps VIEWMODEL_LAYER (older minigame code parents guns to the camera 'fp' with it; split-screen
 * ready views use SeatContext.attachViewmodel) and
 * also sees PIP_HIDDEN_LAYER (the PiP only exists with one seat). Seat 3 reuses PIP_GUN_LAYER for its
 * viewmodel: the PiP is off with more than one seat.
 */
export const SEAT_LAYERS = [0x00100000, 0x00200000, 0x00400000, 0x00800000];
export const SEAT_VIEWMODEL_LAYERS = [VIEWMODEL_LAYER, 0x40000000, 0x80000000, PIP_GUN_LAYER];
export const WORLD_LAYERS = 0x0fffffff;
export function seatCameraMask(seat: number) {
  return SEAT_LAYERS[seat] | SEAT_VIEWMODEL_LAYERS[seat] | (seat === 0 ? PIP_HIDDEN_LAYER : 0);
}

/** Model of a held item (gun/gadget) for other views, e.g. the spectator first-person PiP. */
export function createHeldItemModel(scene: Scene, item: ItemId | 'mg'): Mesh | null {
  const parts = GUNS[item];
  return parts ? buildGun(scene, parts, item) : null;
}

/** Flat-shaded box with beveled edges: the narrow edge facets catch highlights. */
function chamferBox(scene: Scene, w: number, h: number, d: number): Mesh {
  const b = Math.min(0.007, Math.min(w, h, d) * 0.22);
  const half = [w / 2, h / 2, d / 2];
  /** the corner `s` (signs), on the face across axis `axis` */
  const at = (s: number[], axis: number) => half.map((e, i) => s[i] * (i === axis ? e : e - b));
  const tris: number[][][] = [];
  const quad = (a: number[], p: number[], c: number[], e: number[]) => tris.push([a, p, c], [a, c, e]);
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const corner = (sa: number, su: number, sv: number) => { const s = [0, 0, 0]; s[axis] = sa; s[u] = su; s[v] = sv; return s; };
    for (const side of [-1, 1]) {
      const [p, q, r, t] = signs.map(([su, sv]) => at(corner(side, su, sv), axis));
      quad(p, q, r, t);
    }
    // the four edges running along this axis
    for (const [su, sv] of signs) {
      const lo = corner(-1, su, sv), hi = corner(1, su, sv);
      quad(at(lo, u), at(hi, u), at(hi, v), at(lo, v));
    }
  }
  for (let i = 0; i < 8; i++) {
    const s = [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1];
    tris.push([at(s, 0), at(s, 1), at(s, 2)]);
  }
  const positions: number[] = [], normals: number[] = [];
  for (const [a, p, c] of tris) {
    let q = p, r = c;
    const ux = q[0] - a[0], uy = q[1] - a[1], uz = q[2] - a[2], vx = r[0] - a[0], vy = r[1] - a[1], vz = r[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    // front faces: cross(b-a, c-a) points into the (convex) box
    if (nx * (a[0] + q[0] + r[0]) + ny * (a[1] + q[1] + r[1]) + nz * (a[2] + q[2] + r[2]) > 0) [q, r] = [r, q];
    else { nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    positions.push(...a, ...q, ...r);
    for (let k = 0; k < 3; k++) normals.push(nx / l, ny / l, nz / l);
  }
  const vd = new VertexData();
  Object.assign(vd, { positions, normals, indices: positions.map((_, i) => i).slice(0, positions.length / 3) });
  const m = new Mesh('gunPart', scene);
  vd.applyToMesh(m);
  return m;
}

/** Low-poly gun from colored boxes, merged (one draw call). Forward is +Z. */
function buildGun(scene: Scene, parts: [number, number, number, number, number, number, string][], item: HeldKind): Mesh {
  const all: (FxPart | [number, number, number, number, number, number, string])[] = fancy ? [...parts, ...fxParts(item)] : parts;
  const meshes = all.map(([w, h, d, x, y, z, color, fx = 1]) => {
    const m = fancy ? chamferBox(scene, w, h, d) : MeshBuilder.CreateBox('gunPart', { width: w, height: h, depth: d }, scene);
    m.position.set(x, y, z);
    m.bakeCurrentTransformIntoVertices();
    if (!fancy) m.convertToFlatShadedMesh();
    const c = Color3.FromHexString(color);
    const n = m.getTotalVertices(), col = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b, fx], i * 4); // alpha: effect tag (gfx/held.ts)
    m.setVerticesData(VertexBuffer.ColorKind, col);
    return m;
  });
  const gun = Mesh.MergeMeshes(meshes, true)!;
  const mat = new StandardMaterial('heldMat', scene);
  mat.diffuseColor = Color3.White();
  mat.specularColor = new Color3(0.3, 0.3, 0.3);
  if (fancy) applyHeldEffects(mat, item);
  gun.material = mat;
  return gun;
}

const METAL = '#3b414c', METAL_L = '#7d8694', WOOD = '#8c5a32', RED = '#e0383e';
const GUNS: Partial<Record<ItemId | 'mg', [number, number, number, number, number, number, string][]>> = {
  // machine gun (gun minigames): thick shrouded barrel, drum magazine, carry handle
  mg: [
    [0.05, 0.05, 0.5, 0, 0.03, 0.3, METAL], [0.075, 0.075, 0.22, 0, 0.03, 0.22, METAL_L], [0.09, 0.1, 0.3, 0, 0, -0.02, METAL],
    [0.12, 0.12, 0.08, 0, -0.09, 0.04, '#5a3a22'], [0.03, 0.05, 0.16, 0, 0.09, 0.0, METAL_L], [0.07, 0.1, 0.2, 0, -0.03, -0.24, METAL],
    [0.04, 0.11, 0.04, 0, -0.09, -0.1, METAL], [0.02, 0.02, 0.06, 0, 0.03, 0.57, '#ff9f40'],
  ],
  shotgun: [
    [0.045, 0.045, 0.42, -0.026, 0.03, 0.2, METAL], [0.045, 0.045, 0.42, 0.026, 0.03, 0.2, METAL],
    [0.1, 0.07, 0.2, 0, 0.0, 0.0, METAL_L], [0.085, 0.1, 0.22, 0, -0.03, -0.18, WOOD], [0.07, 0.05, 0.12, 0, -0.02, 0.16, WOOD],
  ],
  rifle: [
    [0.03, 0.03, 0.62, 0, 0.03, 0.32, METAL], [0.07, 0.09, 0.3, 0, 0, 0.0, METAL_L], [0.045, 0.045, 0.2, 0, 0.09, 0.02, METAL],
    [0.06, 0.06, 0.02, 0, 0.09, 0.12, '#9fd8ff'], [0.07, 0.1, 0.22, 0, -0.03, -0.2, WOOD], [0.04, 0.1, 0.04, 0, -0.08, 0.02, METAL],
  ],
  magnet: [
    [0.05, 0.05, 0.3, -0.07, 0.02, 0.2, RED], [0.05, 0.05, 0.3, 0.07, 0.02, 0.2, RED], [0.19, 0.05, 0.06, 0, 0.02, 0.03, RED],
    [0.055, 0.055, 0.06, -0.07, 0.02, 0.37, METAL_L], [0.055, 0.055, 0.06, 0.07, 0.02, 0.37, METAL_L], [0.05, 0.12, 0.06, 0, -0.06, -0.02, METAL],
  ],
  // held in the hand (thrown / handheld gadgets)
  grenade: [
    [0.1, 0.12, 0.1, 0, 0.0, 0.12, '#3d6b35'], [0.11, 0.03, 0.11, 0, 0.02, 0.12, '#2c4f27'], [0.04, 0.04, 0.04, 0, 0.08, 0.12, METAL_L],
    [0.012, 0.05, 0.03, 0.03, 0.08, 0.12, METAL_L], [0.03, 0.03, 0.03, 0.05, 0.1, 0.12, '#d8d8d8'],
  ],
  boomerang: [
    [0.06, 0.02, 0.3, -0.06, 0.0, 0.15, '#e8b04a'], [0.06, 0.02, 0.3, 0.06, 0.0, 0.15, '#e8b04a'], [0.18, 0.025, 0.07, 0, 0.0, 0.29, '#c98a2c'],
    [0.02, 0.022, 0.2, -0.06, 0.0, 0.15, '#ff5a5f'],
  ],
  swapper: [
    [0.06, 0.06, 0.34, 0, 0.03, 0.2, '#3b2a5a'], [0.09, 0.09, 0.05, 0, 0.03, 0.38, '#c47dff'], [0.04, 0.04, 0.04, 0, 0.03, 0.41, '#7fe9ff'],
    [0.08, 0.08, 0.16, 0, 0.0, 0.02, '#5a3f8a'], [0.05, 0.11, 0.06, 0, -0.07, -0.02, METAL],
  ],
  thief: [
    [0.04, 0.04, 0.4, 0, 0.03, 0.22, METAL_L], [0.12, 0.02, 0.05, 0, 0.03, 0.43, '#8a5bd6'], [0.02, 0.06, 0.05, -0.05, 0.0, 0.45, '#8a5bd6'],
    [0.02, 0.06, 0.05, 0.05, 0.0, 0.45, '#8a5bd6'], [0.06, 0.12, 0.06, 0, -0.06, -0.02, '#3b2a5a'],
  ],
  meteor: [
    [0.035, 0.035, 0.3, 0, 0.0, 0.14, '#7a4d27'], [0.07, 0.07, 0.08, 0, 0.0, 0.32, '#ff5a1a'], [0.045, 0.045, 0.05, 0, 0.0, 0.38, '#ffd34d'],
  ],
};

/*
 * First-person camera + viewmodel hands.
 * Look rotation is applied raw and immediately. Everything else (bob, landing
 * dip, sway, punch) is additive spring motion layered on top, so it adds
 * weight without ever delaying the aim.
 */
export class FirstPersonRig {
  readonly camera: UniversalCamera;
  private hands: TransformNode;
  private handL: Mesh;
  private handR: Mesh;
  private mat: StandardMaterial;

  private dip = new Spring(3.6, 0.55);
  private swayX = new Spring(5.5, 0.55);
  private swayY = new Spring(5.5, 0.55);
  private punch = new Spring(7, 0.45);
  private punchSide = 0;
  private air = new Spring(4, 0.6);
  private phase = 0;
  private runAmount = 0;
  private crouch = 0;
  private roll = 0;
  private fovKick = 0;
  private heldDie: Mesh;
  private guns = new Map<ItemId, Mesh>();
  private weapon: ItemId | null = null;
  private recoil = new Spring(6, 0.45, 0);
  /** aim-down-sights blend 0..1 and its zoomed FOV */
  private ads = 0;
  private adsTarget = 0;
  private adsFov = BASE_FOV;
  private scoped = false;
  /** 0..1: how much the scope overlay should show (rifle, fully aimed) */
  scopeAmount = 0;
  private weaponPop = new Spring(7, 0.55, 0);
  private holdPop = new Spring(6, 0.45, 0);
  private holdSpin = 0;

  /** split-screen: widen/narrow the FOV for this seat's viewport aspect (1 = full screen) */
  fovScale = 1;
  /**
   * Split-screen: viewmodel offsets scale with the view's half-angles (tan) relative to a 16:9 full screen,
   * so hands, held die and guns sit in the same screen spot in wide or tall views (1 = full screen).
   */
  vmX = 1;
  vmY = 1;

  /** `seat` = split-screen seat index (0 = primary; its camera is named 'fp') */
  constructor(scene: Scene, seat = 0) {
    const cam = new UniversalCamera(seat === 0 ? 'fp' : `fp${seat}`, new Vector3(0, 5, 0), scene);
    cam.inputs.clear(); // we drive it directly
    cam.minZ = 0.05;
    cam.maxZ = 1000;
    cam.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
    cam.fov = BASE_FOV;
    cam.layerMask = seatCameraMask(seat); // world + own viewmodel (see SEAT_LAYERS)
    this.camera = cam;
    const vmLayer = SEAT_VIEWMODEL_LAYERS[seat];

    this.mat = new StandardMaterial('vmHands', scene);
    this.mat.diffuseColor = Color3.White();
    this.mat.specularColor = new Color3(0.12, 0.12, 0.12);

    this.hands = new TransformNode('vm', scene);
    this.hands.parent = cam;
    this.handL = MeshBuilder.CreateIcoSphere('vmL', { radius: 0.045, subdivisions: 1, flat: true }, scene);
    this.handR = MeshBuilder.CreateIcoSphere('vmR', { radius: 0.045, subdivisions: 1, flat: true }, scene);
    for (const h of [this.handL, this.handR]) {
      h.parent = this.hands;
      h.material = this.mat;
      h.renderingGroupId = VIEWMODEL_GROUP; // drawn after the world with cleared depth: never clips into walls
      h.layerMask = vmLayer;
      h.isPickable = false;
    }
    scene.setRenderingAutoClearDepthStencil(VIEWMODEL_GROUP, true, true, false);

    this.heldDie = createDieMesh(scene, 'heldDie');
    this.heldDie.parent = cam;
    this.heldDie.renderingGroupId = VIEWMODEL_GROUP;
    this.heldDie.layerMask = vmLayer;
    this.heldDie.rotationQuaternion = null;
    this.heldDie.setEnabled(false);
    if (fancy) {
      // our own die shimmers and sheds sparks
      const shimmer = this.heldDie.material!.clone('dieMat')!;
      applyHeldEffects(shimmer, 'die');
      this.heldDie.material = shimmer;
      const sparks = buildGun(scene, [], 'die');
      sparks.parent = this.heldDie;
      sparks.renderingGroupId = VIEWMODEL_GROUP;
      sparks.layerMask = vmLayer;
      sparks.isPickable = false;
    }

    for (const [id, parts] of Object.entries(GUNS) as [ItemId, typeof GUNS.shotgun][]) {
      const gun = buildGun(scene, parts!, id);
      gun.parent = cam;
      gun.renderingGroupId = VIEWMODEL_GROUP;
      gun.layerMask = vmLayer;
      gun.isPickable = false;
      gun.setEnabled(false);
      this.guns.set(id, gun);
    }
  }

  /** death camera: seconds since death, -1 = alive */
  private deadT = -1;
  die() { this.deadT = 0; this.setViewmodelVisible(false); }
  revive() { this.deadT = -1; }
  get dead() { return this.deadT >= 0; }

  /** Hide hands/guns/held die (menu, ceremony). */
  setViewmodelVisible(on: boolean) {
    if (this.hands.isEnabled() === on) return;
    this.hands.setEnabled(on);
    for (const [id, g] of this.guns) g.setEnabled(on && id === this.weapon);
    if (!on) this.heldDie.setEnabled(false);
  }

  /** Show a gun in first person (or none). */
  setWeapon(item: ItemId | null) {
    const next = item && this.guns.has(item) ? item : null;
    if (next === this.weapon) return;
    for (const [id, g] of this.guns) g.setEnabled(id === next);
    this.weapon = next;
    this.weaponPop.x = 0; this.weaponPop.v = 0; this.weaponPop.target = 1;
    this.handR.setEnabled(!next); // the gun takes the right hand
  }

  /** A minigame view draws its own gun: hide the right hand (unless a board gun already took it). */
  setRightHandHidden(on: boolean) {
    const want = !on && !this.weapon;
    if (this.handR.isEnabled() !== want) this.handR.setEnabled(want);
  }

  /** Muzzle position in world space (where tracers start for our own shots). */
  muzzle(): Vector3 {
    const g = this.weapon ? this.guns.get(this.weapon) : null;
    if (!g) return this.camera.position.clone();
    g.computeWorldMatrix(true);
    return Vector3.TransformCoordinates(new Vector3(0, 0.03, this.weapon === 'rifle' ? 0.63 : 0.42), g.getWorldMatrix());
  }

  /** Hold-to-aim. Zoom depends on the weapon; the rifle gets a real scope. */
  setAds(on: boolean) {
    const w = this.weapon;
    this.adsTarget = on && w ? 1 : 0;
    this.adsFov = w === 'rifle' ? (18 * Math.PI) / 180 : w === 'magnet' ? (42 * Math.PI) / 180 : (76 * Math.PI) / 180;
    this.scoped = w === 'rifle';
  }

  /** Multiply look input by this so aiming speed matches the zoom. */
  get lookScale() { return Math.tan(this.camera.fov / 2) / Math.tan((BASE_FOV * this.fovScale) / 2); }

  kick(strength = 1) { this.recoil.impulse(14 * strength); this.dip.impulse(0.4 * strength); }

  /** our board gun fired (fancy levels: hot barrel) */
  warmWeapon(amount: number) { warmHeld(this.weapon ? this.guns.get(this.weapon) : null, amount); }

  /** Show/hide the die floating in front of us while it's our turn to roll. */
  holdDie(on: boolean) {
    if (on === this.heldDie.isEnabled()) return;
    if (on) { this.heldDie.setEnabled(true); this.holdPop.x = 0; this.holdPop.v = 0; }
    else this.heldDie.setEnabled(false);
    this.holdPop.target = on ? 1 : 0;
  }

  setColor(hex: string) { this.mat.diffuseColor = Color3.FromHexString(hex); }

  /** Called from the sim tick on the landing frame. */
  land(vy: number) { this.dip.impulse(Math.max(-3.2, vy * 0.11)); }
  jump() { this.dip.impulse(0.9); this.air.impulse(1.5); }
  fire() { this.punch.impulse(9); this.punchSide = this.punchSide ? 0 : 1; }

  update(dt: number, pos: { x: number; y: number; z: number }, s: CharState, yaw: number, pitch: number, look: { yaw: number; pitch: number }) {
    const speed = Math.hypot(s.vx, s.vz);
    const runTarget = s.grounded ? Math.min(1, speed / MOVE.walkSpeed) : 0;
    this.runAmount = damp(this.runAmount, runTarget, 10, dt);
    const run = this.runAmount;
    if (run > 0.05) this.phase += dt * (6 + run * 5.5);

    const dip = this.dip.update(dt);
    const bobY = Math.abs(Math.sin(this.phase)) * 0.014 * run;

    this.crouch = damp(this.crouch, s.sneak ? 1 : 0, 12, dt);
    const cam = this.camera;
    cam.position.set(pos.x, pos.y + EYE_OFFSET - this.crouch * SNEAK_EYE_DROP + dip * 0.12 + bobY, pos.z);

    // strafe roll: tiny, but sells momentum
    const side = s.vx * Math.cos(yaw) - s.vz * Math.sin(yaw);
    this.roll = damp(this.roll, -side * 0.0035, 10, dt);
    cam.rotation.set(pitch, yaw, this.roll);
    if (this.deadT >= 0) {
      // you died: fall over sideways to the ground
      this.deadT += dt;
      const e = Math.min(1, this.deadT / 0.6);
      const f = e * e * (3 - 2 * e);
      cam.position.y -= f * 1.15;
      cam.rotation.z += f * 1.25;
      cam.rotation.x += f * 0.35;
    }

    this.fovKick = damp(this.fovKick, run * 0.06, 6, dt);
    if (!this.weapon) this.adsTarget = 0;
    this.ads = damp(this.ads, this.adsTarget, 16, dt); // snappy, ~0.15 s
    const ads = this.ads;
    cam.fov = ((BASE_FOV + this.fovKick) * (1 - ads) + this.adsFov * ads) * this.fovScale;
    this.scopeAmount = this.scoped ? Math.max(0, (ads - 0.7) / 0.3) : 0;

    // viewmodel: lags opposite to look motion, bobs with steps, lifts in air
    this.swayX.target = Math.max(-0.06, Math.min(0.06, -look.yaw * 0.35));
    this.swayY.target = Math.max(-0.05, Math.min(0.05, look.pitch * 0.3));
    const sx = this.swayX.update(dt), sy = this.swayY.update(dt);
    const air = this.air.update(dt);
    this.air.target = s.grounded ? 0 : 0.6;
    const punch = this.punch.update(dt);
    const bx = Math.cos(this.phase) * 0.018 * run;
    const by = -Math.abs(Math.sin(this.phase)) * 0.022 * run;

    const baseY = -0.26 + sy + by - dip * 0.05 + air * 0.04;
    const pL = this.punchSide === 0 ? punch : 0, pR = this.punchSide === 1 ? punch : 0;
    if (this.heldDie.isEnabled()) {
      this.holdSpin += dt;
      const pop = Math.max(0.01, this.holdPop.update(dt));
      this.heldDie.scaling.setAll(0.26 * pop);
      this.heldDie.position.set(sx * 0.6 * this.vmX, (-0.06 + Math.sin(this.holdSpin * 2.4) * 0.012 + sy * 0.5) * this.vmY, 0.6);
      this.heldDie.rotation.set(this.holdSpin * 0.9, this.holdSpin * 1.3, 0.3);
    }
    if (this.weapon) {
      const g = this.guns.get(this.weapon)!;
      const r = this.recoil.update(dt), pop = Math.max(0.01, this.weaponPop.update(dt));
      // hip -> sights: gun moves to the center, sway/bob mostly fade out
      const calm = 1 - ads * 0.85;
      const hipX = 0.2 + (sx + bx) * calm, hipY = -0.19 + (sy + by) * calm;
      const adsY = this.weapon === 'rifle' ? -0.118 : this.weapon === 'magnet' ? -0.1 : -0.11;
      g.position.set(hipX * (1 - ads) * this.vmX, hipY * (1 - ads) * this.vmY + adsY * ads - (1 - pop) * 0.25 + r * 0.004, 0.38 - ads * 0.06 - r * 0.02);
      g.rotation.set(-r * 0.05 * calm, -0.06 * (1 - ads), 0);
      g.isVisible = this.scopeAmount < 0.5; // looking through the scope: no gun model
    }
    this.handL.position.set((-0.3 + sx + bx) * this.vmX, baseY * this.vmY, 0.5 + pL * 0.035);
    this.handR.position.set((0.3 + sx + bx) * this.vmX, baseY * this.vmY, 0.5 + pR * 0.035);
  }
}
