import {
  Color3, Color4, DefaultRenderingPipeline, DirectionalLight, DynamicTexture, HemisphericLight, ImageProcessingConfiguration,
  Mesh, MeshBuilder, Scene, ShadowGenerator, StandardMaterial, Texture, TransformNode, Vector3, VertexBuffer, VertexData, type Camera,
} from '@babylonjs/core';
import { TREE_TRUNK_HEIGHT, TREE_TRUNK_RADIUS, type Level } from '@party/shared/level.ts';
import { createWater } from './water.ts';
import { BoardView } from './board.ts';

/*
 * Map look: everything static is flat-shaded, vertex-colored and merged into
 * as few meshes as possible (one material each), then frozen. That keeps the
 * whole island at a handful of draw calls.
 */

const hex = (h: string) => Color3.FromHexString(h);
const PALETTE = {
  skyTop: hex('#3d8fe8'),
  skyHorizon: hex('#cfeaff'),
  fog: hex('#bfe0f7'),
  sand: hex('#ead49b'),
  sandWet: hex('#c7b07a'),
  seabed: hex('#7fa59a'),
  grass: hex('#7ccf5a'),
  grassDark: hex('#4f9e48'),
  rock: hex('#8d929c'),
  rockLight: hex('#b9bdc6'),
  wood: hex('#b9824c'),
  woodDark: hex('#8c5a32'),
  stone: hex('#a3a9b2'),
  crate: hex('#cf9452'),
  leaf: hex('#4ea65a'),
  leafDark: hex('#3a8a4c'),
  leafRound: hex('#79c64e'),
  cloud: hex('#ffffff'),
  waterShallow: hex('#3fd6c8'),
  waterDeep: hex('#1d5fa8'),
};

function hash(n: number) {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

/** Flat-shade a mesh and paint per-face color with slight variation. */
function paint(mesh: Mesh, color: Color3 | ((faceY: number, faceNy: number, face: number) => Color3), vary = 0.05) {
  mesh.convertToFlatShadedMesh();
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
  const nrm = mesh.getVerticesData(VertexBuffer.NormalKind)!;
  const n = pos.length / 3;
  const colors = new Float32Array(n * 4);
  for (let f = 0; f < n / 3; f++) {
    const i = f * 3;
    const c = typeof color === 'function' ? color((pos[i * 3 + 1] + pos[i * 3 + 4] + pos[i * 3 + 7]) / 3, nrm[i * 3 + 1], f) : color;
    const k = 1 + (hash(f + n) - 0.5) * 2 * vary;
    for (let v = 0; v < 3; v++) {
      colors.set([c.r * k, c.g * k, c.b * k, 1], (i + v) * 4);
    }
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
  return mesh;
}

function bake(mesh: Mesh, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1) {
  mesh.position.set(x, y, z);
  mesh.rotation.y = yaw;
  mesh.scaling.set(sx, sy, sz);
  mesh.bakeCurrentTransformIntoVertices();
  return mesh;
}

function buildTerrain(scene: Scene, level: Level): Mesh {
  const { positions: p, indices: idx } = level.terrain;
  const tris = idx.length / 3;
  const pos = new Float32Array(tris * 9);
  const nrm = new Float32Array(tris * 9);
  const col = new Float32Array(tris * 12);
  const ind = new Uint32Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    let a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    let ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    let vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    // Babylon front faces: cross(b-a, c-a) points away from the viewer -> want ny < 0
    if (ny > 0) { [b, c] = [c, b]; [ux, uy, uz, vx, vy, vz] = [vx, vy, vz, ux, uy, uz]; nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz);
    nx = -nx / l; ny = -ny / l; nz = -nz / l; // outward (up) normal
    const h = (ay + p[b * 3 + 1] + p[c * 3 + 1]) / 3;

    let color: Color3;
    if (h < -0.6) color = Color3.Lerp(PALETTE.sandWet, PALETTE.seabed, Math.min(1, (-h - 0.6) / 2.5));
    else if (h < 0.15) color = PALETTE.sandWet;
    else if (h < 0.75) color = PALETTE.sand;
    else if (ny < 0.72) color = h > 5 ? PALETTE.rockLight : PALETTE.rock;
    else if (h > 6.8) color = PALETTE.rockLight;
    else color = Color3.Lerp(PALETTE.grass, PALETTE.grassDark, Math.min(1, Math.max(0, (h - 1) / 5)) * 0.9 + hash(t) * 0.1);
    const k = 1 + (hash(t * 1.7) - 0.5) * 0.08;

    const verts = [a, b, c];
    for (let v = 0; v < 3; v++) {
      const s = verts[v], o = t * 3 + v;
      pos[o * 3] = p[s * 3]; pos[o * 3 + 1] = p[s * 3 + 1]; pos[o * 3 + 2] = p[s * 3 + 2];
      nrm[o * 3] = nx; nrm[o * 3 + 1] = ny; nrm[o * 3 + 2] = nz;
      col[o * 4] = color.r * k; col[o * 4 + 1] = color.g * k; col[o * 4 + 2] = color.b * k; col[o * 4 + 3] = 1;
      ind[o] = o;
    }
  }
  const mesh = new Mesh('terrain', scene);
  const vd = new VertexData();
  vd.positions = pos; vd.normals = nrm; vd.colors = col; vd.indices = ind;
  vd.applyToMesh(mesh, false);
  return mesh;
}

function buildProps(scene: Scene, level: Level): Mesh {
  const parts: Mesh[] = [];
  for (const b of level.boxes) {
    const m = MeshBuilder.CreateBox('b', { width: b.hx * 2, height: b.hy * 2, depth: b.hz * 2 }, scene);
    const c = b.kind === 'wood' ? PALETTE.wood : b.kind === 'crate' ? PALETTE.crate : PALETTE.stone;
    parts.push(bake(paint(m, c, 0.08), b.x, b.y, b.z, b.yaw));
    if (b.kind === 'crate') {
      // darker frame band for a bit of detail
      const band = MeshBuilder.CreateBox('band', { width: b.hx * 2.04, height: b.hy * 0.4, depth: b.hz * 2.04 }, scene);
      parts.push(bake(paint(band, PALETTE.woodDark, 0.03), b.x, b.y, b.z, b.yaw));
    }
  }
  for (const t of level.trees) {
    const s = t.scale;
    const trunk = MeshBuilder.CreateCylinder('trunk', { height: TREE_TRUNK_HEIGHT * s + 0.5, diameterTop: TREE_TRUNK_RADIUS * 1.5 * s, diameterBottom: TREE_TRUNK_RADIUS * 2.2 * s, tessellation: 6 }, scene);
    parts.push(bake(paint(trunk, PALETTE.woodDark), t.x, t.y + (TREE_TRUNK_HEIGHT * s) / 2 - 0.25, t.z, t.yaw));
    if (t.kind === 'pine') {
      for (let i = 0; i < 3; i++) {
        const r = (1.5 - i * 0.38) * s;
        const cone = MeshBuilder.CreateCylinder('cone', { height: 1.6 * s, diameterTop: 0, diameterBottom: r * 2, tessellation: 7 }, scene);
        parts.push(bake(paint(cone, i % 2 ? PALETTE.leaf : PALETTE.leafDark, 0.07), t.x, t.y + TREE_TRUNK_HEIGHT * s + (0.4 + i * 0.85) * s, t.z, t.yaw + i));
      }
    } else {
      const blob = MeshBuilder.CreateIcoSphere('blob', { radius: 1.35 * s, subdivisions: 1 }, scene);
      parts.push(bake(paint(blob, PALETTE.leafRound, 0.1), t.x, t.y + TREE_TRUNK_HEIGHT * s + 0.9 * s, t.z, t.yaw, 1, 0.85, 1));
    }
  }
  for (const r of level.rocks) {
    const m = MeshBuilder.CreateIcoSphere('rock', { radius: 1, subdivisions: 1 }, scene);
    parts.push(bake(paint(m, PALETTE.rock, 0.12), r.x, r.y + r.scale * 0.2, r.z, r.yaw, r.scale * 1.3, r.scale * 0.8, r.scale));
  }
  const merged = Mesh.MergeMeshes(parts, true, true)!;
  merged.name = 'props';
  return merged;
}

function buildClouds(scene: Scene): Mesh {
  const parts: Mesh[] = [];
  for (let i = 0; i < 14; i++) {
    const a = hash(i) * Math.PI * 2, d = 60 + hash(i + 50) * 120;
    const cx = Math.cos(a) * d, cz = Math.sin(a) * d, cy = 38 + hash(i + 9) * 18;
    const puffs = 3 + Math.floor(hash(i + 3) * 3);
    for (let j = 0; j < puffs; j++) {
      const m = MeshBuilder.CreateIcoSphere('puff', { radius: 1, subdivisions: 1 }, scene);
      const s = 4 + hash(i * 10 + j) * 4;
      parts.push(bake(paint(m, PALETTE.cloud, 0.04), cx + (j - puffs / 2) * s * 0.9, cy + hash(j + i) * 2, cz + hash(j * 3 + i) * 3, hash(j), s * 1.3, s * 0.7, s));
    }
  }
  const merged = Mesh.MergeMeshes(parts, true, true)!;
  merged.name = 'clouds';
  return merged;
}

function buildSky(scene: Scene) {
  const tex = new DynamicTexture('skyTex', { width: 4, height: 256 }, scene, false);
  const ctx = tex.getContext();
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, PALETTE.skyTop.toHexString());
  g.addColorStop(0.47, PALETTE.skyHorizon.toHexString());
  g.addColorStop(0.53, PALETTE.fog.toHexString());
  g.addColorStop(1, PALETTE.fog.toHexString());
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  tex.update();
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  const mat = new StandardMaterial('skyMat', scene);
  mat.emissiveTexture = tex;
  mat.disableLighting = true;
  mat.fogEnabled = false;
  mat.backFaceCulling = false;
  const sky = MeshBuilder.CreateSphere('sky', { diameter: 1500, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
  sky.material = mat;
  sky.infiniteDistance = true;
  sky.isPickable = false;
  mat.freeze();
}

export function buildEnvironment(scene: Scene, level: Level, cameras: Camera[]) {
  scene.clearColor = Color4.FromColor3(PALETTE.fog, 1);
  scene.ambientColor = new Color3(0.25, 0.28, 0.32);
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = PALETTE.fog;
  scene.fogStart = 70;
  scene.fogEnd = 260;

  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.62;
  hemi.diffuse = hex('#d6ecff');
  hemi.groundColor = hex('#6e6250');
  hemi.specular = Color3.Black();

  const sunDir = new Vector3(-0.45, -1, -0.32).normalize();
  const sun = new DirectionalLight('sun', sunDir, scene);
  sun.position = sunDir.scale(-120);
  sun.intensity = 1.55;
  sun.diffuse = hex('#fff0d2');
  sun.specular = Color3.Black();
  sun.autoCalcShadowZBounds = true;

  const shadow = new ShadowGenerator(2048, sun);
  shadow.usePercentageCloserFiltering = true;
  shadow.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
  shadow.bias = 0.0015;
  shadow.normalBias = 0.03;
  shadow.setDarkness(0.35);

  const staticMat = new StandardMaterial('static', scene);
  staticMat.diffuseColor = Color3.White();
  staticMat.specularColor = Color3.Black();
  staticMat.ambientColor = Color3.White();

  const terrain = buildTerrain(scene, level);
  const props = buildProps(scene, level);
  for (const m of [terrain, props]) {
    m.material = staticMat;
    m.receiveShadows = true;
    m.isPickable = false;
    m.freezeWorldMatrix();
    m.doNotSyncBoundingInfo = true;
    shadow.addShadowCaster(m, false);
  }

  const cloudMat = new StandardMaterial('cloudMat', scene);
  cloudMat.diffuseColor = Color3.White();
  cloudMat.emissiveColor = new Color3(0.55, 0.58, 0.62);
  cloudMat.specularColor = Color3.Black();
  cloudMat.fogEnabled = false;
  const cloudPivot = new TransformNode('cloudPivot', scene);
  const clouds = buildClouds(scene);
  clouds.material = cloudMat;
  clouds.parent = cloudPivot;
  clouds.isPickable = false;
  cloudMat.freeze();

  buildSky(scene);
  const board = new BoardView(scene, level.board, shadow, staticMat);
  staticMat.freeze();

  const water = createWater(scene, {
    sunDir: sunDir.scale(-1),
    shallow: PALETTE.waterShallow,
    deep: PALETTE.waterDeep,
    sky: PALETTE.skyHorizon,
    fog: PALETTE.fog,
    fogStart: scene.fogStart,
    fogEnd: scene.fogEnd,
  });

  // Post: MSAA, ACES, a touch of bloom and contrast, soft vignette.
  const pp = new DefaultRenderingPipeline('pp', true, scene, cameras);
  pp.samples = 4;
  pp.fxaaEnabled = false;
  pp.bloomEnabled = true;
  pp.bloomThreshold = 0.82;
  pp.bloomWeight = 0.28;
  pp.bloomKernel = 48;
  pp.bloomScale = 0.5;
  pp.imageProcessingEnabled = true;
  pp.imageProcessing.toneMappingEnabled = true;
  pp.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  pp.imageProcessing.exposure = 1.25;
  pp.imageProcessing.contrast = 1.12;
  pp.imageProcessing.vignetteEnabled = true;
  pp.imageProcessing.vignetteWeight = 1.2;
  pp.imageProcessing.vignetteColor = new Color4(0.05, 0.1, 0.2, 0);

  return {
    shadow,
    board,
    update(dt: number) {
      water.update(dt);
      cloudPivot.rotation.y += dt * 0.004;
    },
  };
}
