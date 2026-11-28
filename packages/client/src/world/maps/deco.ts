import {
  Color3, DynamicTexture, Mesh, MeshBuilder, PointLight, StandardMaterial, Texture, Vector3, VertexBuffer, VertexData, type InstancedMesh, type Scene,
} from '@babylonjs/core';
import type { DecoProp } from '@party/shared/level.ts';
import { bake, paint } from '../environment.ts';
import type { MapView, MapViewCtx } from './index.ts';

/*
 * Generic animated decorations, driven by `level.deco` (map-agnostic):
 * torches (flickering flames + a few real point lights), banners and flags (cloth waving in
 * one updatable mesh), cannon, windmill, stream + waterfall (scrolling water), drifting rocks,
 * bobbing lanterns.
 */

const hex = (h: string) => Color3.FromHexString(h);
const MAX_LIGHTS = 6;
const WIND = { x: 0.8, z: 0.6 };

function hash(n: number) { const s = Math.sin(n * 91.7) * 43758.5453; return s - Math.floor(s); }

function emissiveMat(scene: Scene, name: string, c: string, alpha = 1) {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.emissiveColor = hex(c);
  m.disableLighting = true;
  m.alpha = alpha;
  return m;
}

export function createDeco(ctx: MapViewCtx): Partial<MapView> {
  const { scene, level, shadow, staticMat } = ctx;
  const deco = level.deco;
  const disposables: { dispose(): void }[] = [];
  const updaters: ((dt: number, t: number) => void)[] = [];
  const statics: Mesh[] = [];
  const part = (m: Mesh, c: string, vary = 0.06) => { statics.push(paint(m, hex(c), vary)); return m; };

  // ---------------- torches ----------------
  const torches = deco.filter((d) => d.kind === 'torch' || d.kind === 'torchPost');
  if (torches.length) {
    const flameMat = emissiveMat(scene, 'flameMat', '#ffb347');
    const coreMat = emissiveMat(scene, 'flameCore', '#fff1a8');
    const flame = MeshBuilder.CreateCylinder('flame', { height: 0.5, diameterTop: 0, diameterBottom: 0.3, tessellation: 5 }, scene);
    flame.material = flameMat;
    flame.isPickable = false;
    const core = MeshBuilder.CreateCylinder('flameCore', { height: 0.28, diameterTop: 0, diameterBottom: 0.16, tessellation: 5 }, scene);
    core.material = coreMat;
    core.isPickable = false;
    disposables.push(flame, core, flameMat, coreMat);
    const inst: { f: InstancedMesh; c: InstancedMesh; y: number; ph: number }[] = [];
    const lights: { l: PointLight; base: number; ph: number }[] = [];
    torches.forEach((d, i) => {
      let fy: number;
      if (d.kind === 'torchPost') {
        part(bake(MeshBuilder.CreateCylinder('post', { height: 1.9, diameterTop: 0.1, diameterBottom: 0.16, tessellation: 6 }, scene), d.x, d.y + 0.95, d.z), '#6b4426');
        part(bake(MeshBuilder.CreateCylinder('bowl', { height: 0.22, diameterTop: 0.42, diameterBottom: 0.2, tessellation: 6 }, scene), d.x, d.y + 1.95, d.z), '#4a4e57');
        fy = d.y + 2.28;
      } else {
        const fx = Math.sin(d.yaw ?? 0), fz = Math.cos(d.yaw ?? 0);
        const stick = MeshBuilder.CreateCylinder('stick', { height: 0.6, diameterTop: 0.1, diameterBottom: 0.07, tessellation: 5 }, scene);
        stick.rotation.set(0.35, d.yaw ?? 0, 0);
        part(bake(stick, d.x - fx * 0.08, d.y - 0.25, d.z - fz * 0.08, d.yaw ?? 0), '#6b4426');
        fy = d.y + 0.2;
      }
      const f = flame.createInstance('flameI'); f.position.set(d.x, fy, d.z);
      const c = core.createInstance('coreI'); c.position.set(d.x, fy - 0.07, d.z);
      inst.push({ f, c, y: fy, ph: hash(i) * 10 });
      if (d.tag === 'light' && lights.length < MAX_LIGHTS) {
        const l = new PointLight('torchLight', new Vector3(d.x, fy + 0.3, d.z), scene);
        l.diffuse = hex('#ff9a48');
        l.specular = Color3.Black();
        l.range = 13;
        l.intensity = 1.5;
        l.includedOnlyMeshes = [...ctx.statics, ...ctx.tagged.values()];
        const boardMesh = scene.getMeshByName('board');
        if (boardMesh) l.includedOnlyMeshes.push(boardMesh);
        lights.push({ l, base: 1.5, ph: hash(i + 7) * 10 });
        disposables.push(l);
      }
    });
    updaters.push((_dt, t) => {
      for (const it of inst) {
        const k = 0.85 + Math.sin(t * 13 + it.ph) * 0.1 + Math.sin(t * 23.7 + it.ph * 2) * 0.07;
        it.f.scaling.set(1, k, 1);
        it.f.position.y = it.y + (k - 1) * 0.25;
        it.c.scaling.set(1, k * 1.1, 1);
        it.f.rotation.y = t * 2 + it.ph;
      }
      for (const L of lights) L.l.intensity = L.base * (0.82 + Math.sin(t * 11 + L.ph) * 0.1 + Math.sin(t * 27 + L.ph * 3) * 0.08);
    });
  }

  // ---------------- banners + flags (one cloth mesh) ----------------
  const cloths = deco.filter((d) => d.kind === 'banner' || d.kind === 'flag');
  if (cloths.length) {
    const C = 3, R = 6;
    const per = (C + 1) * (R + 1);
    const pos = new Float32Array(cloths.length * per * 3);
    const col = new Float32Array(cloths.length * per * 4);
    const idx: number[] = [];
    cloths.forEach((d, k) => {
      const base = hex(d.c ?? '#d63a4a'), trim = Color3.Lerp(base, Color3.White(), 0.55);
      for (let j = 0; j <= R; j++) for (let i = 0; i <= C; i++) {
        const v = k * per + j * (C + 1) + i;
        const cc = j === R || (d.kind === 'flag' && i === 0) ? trim : base;
        col.set([cc.r, cc.g, cc.b, 1], v * 4);
        if (i < C && j < R) {
          const a = v, b = v + 1, c = v + C + 1, e = v + C + 2;
          idx.push(a, b, c, b, e, c);
        }
      }
      if (d.kind === 'flag') {
        // pole
        part(bake(MeshBuilder.CreateCylinder('pole', { height: (d.h ?? 1.5) + 0.1, diameter: 0.08, tessellation: 5 }, scene), d.x, d.y - (d.h ?? 1.5) / 2 + 0.05, d.z), '#5b4a3a');
        part(bake(MeshBuilder.CreateIcoSphere('knob', { radius: 0.08, subdivisions: 1 }, scene), d.x, d.y + 0.12, d.z), '#ffc531');
      } else {
        // rod the banner hangs from
        const w = d.s ?? 1.2, yaw = d.yaw ?? 0;
        part(bake(MeshBuilder.CreateBox('rod', { width: w + 0.3, height: 0.07, depth: 0.07 }, scene), d.x, d.y + 0.03, d.z, yaw), '#5b4a3a');
      }
    });
    const mesh = new Mesh('cloth', scene);
    const vd = new VertexData();
    vd.positions = pos; vd.indices = idx; vd.colors = col;
    const nrm = new Float32Array(pos.length);
    vd.normals = nrm;
    vd.applyToMesh(mesh, true);
    const mat = new StandardMaterial('clothMat', scene);
    mat.diffuseColor = Color3.White();
    mat.specularColor = Color3.Black();
    mat.backFaceCulling = false;
    mat.twoSidedLighting = true;
    mat.emissiveColor = new Color3(0.12, 0.1, 0.1);
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    shadow.addShadowCaster(mesh, false);
    disposables.push(mesh, mat);
    const wl = Math.hypot(WIND.x, WIND.z), wx = WIND.x / wl, wz = WIND.z / wl;
    let acc = 0;
    updaters.push((dt, t) => {
      acc += dt;
      if (acc < 1 / 40) return; // cloth at 40 Hz is plenty
      acc = 0;
      cloths.forEach((d, k) => {
        const ph = hash(k) * 6.28;
        for (let j = 0; j <= R; j++) for (let i = 0; i <= C; i++) {
          const o = (k * per + j * (C + 1) + i) * 3;
          const u = i / C, v = j / R;
          if (d.kind === 'banner') {
            const w = d.s ?? 1.2, h = d.h ?? 3, yaw = d.yaw ?? 0;
            const nx = Math.sin(yaw), nz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
            const wave = (Math.sin(t * 2.1 + v * 3.2 + ph) * 0.16 + Math.sin(t * 3.3 + u * 3 + ph) * 0.04) * v;
            const narrow = j === R ? 0.5 : 1; // pointed bottom edge
            pos[o] = d.x + rx * (u - 0.5) * w * narrow + nx * (wave + 0.02);
            pos[o + 1] = d.y - v * h - (j === R && i > 0 && i < C ? 0.25 : 0);
            pos[o + 2] = d.z + rz * (u - 0.5) * w * narrow + nz * (wave + 0.02);
          } else {
            const len = d.s ?? 1, ht = (d.s ?? 1) * 0.62;
            const wave = Math.sin(t * 6 - u * 5 + ph) * 0.14 * u;
            pos[o] = d.x + wx * u * len - wz * wave;
            pos[o + 1] = d.y - v * ht - u * 0.08;
            pos[o + 2] = d.z + wz * u * len + wx * wave;
          }
        }
      });
      VertexData.ComputeNormals(pos, idx, nrm);
      mesh.updateVerticesData(VertexBuffer.PositionKind, pos);
      mesh.updateVerticesData(VertexBuffer.NormalKind, nrm);
    });
  }

  // ---------------- cannon (barrel recoils when fired) ----------------
  const cannons = deco.filter((d) => d.kind === 'cannon');
  const barrels: { m: Mesh; d: DecoProp; recoil: number }[] = [];
  for (const d of cannons) {
    const yaw = d.yaw ?? 0, fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    part(bake(MeshBuilder.CreateBox('carriage', { width: 1.1, height: 0.5, depth: 1.8 }, scene), d.x, d.y + 0.45, d.z, yaw), '#7a4d27');
    for (const s of [-1, 1]) {
      const w = MeshBuilder.CreateCylinder('wheel', { height: 0.16, diameter: 1.05, tessellation: 10 }, scene);
      w.rotation.z = Math.PI / 2;
      w.bakeCurrentTransformIntoVertices();
      part(bake(w, d.x + rx * s * 0.68 - fx * 0.2, d.y + 0.52, d.z + rz * s * 0.68 - fz * 0.2, yaw), '#4a3a2e');
    }
    const barrel = MeshBuilder.CreateCylinder('barrel', { height: 2.5, diameterTop: 0.56, diameterBottom: 0.78, tessellation: 10 }, scene);
    barrel.position.y = 0.9; // pivot at the back end
    barrel.bakeCurrentTransformIntoVertices();
    const ring = MeshBuilder.CreateCylinder('muzzle', { height: 0.18, diameter: 0.7, tessellation: 10 }, scene);
    ring.position.y = 2.1;
    ring.bakeCurrentTransformIntoVertices();
    const ball = MeshBuilder.CreateIcoSphere('cascabel', { radius: 0.28, subdivisions: 1 }, scene);
    ball.position.y = -0.4;
    ball.bakeCurrentTransformIntoVertices();
    const m = Mesh.MergeMeshes([paint(barrel, hex('#3b3f4a'), 0.05), paint(ring, hex('#2b2f38'), 0.03), paint(ball, hex('#2b2f38'), 0.03)], true, true)!;
    m.material = staticMat;
    m.position.set(d.x - fx * 0.25, d.y + 0.85, d.z - fz * 0.25);
    m.rotation.set(Math.PI / 2 - 0.62, yaw, 0);
    shadow.addShadowCaster(m, false);
    disposables.push(m);
    barrels.push({ m, d, recoil: 0 });
  }
  if (barrels.length) updaters.push((dt) => {
    for (const b of barrels) {
      b.recoil = Math.max(0, b.recoil - dt * 1.6);
      const k = Math.sin(Math.min(1, b.recoil) * Math.PI) * 0.45;
      const yaw = b.d.yaw ?? 0;
      b.m.position.set(b.d.x - Math.sin(yaw) * (0.25 + k), b.d.y + 0.85, b.d.z - Math.cos(yaw) * (0.25 + k));
    }
  });

  // ---------------- windmill ----------------
  const mills: { m: Mesh; boost: number }[] = [];
  for (const d of deco.filter((x) => x.kind === 'windmill')) {
    const s = d.s ?? 1;
    const blades: Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const arm = MeshBuilder.CreateBox('arm', { width: 0.14 * s, height: 3.4 * s, depth: 0.1 }, scene);
      arm.position.y = 1.7 * s;
      arm.bakeCurrentTransformIntoVertices();
      const sail = MeshBuilder.CreateBox('sail', { width: 0.9 * s, height: 2.4 * s, depth: 0.05 }, scene);
      sail.position.set(0.5 * s, 2.1 * s, 0);
      sail.bakeCurrentTransformIntoVertices();
      const blade = Mesh.MergeMeshes([paint(arm, hex('#7a4d27')), paint(sail, hex(i % 2 ? '#f6f4ee' : '#ff8fa8'), 0.03)], true, true)!;
      blade.rotation.z = (i / 4) * Math.PI * 2;
      blade.bakeCurrentTransformIntoVertices();
      blades.push(blade);
    }
    const hub = MeshBuilder.CreateCylinder('hub', { height: 0.5, diameter: 0.5, tessellation: 8 }, scene);
    hub.rotation.x = Math.PI / 2;
    hub.bakeCurrentTransformIntoVertices();
    blades.push(paint(hub, hex('#5b4a3a')));
    const m = Mesh.MergeMeshes(blades, true, true)!;
    m.material = staticMat;
    m.position.set(d.x, d.y, d.z);
    m.rotation.y = d.yaw ?? 0;
    shadow.addShadowCaster(m, false);
    disposables.push(m);
    mills.push({ m, boost: 0 });
  }
  if (mills.length) updaters.push((dt) => {
    for (const w of mills) { w.boost = Math.max(0, w.boost - dt * 0.25); w.m.rotation.z += dt * (0.7 + w.boost * 5); }
  });

  // ---------------- water: stream + waterfall ----------------
  const flows = deco.filter((d) => d.kind === 'stream' || d.kind === 'waterfall');
  if (flows.length) {
    const flowTex = () => {
      const tex = new DynamicTexture('flowTex', { width: 64, height: 256 }, scene, true);
      const g = tex.getContext() as CanvasRenderingContext2D;
      g.fillStyle = '#4fc3ee'; g.fillRect(0, 0, 64, 256);
      for (let i = 0; i < 70; i++) {
        g.fillStyle = hash(i) > 0.55 ? 'rgba(255,255,255,0.85)' : 'rgba(30,120,200,0.5)';
        g.fillRect(Math.floor(hash(i + 3) * 64), Math.floor(hash(i + 9) * 256), 2 + Math.floor(hash(i + 5) * 5), 10 + hash(i + 1) * 40);
      }
      tex.update();
      tex.wrapU = Texture.WRAP_ADDRESSMODE; tex.wrapV = Texture.WRAP_ADDRESSMODE;
      return tex;
    };
    const mk = (name: string, speed: number, alpha: number) => {
      const t = flowTex();
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = Color3.Black(); m.specularColor = Color3.Black();
      m.emissiveTexture = t; m.opacityTexture = null; m.alpha = alpha;
      m.disableLighting = true; m.backFaceCulling = false;
      disposables.push(m, t);
      updaters.push((dt) => { t.vOffset -= dt * speed; });
      return { m, t };
    };
    const fall = mk('fallMat', 1.6, 0.82), fall2 = mk('fallMat2', 2.4, 0.5), stream = mk('streamMat', 0.5, 0.9);
    for (const d of flows) {
      const yaw = d.yaw ?? 0, fx = Math.sin(yaw), fz = Math.cos(yaw), w = d.s ?? 2, h = d.h ?? 10;
      if (d.kind === 'stream') {
        const m = MeshBuilder.CreateGround('stream', { width: w, height: h }, scene);
        m.position.set(d.x + fx * h / 2, d.y + 0.02, d.z + fz * h / 2);
        m.rotation.y = yaw;
        m.material = stream.m;
        m.isPickable = false;
        stream.t.vScale = h / 4;
        disposables.push(m);
      } else {
        for (const [mat, off, ww] of [[fall.m, 0.05, w], [fall2.m, 0.25, w * 0.8]] as const) {
          const m = MeshBuilder.CreatePlane('fall', { width: ww, height: h }, scene);
          m.position.set(d.x + fx * off, d.y - h / 2, d.z + fz * off);
          m.rotation.y = yaw;
          m.material = mat;
          m.isPickable = false;
          disposables.push(m);
        }
        fall.t.vScale = h / 6; fall2.t.vScale = h / 5;
        // lip where the water bends over the edge
        const lip = MeshBuilder.CreateCylinder('lip', { height: w, diameter: 0.5, tessellation: 8 }, scene);
        lip.rotation.set(0, yaw, Math.PI / 2);
        lip.position.set(d.x - fx * 0.1, d.y - 0.1, d.z - fz * 0.1);
        lip.material = stream.m;
        disposables.push(lip);
        // mist puffs at the bottom
        const mistMat = emissiveMat(scene, 'mist', '#ffffff', 0.55);
        disposables.push(mistMat);
        const puffs: Mesh[] = [];
        for (let i = 0; i < 6; i++) {
          const p = MeshBuilder.CreateIcoSphere('mist', { radius: 1, subdivisions: 1 }, scene);
          p.material = mistMat;
          p.position.set(d.x + fx * (1 + hash(i) * 2) + Math.cos(yaw) * (hash(i + 4) - 0.5) * w * 1.6, d.y - h + 1, d.z + fz * (1 + hash(i) * 2));
          puffs.push(p);
          disposables.push(p);
        }
        updaters.push((_dt, t) => puffs.forEach((p, i) => p.scaling.setAll(1.1 + Math.sin(t * 1.7 + i * 1.3) * 0.35 + i * 0.12)));
      }
    }
  }

  // ---------------- drifting rocks ----------------
  const rocks = deco.filter((d) => d.kind === 'floatRock');
  if (rocks.length) {
    const top = MeshBuilder.CreateCylinder('frTop', { height: 0.5, diameter: 2, tessellation: 7 }, scene);
    top.position.y = 0.25; top.bakeCurrentTransformIntoVertices();
    const bottom = MeshBuilder.CreateCylinder('frBot', { height: 1.8, diameterTop: 1.9, diameterBottom: 0.3, tessellation: 7 }, scene);
    bottom.position.y = -0.9; bottom.bakeCurrentTransformIntoVertices();
    const src = Mesh.MergeMeshes([paint(top, hex('#86d65e'), 0.08), paint(bottom, hex('#8d8a94'), 0.12)], true, true)!;
    src.material = staticMat;
    src.isPickable = false;
    src.setEnabled(false);
    disposables.push(src);
    const inst = rocks.map((d, i) => {
      const m = src.createInstance('rockI');
      m.scaling.setAll(d.s ?? 1);
      m.rotation.y = d.yaw ?? 0;
      m.setEnabled(true);
      shadow.addShadowCaster(m, false);
      return { m, d, ph: hash(i) * 6.28 };
    });
    updaters.push((_dt, t) => {
      for (const r of inst) {
        r.m.position.set(r.d.x + Math.sin(t * 0.05 + r.ph) * 3, r.d.y + Math.sin(t * 0.6 + r.ph) * 0.6, r.d.z + Math.cos(t * 0.04 + r.ph) * 3);
        r.m.rotation.y = (r.d.yaw ?? 0) + t * 0.05;
      }
    });
  }

  // ---------------- lanterns on posts ----------------
  const lanterns = deco.filter((d) => d.kind === 'balloon');
  if (lanterns.length) {
    const srcs = new Map<string, Mesh>();
    const inst: { m: InstancedMesh; d: DecoProp; ph: number }[] = [];
    lanterns.forEach((d, i) => {
      part(bake(MeshBuilder.CreateCylinder('lpost', { height: 2.1, diameter: 0.1, tessellation: 5 }, scene), d.x, d.y + 1.05, d.z), '#6b4426');
      part(bake(MeshBuilder.CreateBox('larm', { width: 0.7, height: 0.06, depth: 0.06 }, scene), d.x + 0.3, d.y + 2.05, d.z), '#6b4426');
      const c = d.c ?? '#ffd34d';
      let src = srcs.get(c);
      if (!src) {
        src = MeshBuilder.CreateCylinder('lantern', { height: 0.5, diameterTop: 0.25, diameterBottom: 0.36, tessellation: 6 }, scene);
        const m = emissiveMat(scene, 'lanternMat', c);
        m.emissiveColor = hex(c).scale(0.9);
        src.material = m;
        src.setEnabled(false);
        srcs.set(c, src);
        disposables.push(src, m);
      }
      const m = src.createInstance('lanternI');
      m.setEnabled(true);
      inst.push({ m, d, ph: hash(i) * 6 });
    });
    updaters.push((_dt, t) => {
      for (const l of inst) {
        l.m.position.set(l.d.x + 0.6, l.d.y + 1.72 + Math.sin(t * 1.4 + l.ph) * 0.04, l.d.z);
        l.m.rotation.z = Math.sin(t * 1.1 + l.ph) * 0.12;
      }
    });
  }

  // merged static parts of all decorations
  if (statics.length) {
    const m = Mesh.MergeMeshes(statics, true, true)!;
    m.name = 'decoStatic';
    m.material = staticMat;
    m.receiveShadows = true;
    m.isPickable = false;
    m.freezeWorldMatrix();
    shadow.addShadowCaster(m, false);
    disposables.push(m);
  }

  return {
    update(dt, t) { for (const u of updaters) u(dt, t); },
    onEvent(e) {
      if (e.k !== 'mapFx') return;
      if (e.fx === 'cannon') for (const b of barrels) b.recoil = 1;
      if (e.fx === 'wind') for (const w of mills) w.boost = 1;
    },
    dispose() {
      for (const d of disposables) { if (d instanceof Mesh) shadow.removeShadowCaster(d); d.dispose(); }
    },
  };
}
