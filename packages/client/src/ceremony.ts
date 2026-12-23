import {
  Camera, Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, UniversalCamera, Vector3, VertexBuffer,
  type Scene, type ShadowGenerator,
} from '@babylonjs/core';
import { PODIUM_HEIGHTS, podiumBlockX, STAGE } from '@party/shared/ceremony.ts';
import { damp } from '@party/shared/spring.ts';
import { faceTint } from './world/environment.ts';

/*
 * Award ceremony: a floating stage with a podium (the server puts the players on it),
 * filmed by a cinematic camera. Places are revealed 3 -> 2 -> 1, then the results.
 */

const REVEAL_AT = [4.4, 2.8, 1.3]; // seconds after start for place 1, 2, 3
export const CEREMONY_RESULTS_AT = 6.2;

function colorMesh(m: Mesh, hex: string, vary = 0.06) {
  m.convertToFlatShadedMesh();
  const c = Color3.FromHexString(hex);
  const n = m.getTotalVertices(), col = new Float32Array(n * 4);
  const nrm = m.getVerticesData(VertexBuffer.NormalKind)!;
  for (let i = 0; i < n; i++) {
    const k = 1 + (faceTint(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) - 0.5) * vary;
    col.set([c.r * k, c.g * k, c.b * k, 1], i * 4);
  }
  m.setVerticesData(VertexBuffer.ColorKind, col);
  return m;
}

export class Ceremony {
  readonly camera: UniversalCamera;
  private scene: Scene;
  private shadow: ShadowGenerator | null = null;
  private stage: TransformNode | null = null;
  private t = 0;
  private revealed = 0; // how many places are revealed (from 3rd upwards)
  private count = 0;
  private look = new Vector3();
  active = false;
  /** place (0 = 1st) revealed -> effects/sounds in main */
  onReveal: (place: number) => void = () => {};

  constructor(scene: Scene) {
    this.scene = scene;
    const cam = new UniversalCamera('ceremony', new Vector3(STAGE.x, STAGE.y + 8, STAGE.z + 24), scene);
    cam.inputs.clear();
    cam.minZ = 0.1;
    cam.maxZ = 800;
    cam.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
    cam.fov = 1.25;
    cam.layerMask = 0x0fffffff; // world only, no first-person viewmodel
    this.camera = cam;
  }

  /** set once the environment (and its shadow generator) exists */
  setShadow(shadow: ShadowGenerator) { this.shadow = shadow; }

  get time() { return this.t; }
  get showResults() { return this.active && this.t >= CEREMONY_RESULTS_AT; }

  start(players: number) {
    this.active = true;
    this.t = 0;
    this.revealed = 0;
    this.count = players;
    if (!this.stage) this.build();
    this.stage!.setEnabled(true);
    this.camera.position.set(STAGE.x + 6, STAGE.y + 9, STAGE.z + 26);
    this.look.set(STAGE.x, STAGE.y + 2, STAGE.z);
  }

  stop() {
    this.active = false;
    this.stage?.setEnabled(false);
  }

  private build() {
    const s = this.scene;
    const root = new TransformNode('ceremonyStage', s);
    const mat = new StandardMaterial('stageMat', s);
    mat.diffuseColor = Color3.White();
    mat.specularColor = new Color3(0.1, 0.1, 0.1);
    const add = (m: Mesh) => { m.material = mat; m.parent = root; m.receiveShadows = true; m.isPickable = false; this.shadow?.addShadowCaster(m, false); return m; };

    // floating island stage with a red carpet
    const base = colorMesh(MeshBuilder.CreateCylinder('stageTop', { height: 0.8, diameter: STAGE.radius * 2, tessellation: 10 }, s), '#f1e6cf');
    base.position.set(STAGE.x, STAGE.y - 0.4, STAGE.z);
    add(base);
    const rock = colorMesh(MeshBuilder.CreateCylinder('stageRock', { height: 4, diameterTop: STAGE.radius * 1.9, diameterBottom: 2, tessellation: 10 }, s), '#8d929c', 0.14);
    rock.position.set(STAGE.x, STAGE.y - 2.8, STAGE.z);
    add(rock);
    const carpet = colorMesh(MeshBuilder.CreateBox('carpet', { width: 2.2, height: 0.04, depth: STAGE.radius }, s), '#d63a4a', 0.02);
    carpet.position.set(STAGE.x, STAGE.y + 0.02, STAGE.z + STAGE.radius / 2);
    add(carpet);

    // podium blocks with big numbers on the front
    const colors = ['#ffd34d', '#c8d0dc', '#d9905a'];
    for (let p = 0; p < 3; p++) {
      const h = PODIUM_HEIGHTS[p];
      const block = colorMesh(MeshBuilder.CreateBox('podium' + p, { width: 2.1, height: h, depth: 2.1 }, s), colors[p], 0.04);
      block.position.set(podiumBlockX(p), STAGE.y + h / 2, STAGE.z);
      add(block);
      const tex = new DynamicTexture('podiumNum' + p, { width: 128, height: 128 }, s, false);
      const ctx = tex.getContext() as CanvasRenderingContext2D;
      ctx.clearRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 100px Fredoka, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(p + 1), 64, 70);
      tex.hasAlpha = true;
      tex.update();
      const nm = new StandardMaterial('podiumNumMat' + p, s);
      nm.diffuseTexture = tex;
      nm.useAlphaFromDiffuseTexture = true;
      nm.emissiveColor = new Color3(0.6, 0.6, 0.6);
      nm.specularColor = Color3.Black();
      const num = MeshBuilder.CreatePlane('podiumNumPlane' + p, { size: Math.min(1.2, h * 0.9) }, s);
      num.material = nm;
      num.position.set(podiumBlockX(p), STAGE.y + h / 2, STAGE.z + 1.06);
      num.rotation.y = Math.PI; // plane faces -Z by default; turn it to the camera
      num.parent = root;
      num.isPickable = false;
    }

    // flag poles and lanterns around the edge
    const flagColors = ['#ff5a5f', '#3fa7ff', '#ffc531', '#4fd67a', '#b06bff', '#ff8a3d'];
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * (0.15 + (i / 5) * 0.7) + Math.PI; // behind the podium, in an arc
      const x = STAGE.x + Math.cos(a) * (STAGE.radius - 0.8), z = STAGE.z + Math.sin(a) * (STAGE.radius - 0.8);
      const pole = colorMesh(MeshBuilder.CreateCylinder('pole', { height: 5, diameter: 0.12, tessellation: 6 }, s), '#f6f4ee');
      pole.position.set(x, STAGE.y + 2.5, z);
      add(pole);
      const flag = colorMesh(MeshBuilder.CreateBox('flag', { width: 1.1, height: 0.65, depth: 0.04 }, s), flagColors[i], 0.03);
      flag.position.set(x + 0.55, STAGE.y + 4.6, z);
      add(flag);
    }
    // a big arch behind the podium
    for (const sx of [-1, 1]) {
      const post = colorMesh(MeshBuilder.CreateBox('archPost', { width: 0.5, height: 5.5, depth: 0.5 }, s), '#ffd34d', 0.05);
      post.position.set(STAGE.x + sx * 4.2, STAGE.y + 2.75, STAGE.z - 2.6);
      add(post);
    }
    const beam = colorMesh(MeshBuilder.CreateBox('archBeam', { width: 9, height: 0.7, depth: 0.6 }, s), '#ffd34d', 0.05);
    beam.position.set(STAGE.x, STAGE.y + 5.6, STAGE.z - 2.6);
    add(beam);
    this.stage = root;
  }

  update(dt: number) {
    if (!this.active) return;
    this.t += dt;
    // reveal 3rd -> 2nd -> 1st (only the places that exist)
    for (let place = 2; place >= 0; place--) {
      const order = 2 - place; // 0 = third
      if (this.revealed === order && this.t >= REVEAL_AT[place]) {
        this.revealed++;
        if (place < this.count) this.onReveal(place);
      }
    }
    // camera: wide establishing shot, then a slow dolly in with a gentle sway
    const t = this.t;
    const dolly = Math.min(1, t / 5);
    const e = dolly * dolly * (3 - 2 * dolly);
    const sway = Math.sin(t * 0.35) * 2.2;
    const want = new Vector3(STAGE.x + 6 * (1 - e) + sway, STAGE.y + 9 - e * 5.6, STAGE.z + 26 - e * 15);
    const cam = this.camera;
    cam.position.set(damp(cam.position.x, want.x, 3, dt), damp(cam.position.y, want.y, 3, dt), damp(cam.position.z, want.z, 3, dt));
    // focus follows the reveal: 3rd (right), 2nd (left), then the winner
    const focusX = this.revealed === 1 ? podiumBlockX(2) * 0.6 : this.revealed === 2 ? podiumBlockX(1) * 0.6 : STAGE.x;
    this.look.x = damp(this.look.x, focusX, 2.5, dt);
    this.look.y = damp(this.look.y, STAGE.y + (this.revealed >= 3 ? 2.6 : 2), 2.5, dt);
    this.look.z = STAGE.z;
    cam.setTarget(this.look);
  }
}
