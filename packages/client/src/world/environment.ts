import {
  Color3, Color4, DefaultRenderingPipeline, DirectionalLight, DynamicTexture, HemisphericLight, ImageProcessingConfiguration,
  Mesh, MeshBuilder, Scene, StandardMaterial, Texture, TransformNode, Vector3, VertexBuffer, VertexData, type Camera,
} from '@babylonjs/core';
import { TREE_TRUNK_HEIGHT, TREE_TRUNK_RADIUS, type Level } from '@party/shared/level.ts';
import { getMap, type MapDef, type MapEnv } from '@party/shared/maps/index.ts';
import type { GameEvent } from '@party/shared/game.ts';
import { createWater } from './water.ts';
import { createSunShadow } from '../gfx/shadows.ts';
import { gfxEnv } from '../gfx/env.ts';
import { createGrass } from '../gfx/grass.ts';
import { createFoliage, type Foliage } from '../gfx/foliage.ts';
import { createSky } from '../gfx/sky.ts';
import { fancy, ultra } from '../gfx/quality.ts';
import { createAmbientOcclusion } from '../gfx/post.ts';
import { BoardView } from './board.ts';
import { createMapView, type MapView } from './maps/index.ts';

/*
 * Map look: everything static is flat-shaded, vertex-colored and merged into
 * as few meshes as possible (one material each), then frozen. That keeps the
 * whole map at a handful of draw calls.
 *
 * Lights, shadows, sky, water and post-processing live for the whole session; switching maps
 * (`setLevel`) disposes the map meshes/materials and rebuilds them for the new level.
 */

const hex = (h: string) => Color3.FromHexString(h);
const PALETTE = {
  sand: hex('#ead49b'),
  sandWet: hex('#c7b07a'),
  seabed: hex('#7fa59a'),
  grass: hex('#7ccf5a'),
  grassDark: hex('#4f9e48'),
  rock: hex('#8d929c'),
  rockLight: hex('#b9bdc6'),
  woodDark: hex('#8c5a32'),
  leaf: hex('#4ea65a'),
  leafDark: hex('#3a8a4c'),
  leafRound: hex('#79c64e'),
  cloud: hex('#ffffff'),
};
const KIND_COLORS: Record<string, string> = {
  wood: '#b9824c', stone: '#a3a9b2', crate: '#cf9452', brick: '#b5654a', plank: '#c08a55', roof: '#c8453c',
  grass: '#7ccf5a', dark: '#4a3a2e', cloth: '#d63a4a', metal: '#4a4e57', sand: '#ead49b', rock: '#8d929c',
};

/**
 * Fancy levels turn the fill lights down: at full strength every sunlit face clips to the same
 * brightness, so neither face shading nor shadows show.
 */
const LIGHT = fancy
  ? { ambient: 0.85, hemi: 1.25, sun: 0.52, exposure: 1.08 }
  : { ambient: 1, hemi: 1, sun: 1, exposure: 1 };

function hash(n: number) {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

/** 0..1 from a face normal: both triangles of a flat face get the same tint (no diagonal seam) */
export function faceTint(nx: number, ny: number, nz: number) {
  const k = Math.imul(Math.round(nx * 16) + 37, 73856093) ^ Math.imul(Math.round(ny * 16) + 41, 19349663) ^ Math.imul(Math.round(nz * 16) + 43, 83492791);
  return (Math.imul(k ^ (k >>> 13), 1274126177) >>> 0) / 4294967296;
}

/** Flat-shade a mesh and paint per-face color with slight variation. */
export function paint(mesh: Mesh, color: Color3 | ((faceY: number, faceNy: number, face: number) => Color3), vary = 0.05) {
  mesh.convertToFlatShadedMesh();
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
  const nrm = mesh.getVerticesData(VertexBuffer.NormalKind)!;
  const n = pos.length / 3;
  const colors = new Float32Array(n * 4);
  for (let f = 0; f < n / 3; f++) {
    const i = f * 3;
    const c = typeof color === 'function' ? color((pos[i * 3 + 1] + pos[i * 3 + 4] + pos[i * 3 + 7]) / 3, nrm[i * 3 + 1], f) : color;
    const k = 1 + (faceTint(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) - 0.5) * 2 * vary;
    for (let v = 0; v < 3; v++) {
      colors.set([c.r * k, c.g * k, c.b * k, 1], (i + v) * 4);
    }
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
  return mesh;
}

export function bake(mesh: Mesh, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1) {
  mesh.position.set(x, y, z);
  mesh.rotation.y = yaw;
  mesh.scaling.set(sx, sy, sz);
  mesh.bakeCurrentTransformIntoVertices();
  return mesh;
}

function buildTerrain(scene: Scene, level: Level, def: MapDef): Mesh | null {
  if (!level.terrain) return null;
  const env = def.env;
  const grass = env.grass ? hex(env.grass) : PALETTE.grass, grassDark = env.grassDark ? hex(env.grassDark) : PALETTE.grassDark;
  const sand = env.sand ? hex(env.sand) : PALETTE.sand, rock = env.rock ? hex(env.rock) : PALETTE.rock;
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
    const cx = (ax + p[b * 3] + p[c * 3]) / 3, cz = (az + p[b * 3 + 2] + p[c * 3 + 2]) / 3;

    let color: Color3;
    const custom = def.paint?.(cx, cz, h, ny);
    if (custom) color = hex(custom);
    else if (h < -0.6) color = Color3.Lerp(PALETTE.sandWet, PALETTE.seabed, Math.min(1, (-h - 0.6) / 2.5));
    else if (h < 0.15) color = PALETTE.sandWet;
    else if (h < 0.75) color = sand;
    else if (ny < 0.72) color = h > 5 ? PALETTE.rockLight : rock;
    else if (h > 6.8) color = PALETTE.rockLight;
    else color = Color3.Lerp(grass, grassDark, Math.min(1, Math.max(0, (h - 1) / 5)) * 0.9 + hash(t) * 0.1);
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

/** Static props merged into one mesh; tagged props are merged per tag and returned separately. */
function buildProps(scene: Scene, level: Level): { merged: Mesh | null; tagged: Map<string, Mesh> } {
  const parts: Mesh[] = [];
  const byTag = new Map<string, Mesh[]>();
  const put = (m: Mesh, tag?: string) => {
    if (!tag) { parts.push(m); return; }
    let l = byTag.get(tag);
    if (!l) byTag.set(tag, l = []);
    l.push(m);
  };
  for (const b of level.boxes) {
    if (b.visible === false) continue;
    const m = MeshBuilder.CreateBox('b', { width: b.hx * 2, height: b.hy * 2, depth: b.hz * 2 }, scene);
    const c = hex(b.color ?? KIND_COLORS[b.kind] ?? '#a3a9b2');
    put(bake(paint(m, c, b.kind === 'plank' || b.kind === 'wood' ? 0.1 : 0.08), b.x, b.y, b.z, b.yaw), b.tag);
    if (b.kind === 'crate') {
      // darker frame band for a bit of detail
      const band = MeshBuilder.CreateBox('band', { width: b.hx * 2.04, height: b.hy * 0.4, depth: b.hz * 2.04 }, scene);
      put(bake(paint(band, PALETTE.woodDark, 0.03), b.x, b.y, b.z, b.yaw), b.tag);
    }
  }
  for (const c of level.cyls) {
    if (c.visible === false) continue;
    const m = MeshBuilder.CreateCylinder('c', { height: c.hh * 2, diameterBottom: c.r * 2, diameterTop: (c.rTop ?? c.r) * 2, tessellation: c.tess ?? 12 }, scene);
    put(bake(paint(m, hex(c.color ?? KIND_COLORS[c.kind] ?? '#a3a9b2'), 0.07), c.x, c.y, c.z, c.yaw ?? 0), c.tag);
  }
  for (const t of fancy ? [] : level.trees) { // fancy levels: gfx/foliage.ts
    const s = t.scale;
    const trunk = MeshBuilder.CreateCylinder('trunk', { height: TREE_TRUNK_HEIGHT * s + 0.5, diameterTop: TREE_TRUNK_RADIUS * 1.5 * s, diameterBottom: TREE_TRUNK_RADIUS * 2.2 * s, tessellation: 6 }, scene);
    parts.push(bake(paint(trunk, PALETTE.woodDark), t.x, t.y + (TREE_TRUNK_HEIGHT * s) / 2 - 0.25, t.z, t.yaw));
    if (t.kind === 'palm') {
      // leaning segmented trunk + a crown of drooping leaves
      let x = t.x, y = t.y, z = t.z;
      const lx = Math.sin(t.yaw), lz = Math.cos(t.yaw);
      for (let i = 0; i < 5; i++) {
        const seg = MeshBuilder.CreateCylinder('palmSeg', { height: 0.9 * s, diameterTop: 0.26 * s, diameterBottom: 0.34 * s, tessellation: 6 }, scene);
        const lean = 0.08 + i * 0.07;
        seg.rotation.set(lean * lz, 0, -lean * lx);
        parts.push(bake(paint(seg, i % 2 ? hex('#a77b4f') : hex('#8f6640'), 0.05), x + lx * lean * 0.4 * s, y + 0.45 * s, z + lz * lean * 0.4 * s, 0));
        x += lx * lean * 0.85 * s; z += lz * lean * 0.85 * s; y += 0.86 * s;
      }
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + t.yaw;
        const leaf = MeshBuilder.CreateBox('leaf', { width: 0.5 * s, height: 0.06, depth: 1.9 * s }, scene);
        leaf.position.z = 0.9 * s;
        leaf.bakeCurrentTransformIntoVertices();
        leaf.rotation.x = 0.45;
        parts.push(bake(paint(leaf, i % 2 ? PALETTE.leaf : PALETTE.leafRound, 0.08), x, y + 0.1, z, a));
      }
      const nut = MeshBuilder.CreateIcoSphere('nut', { radius: 0.22 * s, subdivisions: 1 }, scene);
      parts.push(bake(paint(nut, hex('#6b4a2a')), x, y - 0.1, z));
    } else if (t.kind === 'pine') {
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
  const merged = parts.length ? Mesh.MergeMeshes(parts, true, true) : null;
  if (merged) merged.name = 'props';
  const tagged = new Map<string, Mesh>();
  for (const [tag, list] of byTag) {
    const m = Mesh.MergeMeshes(list, true, true)!;
    m.name = 'tag:' + tag;
    tagged.set(tag, m);
  }
  return { merged, tagged };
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

function skyTexture(scene: Scene, env: MapEnv) {
  const tex = new DynamicTexture('skyTex', { width: 4, height: 256 }, scene, false);
  const ctx = tex.getContext();
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, env.skyTop);
  g.addColorStop(0.47, env.skyHorizon);
  g.addColorStop(0.53, env.fog);
  g.addColorStop(1, env.fog);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  tex.update();
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

export function buildEnvironment(scene: Scene, initial: Level, cameras: Camera[]) {
  scene.ambientColor = new Color3(0.25, 0.28, 0.32).scaleInPlace(LIGHT.ambient);
  scene.fogMode = Scene.FOGMODE_LINEAR;

  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene);
  hemi.specular = Color3.Black();

  const sun = new DirectionalLight('sun', new Vector3(-0.45, -1, -0.32).normalize(), scene);
  sun.specular = Color3.Black();

  const sunShadow = createSunShadow(scene, sun);
  const shadow = sunShadow.shadow;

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

  const skyMat = new StandardMaterial('skyMat', scene);
  skyMat.disableLighting = true;
  skyMat.fogEnabled = false;
  skyMat.backFaceCulling = false;
  const sky = MeshBuilder.CreateSphere('sky', { diameter: 1500, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
  const gfxSky = fancy ? createSky(scene) : null;
  sky.material = gfxSky?.material ?? skyMat;
  sky.infiniteDistance = true;
  sky.isPickable = false;

  const waterOpts = (level: Level, env: MapEnv) => ({
    sunDir: new Vector3(...env.sunDir).normalize().scale(-1),
    shallow: hex(env.water?.shallow ?? '#3fd6c8'),
    deep: hex(env.water?.deep ?? '#1d5fa8'),
    sky: hex(env.skyHorizon),
    skyTop: hex(env.skyTop),
    sunColor: hex(env.sunColor),
    fog: hex(env.fog),
    fogStart: env.fogStart,
    fogEnd: env.fogEnd,
    ground: level.ground,
  });
  const water = createWater(scene, waterOpts(initial, getMap(initial.mapId).env));

  // ultra: ambient occlusion runs first, the pipeline tonemaps its output
  const ao = ultra ? createAmbientOcclusion(scene, cameras) : null;
  // Post: MSAA, ACES, a touch of bloom and contrast, soft vignette.
  const pp = new DefaultRenderingPipeline('pp', true, scene, cameras);
  pp.samples = 4;
  pp.fxaaEnabled = false;
  pp.bloomEnabled = true;
  // fancy: only the sun and glows bloom (a threshold inside the sky gradient would draw an edge in it)
  pp.bloomThreshold = fancy ? 1.15 : 0.82;
  pp.bloomKernel = 48;
  pp.bloomScale = 0.5;
  pp.imageProcessingEnabled = true;
  pp.imageProcessing.toneMappingEnabled = true;
  pp.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  pp.imageProcessing.vignetteEnabled = true;
  pp.imageProcessing.vignetteWeight = 1.2;

  // ---- per map ----
  let level = initial;
  let staticMat: StandardMaterial;
  let mapMeshes: Mesh[] = [];
  let view: MapView | null = null;
  let board: BoardView | null = null;
  let grass: ReturnType<typeof createGrass> | null = null;
  let foliage: Foliage | null = null;
  let t = 0;

  function applyEnv(env: MapEnv) {
    const fog = hex(env.fog);
    scene.clearColor = Color4.FromColor3(fog, 1);
    scene.fogColor = fog;
    scene.fogStart = env.fogStart;
    scene.fogEnd = env.fogEnd;
    hemi.intensity = env.hemiIntensity * LIGHT.hemi;
    hemi.diffuse = hex(env.hemiSky);
    hemi.groundColor = hex(env.hemiGround);
    const sunDir = new Vector3(...env.sunDir).normalize();
    sun.direction = sunDir;
    sun.position = sunDir.scale(-120);
    sun.intensity = env.sunIntensity * LIGHT.sun;
    sun.diffuse = hex(env.sunColor);
    gfxEnv.sunDir.copyFrom(sunDir).scaleInPlace(-1);
    gfxEnv.sunColor.copyFrom(sun.diffuse);
    gfxEnv.skyTop.copyFrom(hex(env.skyTop));
    gfxEnv.skyHorizon.copyFrom(hex(env.skyHorizon));
    gfxEnv.ground.copyFrom(hex(env.hemiGround));
    if (gfxSky) gfxSky.apply(fog);
    else {
      skyMat.unfreeze();
      skyMat.emissiveTexture?.dispose();
      skyMat.emissiveTexture = skyTexture(scene, env);
      skyMat.freeze();
    }
    clouds.setEnabled(env.clouds);
    water.mesh.setEnabled(!!env.water);
    pp.bloomWeight = env.bloomWeight ?? 0.28;
    pp.imageProcessing.exposure = env.exposure * LIGHT.exposure;
    pp.imageProcessing.contrast = env.contrast;
    const v = hex(env.vignette);
    pp.imageProcessing.vignetteColor = new Color4(v.r, v.g, v.b, 0);
  }

  function setLevel(next: Level) {
    // dispose the previous map
    view?.dispose();
    view = null;
    for (const m of mapMeshes) { shadow.removeShadowCaster(m); m.dispose(); }
    mapMeshes = [];
    grass?.dispose();
    grass = null;
    if (foliage) shadow.removeShadowCaster(foliage.crown);
    foliage?.dispose();
    foliage = null;
    const oldMat = staticMat;

    level = next;
    const def = getMap(level.mapId);
    applyEnv(def.env);
    if (def.env.water) water.configure(waterOpts(level, def.env));

    staticMat = new StandardMaterial('static', scene);
    staticMat.diffuseColor = Color3.White();
    staticMat.specularColor = Color3.Black();
    staticMat.ambientColor = Color3.White();
    staticMat.maxSimultaneousLights = 8; // sun + hemi + map lights (torches)

    const terrain = buildTerrain(scene, level, def);
    const props = buildProps(scene, level);
    const statics = [terrain, props.merged].filter((m): m is Mesh => !!m);
    for (const m of statics) {
      m.material = staticMat;
      m.receiveShadows = true;
      m.isPickable = false;
      m.freezeWorldMatrix();
      m.doNotSyncBoundingInfo = true;
      shadow.addShadowCaster(m, false);
    }
    for (const m of props.tagged.values()) {
      m.material = staticMat;
      m.receiveShadows = true;
      m.isPickable = false;
      shadow.addShadowCaster(m, false);
    }
    mapMeshes = [...statics, ...props.tagged.values()];
    foliage = fancy ? createFoliage(scene, level) : null;
    if (foliage) {
      const { wood, crown } = foliage;
      wood.material = staticMat;
      wood.receiveShadows = true;
      wood.isPickable = false;
      wood.freezeWorldMatrix();
      shadow.addShadowCaster(wood, false);
      shadow.addShadowCaster(crown, false);
      mapMeshes.push(wood);
    }
    if (board) board.setLevel(level, staticMat);
    else board = new BoardView(scene, level, shadow, staticMat);
    view = createMapView({ scene, level, def, shadow, staticMat, tagged: props.tagged, statics });
    if (fancy) grass = createGrass(scene, level, terrain);
    staticMat.freeze();
    oldMat?.dispose();
  }

  setLevel(initial);

  return {
    shadow,
    get board() { return board!; },
    get level() { return level; },
    setLevel,
    /** split-screen: post-processing for a camera created later (seat / overview camera) */
    addCamera(cam: Camera) { ao?.attach(cam); pp.addCamera(cam); },
    /**
     * Post-process targets of `cam` sized to its viewport instead of the whole canvas, so a
     * split-screen view only shades its own pixels. Cheap; call every frame (the pipeline may rebuild).
     */
    fitPostToViewport(cam: Camera) {
      for (const p of cam._postProcesses) if (p && !p.adaptScaleToCurrentViewport) p.adaptScaleToCurrentViewport = true;
    },
    /** closed map gates (from GameView.blocked) */
    setBlocked(blocked: readonly string[]) {
      board!.setBlocked(blocked);
      view?.setBlocked(blocked);
    },
    onEvent(e: GameEvent) { view?.onEvent?.(e); },
    update(dt: number) {
      t += dt;
      gfxEnv.time = t;
      sunShadow.update();
      grass?.update(scene.activeCameras?.length ? scene.activeCameras : [scene.activeCamera!]);
      water.update(dt);
      cloudPivot.rotation.y += dt * 0.004;
      view?.update(dt, t);
    },
  };
}
