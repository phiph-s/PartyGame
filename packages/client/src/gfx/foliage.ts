import {
  Color3, Matrix, MaterialPluginBase, Mesh, MeshBuilder, Quaternion, ShaderLanguage, StandardMaterial, Vector3, VertexBuffer, VertexData,
  type AbstractEngine, type Material, type Scene, type SubMesh, type UniformBuffer,
} from '@babylonjs/core';
import { TREE_TRUNK_HEIGHT, TREE_TRUNK_RADIUS, type Level, type TreeProp } from '@party/shared/level.ts';
import { gfxEnv } from './env.ts';
import { ultra } from './quality.ts';

/*
 * High/ultra trees (replacing the plain cones/blobs, same size and the same trunk collider):
 * round trees with branches, clumped crowns and a few thousand fluttering leaf cards (some in
 * blossom), pines with jagged drooping skirts, palms with feathered fronds. Crowns sway in the
 * wind; the sway weight is in the vertex color's alpha.
 */

const hex = (h: string) => Color3.FromHexString(h);
const LEAVES = ultra ? 1100 : 460;

class SwayPlugin extends MaterialPluginBase {
  private flutter: number;
  constructor(material: Material, flutter: number) {
    super(material, 'GfxSway', 210, { GFX_SWAY: false });
    this.flutter = flutter;
    this._enable(true);
  }

  getClassName() { return 'GfxSwayPlugin'; }
  isCompatible() { return true; }
  prepareDefines(defines: Record<string, unknown>) { defines['GFX_SWAY'] = true; }
  getUniforms() { return { ubo: [{ name: 'gfxSway', size: 4, type: 'vec4' }] }; }

  bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh) {
    ubo.updateFloat4('gfxSway', gfxEnv.time, this.flutter, 0, 0);
  }

  getCustomCode(type: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> {
    if (type !== 'vertex') return {};
    const wgsl = language === ShaderLanguage.WGSL;
    const f = wgsl ? 'let' : 'float', v3 = wgsl ? 'let' : 'vec3', vec3 = wgsl ? 'vec3f' : 'vec3';
    const u = wgsl ? 'uniforms.' : '';
    return {
      CUSTOM_VERTEX_UPDATE_WORLDPOS: `
#ifdef VERTEXCOLOR
{
  ${f} w = colorUpdated.a;
  ${v3} p = worldPos.xyz;
  ${f} t = ${u}gfxSway.x;
  ${f} gust = sin(p.x * 0.13 + p.z * 0.07 - t * 1.25) + 0.45 * sin(p.z * 0.21 - p.x * 0.05 - t * 0.8);
  ${v3} sway = ${vec3}(0.045 * sin(t * 1.6 + p.x * 0.4 + p.z * 0.3) + 0.03 * gust, 0.012 * sin(t * 2.3 + p.x), 0.035 * sin(t * 1.4 + p.z * 0.5)) * w;
  ${v3} flutter = ${vec3}(sin(t * 7.0 + p.x * 11.0 + p.y * 7.0), sin(t * 8.3 + p.z * 9.0 + p.x * 5.0), sin(t * 6.1 + p.y * 13.0 + p.z * 3.0)) * (${u}gfxSway.y * w * (0.55 + 0.45 * gust));
  worldPos = ${wgsl ? 'vec4f' : 'vec4'}(p + sway + flutter, 1.0);
}
#endif`,
    };
  }
}

function crownMaterial(scene: Scene, name: 'foliage' | 'leaf', flutter: number) {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.White();
  m.specularColor = Color3.Black();
  m.ambientColor = Color3.White();
  m.maxSimultaneousLights = 8;
  if (name === 'leaf') {
    m.backFaceCulling = false;
    // light through the leaves: their shaded side never turns black
    m.emissiveColor = new Color3(0.07, 0.09, 0.02);
  }
  new SwayPlugin(m, flutter);
  return m;
}

let seed = 1;
function rand() {
  seed = (Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x9e3779b9) | 0;
  return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
}

/** flat-shaded, one color per face, alpha = how much the vertex sways (by height) */
function crownPaint(mesh: Mesh, color: (ny: number, face: number) => Color3, swayFrom: number, swayTo: number) {
  mesh.convertToFlatShadedMesh();
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
  const nrm = mesh.getVerticesData(VertexBuffer.NormalKind)!;
  const n = pos.length / 3;
  const colors = new Float32Array(n * 4);
  for (let f = 0; f < n / 3; f++) {
    const c = color(nrm[f * 9 + 1], f);
    const k = 0.93 + rand() * 0.14;
    for (let v = 0; v < 3; v++) {
      const i = f * 3 + v;
      const sway = Math.min(1, Math.max(0, (pos[i * 3 + 1] - swayFrom) / (swayTo - swayFrom)));
      colors.set([c.r * k, c.g * k, c.b * k, 0.25 + 0.75 * sway], i * 4);
    }
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
  mesh.removeVerticesData(VertexBuffer.UVKind); // merged with custom meshes that have none
  return mesh;
}

/** like environment.paint, for trunks */
function barkPaint(mesh: Mesh, color: Color3) {
  return crownPaint(mesh, () => color, 1e6, 2e6);
}

interface Leaf { x: number; y: number; z: number; nx: number; ny: number; nz: number; size: number; c: Color3 }

interface Out { wood: Mesh[]; crown: Mesh[]; leaves: Leaf[] }

const BARK = hex('#8a5a36'), BARK_DARK = hex('#6e4528');

function cylinder(scene: Scene, height: number, dTop: number, dBot: number, tess: number) {
  return MeshBuilder.CreateCylinder('tree', { height, diameterTop: dTop, diameterBottom: dBot, tessellation: tess }, scene);
}

/** a cylinder from a to b */
function limb(scene: Scene, a: Vector3, b: Vector3, dA: number, dB: number, color: Color3) {
  const d = b.subtract(a), len = d.length();
  const m = cylinder(scene, len, dB, dA, 6);
  const q = new Quaternion();
  Quaternion.FromUnitVectorsToRef(Vector3.Up(), d.scale(1 / len), q);
  m.rotationQuaternion = q;
  m.position = a.add(b).scaleInPlace(0.5);
  m.bakeCurrentTransformIntoVertices();
  return barkPaint(m, color);
}

function scatterLeaves(out: Out, cx: number, cy: number, cz: number, r: number, squash: number, count: number, size: number, colors: Color3[]) {
  for (let i = 0; i < count; i++) {
    // random direction, fewer underneath
    let ny = rand() * 1.7 - 0.7;
    ny = Math.min(1, ny);
    const a = rand() * Math.PI * 2, h = Math.sqrt(Math.max(0, 1 - ny * ny));
    const nx = Math.cos(a) * h, nz = Math.sin(a) * h;
    const rr = r * (0.95 + rand() * 0.2);
    const base = colors[Math.floor(rand() * colors.length)];
    const shade = 0.82 + 0.34 * (ny * 0.5 + 0.5) + rand() * 0.1;
    out.leaves.push({ x: cx + nx * rr, y: cy + ny * rr * squash, z: cz + nz * rr, nx, ny, nz, size: size * (0.7 + rand() * 0.6) * (base.r > base.g ? 0.55 : 1), c: base.scale(shade) }); // petals are small
  }
}

const ROUND_HUES = ['#6fbe45', '#82c94a', '#59ab4c', '#93c741', '#6cc259'].map(hex);
const BLOSSOM = ['#ffc2da', '#ff9fc6', '#fff0f5', '#ffd9e8'].map(hex);

function roundTree(scene: Scene, out: Out, t: TreeProp, index: number) {
  const s = t.scale, h = TREE_TRUNK_HEIGHT * s;
  const base = new Vector3(t.x, t.y - 0.25, t.z), top = new Vector3(t.x, t.y + h + 0.5 * s, t.z);
  out.wood.push(limb(scene, base, top, TREE_TRUNK_RADIUS * 2.2 * s, TREE_TRUNK_RADIUS * 1.2 * s, BARK));
  for (let i = 0; i < 4; i++) { // roots
    const a = t.yaw + (i / 4) * Math.PI * 2 + rand() * 0.5;
    out.wood.push(limb(scene, new Vector3(t.x + Math.cos(a) * 0.48 * s, t.y - 0.18, t.z + Math.sin(a) * 0.48 * s), new Vector3(t.x, t.y + 0.34 * s, t.z), 0.08 * s, 0.24 * s, BARK_DARK));
  }
  const blossom = index % 7 === 3;
  const hue = ROUND_HUES[Math.floor(rand() * ROUND_HUES.length)];
  const cy = t.y + h + 0.95 * s;
  const clumps: [number, number, number, number][] = [[0, 0.05, 0, 0.98]];
  for (let i = 0; i < 5; i++) {
    const a = t.yaw + (i / 5) * Math.PI * 2 + rand() * 0.6;
    const d = (0.7 + rand() * 0.18) * s;
    clumps.push([Math.cos(a) * d, (rand() - 0.42) * 0.55, Math.sin(a) * d, 0.55 + rand() * 0.16]);
  }
  clumps.push([(rand() - 0.5) * 0.4 * s, 0.7, (rand() - 0.5) * 0.4 * s, 0.62]);
  for (const [dx, dy, dz, r] of clumps) {
    const x = t.x + dx, y = cy + dy * s, z = t.z + dz;
    const m = MeshBuilder.CreateIcoSphere('clump', { radius: r * s * 0.93, subdivisions: 2 }, scene);
    m.position.set(x, y, z);
    m.rotation.y = rand() * 6;
    m.scaling.y = 0.85;
    m.bakeCurrentTransformIntoVertices();
    out.crown.push(crownPaint(m, (ny) => hue.scale(0.76 + 0.24 * (ny * 0.5 + 0.5)), cy - 1.4 * s, cy + 1.2 * s));
    const colors = blossom ? [hue, BLOSSOM[0], BLOSSOM[1], BLOSSOM[2], BLOSSOM[3]] : [hue, hue.scale(1.22), Color3.Lerp(hue, hex('#d8e85a'), 0.35)];
    scatterLeaves(out, x, y, z, r * s * 0.95, 0.85, Math.round(LEAVES * r * r / 3.4), 0.135 * s, colors);
  }
  for (const [dx, dy, dz] of clumps.slice(1, 4)) { // branches into the crown
    out.wood.push(limb(scene, new Vector3(t.x, t.y + h * 0.75, t.z), new Vector3(t.x + dx * 0.7, cy + dy * s * 0.6, t.z + dz * 0.7), 0.16 * s, 0.07 * s, BARK));
  }
}

const PINE_HUES = ['#2f7a48', '#3a8a4c', '#2b7350', '#468f46'].map(hex);

/** closed cone with a jagged, drooping rim */
function skirt(scene: Scene, r: number, height: number, points: number, yaw: number) {
  const positions: number[] = [0, height, 0, 0, height * 0.12, 0];
  const n = points * 2;
  for (let i = 0; i < n; i++) {
    const a = yaw + (i / n) * Math.PI * 2;
    const out = i % 2 === 0;
    const rr = r * (out ? 1 + rand() * 0.14 : 0.7);
    positions.push(Math.cos(a) * rr, out ? -height * (0.08 + rand() * 0.08) : height * 0.08, Math.sin(a) * rr);
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = 2 + i, b = 2 + ((i + 1) % n);
    indices.push(0, a, b, 1, b, a);
  }
  const m = new Mesh('skirt', scene);
  const vd = new VertexData();
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  Object.assign(vd, { positions, indices, normals });
  vd.applyToMesh(m);
  return m;
}

function pineTree(scene: Scene, out: Out, t: TreeProp) {
  const s = t.scale, h = TREE_TRUNK_HEIGHT * s;
  out.wood.push(limb(scene, new Vector3(t.x, t.y - 0.25, t.z), new Vector3(t.x, t.y + h + 2.2 * s, t.z), TREE_TRUNK_RADIUS * 2.2 * s, 0.1 * s, BARK_DARK));
  const hue = PINE_HUES[Math.floor(rand() * PINE_HUES.length)];
  const tiers = 5;
  for (let i = 0; i < tiers; i++) {
    const k = i / (tiers - 1);
    const r = (1.55 - 1.0 * k) * s, hh = (1.25 - 0.3 * k) * s;
    const y = t.y + h + (-0.2 + i * 0.58) * s;
    const m = skirt(scene, r, hh, 9 - Math.floor(i / 2), t.yaw + i * 1.3);
    m.position.set(t.x, y, t.z);
    m.bakeCurrentTransformIntoVertices();
    const tone = hue.scale(0.85 + 0.35 * k);
    out.crown.push(crownPaint(m, (ny, face) => (ny < 0 ? tone.scale(0.55) : face % 4 < 2 ? tone : tone.scale(1.16)), t.y + h, t.y + h + 3.4 * s));
    // needle tufts on the rim
    const needles = Math.round((LEAVES / 9) * (1 - 0.5 * k));
    for (let j = 0; j < needles; j++) {
      const a = rand() * Math.PI * 2, d = 0.55 + rand() * 0.45;
      const x = Math.cos(a), z = Math.sin(a);
      out.leaves.push({
        x: t.x + x * r * d, y: y + hh * (1 - d) * 0.92 + 0.02, z: t.z + z * r * d,
        nx: x * 0.6, ny: 0.8, nz: z * 0.6, size: 0.1 * s * (0.7 + rand() * 0.6), c: tone.scale(0.95 + rand() * 0.4),
      });
    }
  }
}

const PALM = ['#4ea65a', '#6dba4a', '#3f9152'].map(hex);

/** feathered frond: leaflets along a drooping spine, both sides (slightly apart, for clean shadows) */
function frond(scene: Scene, length: number, color: Color3) {
  const positions: number[] = [], indices: number[] = [];
  const spine = (t: number) => [0, 0.55 * t - 1.25 * t * t, t] as const;
  const tri = (a: readonly number[], b: readonly number[], c: readonly number[]) => {
    for (const [p, q, r, dy] of [[a, b, c, 0], [a, c, b, -0.025]] as const) {
      const i = positions.length / 3;
      for (const v of [p, q, r]) positions.push(v[0] * length, v[1] * length + dy, v[2] * length);
      indices.push(i, i + 1, i + 2);
    }
  };
  const leaflets = 9;
  for (let k = 0; k < leaflets; k++) {
    const t0 = 0.08 + (k / leaflets) * 0.9, t1 = t0 + 0.9 / leaflets * 0.86;
    const a = spine(t0), b = spine(t1);
    const w = 0.3 * Math.sin(Math.PI * Math.min(0.95, t0 * 0.85 + 0.12));
    for (const side of [-1, 1]) {
      const tip = [side * w, spine(t1 + 0.09)[1] - 0.07, t1 + 0.09];
      if (side < 0) tri(a, tip, b); else tri(a, b, tip);
    }
  }
  const m = new Mesh('frond', scene);
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const vd = new VertexData();
  const colors: number[] = [];
  for (let i = 0; i < positions.length / 3; i++) {
    const along = positions[i * 3 + 2] / length;
    const c = color.scale(0.85 + along * 0.4);
    colors.push(c.r, c.g, c.b, Math.min(1, along * 1.4));
  }
  Object.assign(vd, { positions, indices, normals, colors });
  vd.applyToMesh(m);
  return m;
}

function palmTree(scene: Scene, out: Out, t: TreeProp) {
  const s = t.scale;
  let x = t.x, y = t.y, z = t.z;
  const lx = Math.sin(t.yaw), lz = Math.cos(t.yaw);
  out.wood.push(limb(scene, new Vector3(x, y - 0.25, z), new Vector3(x, y + 0.2, z), TREE_TRUNK_RADIUS * 2.2 * s, 0.34 * s, BARK_DARK));
  for (let i = 0; i < 10; i++) {
    const lean = 0.08 + i * 0.035;
    const a = new Vector3(x, y, z), b = new Vector3(x + lx * lean * 0.43 * s, y + 0.43 * s, z + lz * lean * 0.43 * s);
    // each segment flares at the top, like old leaf scars
    out.wood.push(limb(scene, a, b, (0.3 - i * 0.008) * s, (0.38 - i * 0.008) * s, i % 2 ? hex('#a77b4f') : hex('#93683f')));
    x = b.x; y = b.y; z = b.z;
  }
  for (let i = 0; i < 9; i++) {
    const m = frond(scene, (i % 3 === 0 ? 1.7 : 2.2) * s, PALM[i % PALM.length]);
    m.rotation.set(-(i % 3 === 0 ? 0.45 : 0.05) - rand() * 0.15, t.yaw + (i / 9) * Math.PI * 2 + rand() * 0.3, 0);
    m.position.set(x, y + 0.05, z);
    m.bakeCurrentTransformIntoVertices();
    m.convertToFlatShadedMesh();
    out.crown.push(m);
  }
  for (let i = 0; i < 3; i++) {
    const a = t.yaw + i * 2.1;
    const nut = MeshBuilder.CreateIcoSphere('nut', { radius: 0.17 * s, subdivisions: 2 }, scene);
    nut.position.set(x + Math.cos(a) * 0.2 * s, y - 0.18 * s, z + Math.sin(a) * 0.2 * s);
    nut.bakeCurrentTransformIntoVertices();
    out.wood.push(barkPaint(nut, hex('#6b4a2a')));
  }
}

/** thin instances of one leaf-shaped card */
function leafCloud(scene: Scene, leaves: Leaf[], mat: StandardMaterial) {
  const mesh = new Mesh('leaves', scene);
  const vd = new VertexData();
  vd.positions = [0, 0, -1, -0.55, 0.08, 0, 0, 0, 1, 0.55, 0.08, 0];
  vd.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
  vd.colors = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  vd.indices = [0, 1, 2, 0, 2, 3];
  vd.applyToMesh(mesh);
  const matrices = new Float32Array(leaves.length * 16), colors = new Float32Array(leaves.length * 4);
  const q = new Quaternion(), spin = new Quaternion(), n = new Vector3(), p = new Vector3(), sc = new Vector3(), m = new Matrix();
  const up = Vector3.Up();
  leaves.forEach((l, i) => {
    n.set(l.nx, l.ny + 0.35, l.nz).normalize();
    Quaternion.FromUnitVectorsToRef(up, n, q);
    Quaternion.RotationAxisToRef(up, rand() * 6.28, spin);
    q.multiplyInPlace(spin);
    sc.setAll(l.size);
    p.set(l.x, l.y, l.z);
    Matrix.ComposeToRef(sc, q, p, m);
    m.copyToArray(matrices, i * 16);
    colors.set([l.c.r, l.c.g, l.c.b, 1], i * 4);
  });
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.receiveShadows = true;
  mesh.thinInstanceSetBuffer('matrix', matrices, 16, true);
  mesh.thinInstanceSetBuffer('color', colors, 4, true);
  mesh.thinInstanceRefreshBoundingInfo();
  mesh.freezeWorldMatrix();
  mesh.doNotSyncBoundingInfo = true;
  return mesh;
}

export interface Foliage {
  /** trunks and branches, painted like the other static props */
  wood: Mesh;
  /** swaying crowns (casts shadows) */
  crown: Mesh;
  meshes: Mesh[];
  /** canopy positions, for falling leaves */
  crownsAt: { x: number; y: number; z: number; r: number; color: Color3 }[];
  dispose(): void;
}

export function createFoliage(scene: Scene, level: Level): Foliage | null {
  if (!level.trees.length) return null;
  seed = 1;
  const out: Out = { wood: [], crown: [], leaves: [] };
  const crownsAt: Foliage['crownsAt'] = [];
  let round = 0;
  for (const t of level.trees) {
    if (t.kind === 'palm') palmTree(scene, out, t);
    else if (t.kind === 'pine') pineTree(scene, out, t);
    else {
      const before = out.leaves.length;
      roundTree(scene, out, t, round++);
      crownsAt.push({ x: t.x, y: t.y + (TREE_TRUNK_HEIGHT + 0.7) * t.scale, z: t.z, r: 1.3 * t.scale, color: out.leaves[before + Math.floor((out.leaves.length - before) / 2)].c });
    }
  }
  const wood = Mesh.MergeMeshes(out.wood, true, true)!;
  wood.name = 'trunks';
  const crown = Mesh.MergeMeshes(out.crown, true, true)!;
  crown.name = 'crowns';
  const crownMat = crownMaterial(scene, 'foliage', 0.004);
  const leafMat = crownMaterial(scene, 'leaf', 0.022);
  crown.material = crownMat;
  crown.receiveShadows = true;
  crown.isPickable = false;
  crown.freezeWorldMatrix();
  crown.doNotSyncBoundingInfo = true;
  const leaves = leafCloud(scene, out.leaves, leafMat);
  return {
    wood, crown, crownsAt,
    meshes: [crown, leaves],
    dispose() {
      crown.dispose();
      leaves.dispose();
      crownMat.dispose();
      leafMat.dispose();
    },
  };
}
