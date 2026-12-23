import {
  Color3, Color4, DirectionalLight, Engine, HemisphericLight, ImageProcessingConfiguration, Mesh, MeshBuilder, Scene, StandardMaterial,
  TransformNode, UniversalCamera, Vector3,
} from '@babylonjs/core';
import { defaultLook, type AvatarLook } from '@party/shared/avatar.ts';
import { buildAvatar, HAND_X, HAND_Y, HEAD_Y, type AvatarMeshes } from './avatar-model.ts';

/*
 * A little photo studio for the character editor: its own tiny renderer (independent of the game
 * scene) draws one figure and copies the picture into the 2D canvas asking for it. Used for the live
 * preview of every seat and for the option thumbnails.
 */

export type Framing = 'full' | 'hat' | 'head' | 'torso' | 'back';

/** camera target height, visible height, camera height above the target */
const FRAMES: Record<Framing, [number, number, number]> = {
  full: [0.99, 2.3, 0.35],
  hat: [1.5, 1.26, 0.14],
  head: [1.24, 0.9, 0.08],
  torso: [0.66, 1.2, 0.2],
  back: [0.82, 1.62, 0.35],
};
const FOV = 0.42;

export interface Shot {
  look: AvatarLook;
  color: string;
  framing: Framing;
  /** figure rotation; 0 = facing the camera */
  yaw: number;
  /** idle animation time (seconds); 0 = still */
  time?: number;
  /** draw the little stage the figure stands on */
  stage?: boolean;
}

class Studio {
  private canvas = document.createElement('canvas');
  private engine: Engine;
  private scene: Scene;
  private camera: UniversalCamera;
  private root: TransformNode;
  private head: TransformNode;
  private eyes: Mesh[] = [];
  private mat: StandardMaterial;
  private stage: Mesh[] = [];
  private stageRing: StandardMaterial;
  private cache = new Map<string, AvatarMeshes>();
  /** shaders load asynchronously: pictures taken before this resolves stay empty */
  readonly ready: Promise<unknown>;

  constructor() {
    this.engine = new Engine(this.canvas, true, { preserveDrawingBuffer: false, premultipliedAlpha: true, audioEngine: false }, false);
    const s = this.scene = new Scene(this.engine);
    s.detachControl();
    s.clearColor = new Color4(0, 0, 0, 0);
    const ip = s.imageProcessingConfiguration;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = 1.2;
    ip.contrast = 1.08;
    const hemi = new HemisphericLight('h', new Vector3(0.1, 1, 0.3), s);
    hemi.intensity = 0.8;
    hemi.diffuse = Color3.FromHexString('#eaf4ff');
    hemi.groundColor = Color3.FromHexString('#8c8478');
    hemi.specular = Color3.Black();
    const sun = new DirectionalLight('s', new Vector3(0.5, -0.8, -0.65).normalize(), s);
    sun.intensity = 1.25;
    sun.diffuse = Color3.FromHexString('#fff2da');
    sun.specular = Color3.Black();
    this.camera = new UniversalCamera('c', new Vector3(0, 1, 5), s);
    this.camera.inputs.clear();
    this.camera.fov = FOV;
    this.camera.minZ = 0.1;
    this.camera.maxZ = 50;

    this.mat = new StandardMaterial('fig', s);
    this.mat.specularColor = new Color3(0.15, 0.15, 0.15);
    this.mat.specularPower = 24;
    const eyeMat = new StandardMaterial('eye', s);
    eyeMat.diffuseColor = new Color3(0.08, 0.08, 0.1);
    eyeMat.specularColor = new Color3(0.6, 0.6, 0.6);
    this.root = new TransformNode('figure', s);
    this.head = new TransformNode('head', s);
    this.head.parent = this.root;
    this.head.position.y = HEAD_Y;
    for (const sx of [-1, 1]) {
      const eye = MeshBuilder.CreateIcoSphere('eye', { radius: 0.06, subdivisions: 1, flat: true }, s);
      eye.scaling.set(0.8, 1.3, 0.6);
      eye.position.set(sx * 0.12, 0.04, 0.3);
      eye.parent = this.head;
      eye.material = eyeMat;
      this.eyes.push(eye);
    }

    const flat = (name: string, hex: string) => {
      const m = new StandardMaterial(name, s);
      m.diffuseColor = Color3.FromHexString(hex);
      m.specularColor = Color3.Black();
      return m;
    };
    this.stageRing = flat('ring', '#ffffff');
    const disc = (diameter: number, height: number, y: number, mat: StandardMaterial) => {
      const d = MeshBuilder.CreateCylinder('stage', { diameter, height, tessellation: 24 }, s);
      d.position.y = y;
      d.material = mat;
      this.stage.push(d);
    };
    disc(1.62, 0.12, -0.09, flat('stageBase', '#1d2c47'));
    disc(1.46, 0.02, -0.025, this.stageRing);
    disc(1.32, 0.02, -0.012, flat('stageTop', '#3a4d70'));
    disc(0.66, 0.004, 0.001, flat('stageShadow', '#324262'));
    this.meshes(defaultLook(), '#ffffff');
    this.ready = s.whenReadyAsync();
  }

  private meshes(look: AvatarLook, color: string): AvatarMeshes {
    const key = `${color}|${look.top}|${look.hat}|${look.glasses}|${look.face}|${look.back}`;
    let p = this.cache.get(key);
    if (p) { this.cache.delete(key); this.cache.set(key, p); return p; }
    p = buildAvatar(this.scene, look, color);
    p.torso.parent = this.root;
    if (p.back) p.back.parent = this.root;
    p.head.parent = this.head;
    if (p.spinner) p.spinner.parent = this.head;
    p.handL.parent = this.root;
    p.handR.parent = this.root;
    for (const m of this.parts(p)) m.material = this.mat;
    this.cache.set(key, p);
    if (this.cache.size > 24) {
      const [old, v] = this.cache.entries().next().value!;
      this.cache.delete(old);
      for (const m of this.parts(v)) m.dispose();
    }
    return p;
  }

  private parts(p: AvatarMeshes): Mesh[] {
    return [p.torso, p.back, p.head, p.spinner, p.handL, p.handR].filter((m): m is Mesh => !!m);
  }

  /** Render `shot` into `target` (at the target's pixel size). */
  draw(target: HTMLCanvasElement, shot: Shot) {
    const w = target.width, h = target.height;
    if (!w || !h) return;
    if (this.canvas.width !== w || this.canvas.height !== h) this.engine.setSize(w, h);
    const p = this.meshes(shot.look, shot.color);
    for (const v of this.cache.values()) for (const m of this.parts(v)) m.setEnabled(v === p);
    const t = shot.time ?? 0;
    const breathe = t ? Math.sin(t * 2.2) : 0;
    this.root.rotation.y = shot.yaw;
    p.torso.scaling.y = 1 + breathe * 0.008;
    this.head.position.y = HEAD_Y + breathe * 0.012;
    p.handL.position.set(-HAND_X, HAND_Y + breathe * 0.025, t ? Math.sin(t * 1.3) * 0.03 : 0);
    p.handR.position.set(HAND_X, HAND_Y + breathe * 0.025, t ? -Math.sin(t * 1.3) * 0.03 : 0);
    if (p.spinner) p.spinner.rotation.y = t * 4 + 0.5;
    for (const m of this.stage) m.setEnabled(!!shot.stage);
    this.stageRing.diffuseColor = Color3.FromHexString(shot.color);
    this.stageRing.emissiveColor = Color3.FromHexString(shot.color).scale(0.35);

    const [y, height, lift] = FRAMES[shot.framing];
    // fit the frame's height, and its width in narrow canvases
    const aspect = w / h;
    const fit = Math.max(height, (shot.framing === 'full' ? 1.75 : shot.framing === 'torso' ? 1.4 : height) / aspect);
    const dist = fit / 2 / Math.tan(FOV / 2);
    this.camera.position.set(0, y + lift * (dist / 5), dist);
    this.camera.setTarget(new Vector3(0, y, 0));
    this.scene.render();
    const g = target.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    g.drawImage(this.canvas, 0, 0, w, h);
  }
}

let instance: Studio | null = null;
const studio = () => (instance ??= new Studio());
export const studioReady = async () => studio().ready;
export function drawAvatar(target: HTMLCanvasElement, shot: Shot) {
  studio().draw(target, shot);
}
