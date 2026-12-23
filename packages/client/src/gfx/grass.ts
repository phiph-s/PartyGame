import {
  Color3, Matrix, MaterialPluginBase, Mesh, Quaternion, ShaderLanguage, StandardMaterial, Vector3, VertexBuffer, VertexData,
  type AbstractEngine, type Camera, type Material, type Scene, type SubMesh, type UniformBuffer,
} from '@babylonjs/core';
import { STALL, stallPose, TILE_RADIUS } from '@party/shared/board.ts';
import type { Level } from '@party/shared/level.ts';
import { gfxEnv } from './env.ts';
import { ultra } from './quality.ts';

/*
 * Grass tufts and flowers on every green patch of a map: terrain triangles painted green and the
 * tops of grass-colored props, so new maps get them for free. Blades are thin instances in square
 * chunks (frustum + distance culled); the vertex shader adds wind gusts, lets players push the
 * blades aside and shrinks them away in the distance.
 */

const CHUNK = 14;
/** full height up to FADE0 m from the camera, gone at FADE1 */
const FADE0 = ultra ? 45 : 28;
const FADE1 = ultra ? 70 : 46;
/** tufts per m² */
const DENSITY = ultra ? 15 : 7;
const TUFT_H = 0.34;
const PUSHERS = 8;

/** xyz = feet of a player, w = radius (0 = unused) */
const pushers = new Float32Array(PUSHERS * 4);

export function setGrassPushers(feet: readonly { x: number; y: number; z: number }[]) {
  pushers.fill(0);
  for (let i = 0; i < Math.min(PUSHERS, feet.length); i++) pushers.set([feet[i].x, feet[i].y, feet[i].z, 0.95], i * 4);
}

export function isGrassColor(r: number, g: number, b: number) {
  return g > r * 1.14 && g > b * 1.25 && g > 0.3;
}

class GrassPlugin extends MaterialPluginBase {
  constructor(material: Material) {
    super(material, 'GfxGrass', 210, { GFX_GRASS: false });
    this._enable(true);
  }

  getClassName() { return 'GfxGrassPlugin'; }
  isCompatible() { return true; }
  prepareDefines(defines: Record<string, unknown>) { defines['GFX_GRASS'] = true; }

  getUniforms() {
    return {
      ubo: [
        { name: 'gfxWind', size: 4, type: 'vec4' },
        { name: 'gfxGrassSun', size: 4, type: 'vec4' },
        { name: 'gfxPush', size: 4, type: 'vec4', arraySize: PUSHERS },
      ],
    };
  }

  bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh) {
    ubo.updateFloat4('gfxWind', gfxEnv.time, FADE0, FADE1, TUFT_H);
    ubo.updateFloat4('gfxGrassSun', gfxEnv.sunDir.x, gfxEnv.sunDir.y, gfxEnv.sunDir.z, 0);
    ubo.updateFloatArray('gfxPush', pushers);
  }

  getCustomCode(type: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> {
    const wgsl = language === ShaderLanguage.WGSL;
    const f = wgsl ? 'let' : 'float', v2 = wgsl ? 'let' : 'vec2', v3 = wgsl ? 'let' : 'vec3', vf = wgsl ? 'var' : 'float';
    const vec2 = wgsl ? 'vec2f' : 'vec2', vec3 = wgsl ? 'vec3f' : 'vec3';
    const u = wgsl ? 'uniforms.' : '';
    const eye = wgsl ? 'scene.vEyePosition.xyz' : 'vEyePosition.xyz';
    const worldPos = 'worldPos', inst = 'finalWorld[3].xyz';
    if (type === 'vertex') {
      return {
        CUSTOM_VERTEX_DEFINITIONS: wgsl ? 'varying vGrassH : f32;' : 'varying float vGrassH;',
        CUSTOM_VERTEX_UPDATE_WORLDPOS: `
{
  ${v3} base = ${inst};
  ${f} h = clamp(positionUpdated.y / ${u}gfxWind.w, 0.0, 1.4);
  ${f} bend = h * h;
  ${f} t = ${u}gfxWind.x;
  // slow gusts rolling over the field + a quick flutter per tuft
  ${f} gust = smoothstep(-0.2, 1.0, sin(base.x * 0.13 + base.z * 0.07 - t * 1.25) + 0.45 * sin(base.z * 0.21 - base.x * 0.05 - t * 0.8));
  ${f} flutter = sin(t * 4.3 + base.x * 2.3 + base.z * 1.7);
  ${v2} sway = ${vec2}(0.83, 0.55) * (0.025 + gust * 0.13 + flutter * 0.018) + ${vec2}(-0.55, 0.83) * flutter * 0.012;
  ${vf} px = sway.x * bend;
  ${vf} pz = sway.y * bend;
  ${vf} py = -gust * 0.035 * bend;
  for (${wgsl ? 'var i = 0' : 'int i = 0'}; i < ${PUSHERS}; i++) {
    ${wgsl ? 'let p = uniforms.gfxPush[i];' : 'vec4 p = gfxPush[i];'}
    if (p.w > 0.0 && abs(p.y - base.y) < 1.2) {
      ${v2} d = ${worldPos}.xz - p.xz;
      ${f} len = max(length(d), 0.001);
      ${f} k = clamp(1.0 - length(base.xz - p.xz) / p.w, 0.0, 1.0);
      px += d.x / len * k * 0.45 * h;
      pz += d.y / len * k * 0.45 * h;
      py -= k * 0.22 * h;
    }
  }
  ${f} fade = 1.0 - smoothstep(${u}gfxWind.y, ${u}gfxWind.z, length(${eye} - base));
  ${v3} moved = ${worldPos}.xyz + ${vec3}(px, py, pz);
  ${worldPos} = ${wgsl ? 'vec4f' : 'vec4'}(base + (moved - base) * fade, 1.0);
  ${wgsl ? 'vertexOutputs.' : ''}vGrassH = h;
}`,
      };
    }
    const inp = wgsl ? 'fragmentInputs.' : '';
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? 'varying vGrassH : f32;' : 'varying float vGrassH;',
      // sunlight shining through the blades when looking towards it
      CUSTOM_FRAGMENT_BEFORE_FOG: `
{
  ${f} back = pow(clamp(dot(-viewDirectionW, ${u}gfxGrassSun.xyz) * 0.5 + 0.5, 0.0, 1.0), 4.0);
  ${f} lit = smoothstep(0.3, 0.7, dot(diffuseBase, ${vec3}(0.333)));
  color = ${wgsl ? 'vec4f' : 'vec4'}(color.rgb + baseColor.rgb * ${vec3}(0.85, 0.8, 0.3) * back * lit * ${inp}vGrassH * 0.55, color.a);
}`,
    };
  }
}

/** material for wind-blown ground plants (instance colors, lit like the ground) */
function plantMaterial(scene: Scene) {
  const m = new StandardMaterial('grassMat', scene);
  m.diffuseColor = Color3.White();
  m.specularColor = Color3.Black();
  m.ambientColor = Color3.White();
  m.backFaceCulling = false;
  m.maxSimultaneousLights = 8;
  new GrassPlugin(m);
  return m;
}

const rand = (() => {
  let s = 12345;
  const next = () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) | 0;
    return ((s ^ (s >>> 13)) >>> 0) / 4294967296;
  };
  return Object.assign(next, { reset() { s = 12345; } });
})();

interface Shape { positions: number[]; normals: number[]; colors: number[]; indices: number[] }

/** a handful of curved, tapering blades fanning out from one point */
function tuftShape(): Shape {
  const s: Shape = { positions: [], normals: [], colors: [], indices: [] };
  const blades = ultra ? 7 : 5;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + rand() * 0.9;
    const r = 0.03 + rand() * 0.1;
    const h = TUFT_H * (0.6 + rand() * 0.55);
    const lean = 0.05 + rand() * 0.14;
    const w = 0.022 + rand() * 0.012;
    const dx = Math.cos(a), dz = Math.sin(a), sx = -dz, sz = dx;
    const base = s.positions.length / 3;
    const ring = (t: number, width: number, shade: number) => {
      const off = r + lean * t * t, y = h * t * (1 - lean * t);
      for (const side of width > 0 ? [-1, 1] : [0]) {
        s.positions.push(dx * off + sx * width * side, y, dz * off + sz * width * side);
        s.normals.push(dx * 0.25, 0.94, dz * 0.25);
        s.colors.push(shade, shade, shade * 0.92, 1);
      }
    };
    ring(0, w, 0.8);
    ring(0.55, w * 0.72, 1.08);
    ring(1, 0, 1.45);
    s.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
  }
  return s;
}

/** stem + five petals + center; vertex colors white for petals (tinted per instance) */
function flowerShape(): Shape {
  const s: Shape = { positions: [], normals: [], colors: [], indices: [] };
  const vert = (x: number, y: number, z: number, c: [number, number, number]) => {
    s.positions.push(x, y, z);
    s.normals.push(0, 1, 0);
    s.colors.push(c[0], c[1], c[2], 1);
    return s.positions.length / 3 - 1;
  };
  const stem: [number, number, number] = [0.25, 0.4, 0.2];
  const top = 0.3;
  s.indices.push(vert(-0.008, 0, 0, stem), vert(0.008, 0, 0, stem), vert(0, top, 0, stem));
  const white: [number, number, number] = [1, 1, 1];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const at = (ang: number, r: number, y: number) => vert(Math.cos(ang) * r, y, Math.sin(ang) * r, white);
    const c = at(a, 0.008, top), l = at(a - 0.55, 0.055, top + 0.012), t = at(a, 0.08, top + 0.022), rr = at(a + 0.55, 0.055, top + 0.012);
    s.indices.push(c, l, t, c, t, rr);
  }
  const eye: [number, number, number] = [1.3, 0.95, 0.15];
  const c = vert(0, top + 0.035, 0, eye);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2, b = ((i + 1) / 6) * Math.PI * 2;
    s.indices.push(c, vert(Math.cos(a) * 0.025, top + 0.018, Math.sin(a) * 0.025, eye), vert(Math.cos(b) * 0.025, top + 0.018, Math.sin(b) * 0.025, eye));
  }
  return s;
}

const FLOWER_COLORS = ['#ffffff', '#ffe04d', '#ff8fb8', '#c79bff', '#ff7a59', '#9fd4ff'].map((h) => Color3.FromHexString(h));

interface Spot { x: number; y: number; z: number; r: number; g: number; b: number; s: number }

/** places where nothing should grow: board tiles and their paths, trunks, rocks, stalls */
function blocker(level: Level) {
  const circles: [number, number, number][] = [];
  const segments: [number, number, number, number][] = [];
  const nodes = level.board.nodes;
  for (const n of nodes) {
    circles.push([n.x, n.z, TILE_RADIUS + 0.22]);
    if (n.type === 'shop') { const st = stallPose(n); circles.push([st.x, st.z, STALL.hx + 0.3]); }
    if (n.type === 'graveyard') circles.push([n.x, n.z, 2.6]);
    for (const id of n.next) segments.push([n.x, n.z, nodes[id].x, nodes[id].z]);
  }
  for (const t of level.trees) circles.push([t.x, t.z, 0.42 * t.scale]);
  for (const r of level.rocks) circles.push([r.x, r.z, r.scale * 1.2]);
  const solids = [
    ...level.boxes.map((b) => ({ x: b.x, z: b.z, lo: b.y - b.hy, hi: b.y + b.hy, hx: b.hx + 0.06, hz: b.hz + 0.06, yaw: b.yaw, round: false, shown: b.visible !== false })),
    ...level.cyls.map((c) => ({ x: c.x, z: c.z, lo: c.y - c.hh, hi: c.y + c.hh, hx: c.r + 0.06, hz: c.r + 0.06, yaw: 0, round: true, shown: c.visible !== false })),
  ].filter((o) => o.shown);
  return (x: number, y: number, z: number) => {
    for (const o of solids) {
      // something standing or lying on this spot (not the surface we grow on)
      if (o.hi < y + 0.03 || o.lo > y + 0.45) continue;
      const dx = x - o.x, dz = z - o.z, c = Math.cos(o.yaw), si = Math.sin(o.yaw);
      if (o.round ? dx * dx + dz * dz < o.hx * o.hx : Math.abs(dx * c - dz * si) < o.hx && Math.abs(dx * si + dz * c) < o.hz) return true;
    }
    for (const [cx, cz, r] of circles) if ((x - cx) ** 2 + (z - cz) ** 2 < r * r) return true;
    for (const [ax, az, bx, bz] of segments) {
      const dx = bx - ax, dz = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if ((x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2 < 0.16) return true;
    }
    return false;
  };
}

function collectSpots(level: Level, terrain: Mesh | null): Spot[] {
  const spots: Spot[] = [];
  const blocked = blocker(level);
  const add = (x: number, y: number, z: number, r: number, g: number, b: number) => {
    const k = 0.9 + rand() * 0.22, warm = rand() < 0.12 ? 0.14 : 0;
    spots.push({ x, y, z, r: r * k + warm, g: g * k + warm * 0.4, b: b * k, s: 0.75 + rand() * 0.5 });
  };
  if (terrain) {
    const pos = terrain.getVerticesData(VertexBuffer.PositionKind)!;
    const nrm = terrain.getVerticesData(VertexBuffer.NormalKind)!;
    const col = terrain.getVerticesData(VertexBuffer.ColorKind)!;
    for (let v = 0; v < pos.length / 3; v += 3) {
      const r = col[v * 4], g = col[v * 4 + 1], b = col[v * 4 + 2];
      if (nrm[v * 3 + 1] < 0.78 || !isGrassColor(r, g, b)) continue;
      const i = v * 3;
      const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
      const ux = pos[i + 3] - ax, uy = pos[i + 4] - ay, uz = pos[i + 5] - az;
      const vx = pos[i + 6] - ax, vy = pos[i + 7] - ay, vz = pos[i + 8] - az;
      const area = Math.abs(uz * vx - ux * vz) / 2;
      let n = area * DENSITY;
      n = Math.floor(n) + (rand() < n % 1 ? 1 : 0);
      for (let k = 0; k < n; k++) {
        let s = rand(), t = rand();
        if (s + t > 1) { s = 1 - s; t = 1 - t; }
        const x = ax + ux * s + vx * t, y = ay + uy * s + vy * t, z = az + uz * s + vz * t;
        if (blocked(x, y, z)) continue;
        add(x, y - 0.02, z, r, g, b);
      }
    }
  }
  // grass-colored floating isles and platforms
  const tops = [
    ...level.boxes.map((b) => ({ p: b, rx: b.hx, rz: b.hz, top: b.y + b.hy, round: false })),
    ...level.cyls.map((c) => ({ p: c, rx: c.rTop ?? c.r, rz: c.rTop ?? c.r, top: c.y + c.hh, round: true })),
  ];
  for (const { p, rx, rz, top, round } of tops) {
    if (p.visible === false || p.collide === false || p.tag) continue;
    const c = Color3.FromHexString(p.color ?? (p.kind === 'grass' ? '#7ccf5a' : '#000000'));
    if (!isGrassColor(c.r, c.g, c.b)) continue;
    const cos = Math.cos(p.yaw ?? 0), sin = Math.sin(p.yaw ?? 0);
    const n = Math.floor((round ? Math.PI * rx * rx : 4 * rx * rz) * DENSITY);
    for (let k = 0; k < n; k++) {
      let lx = (rand() * 2 - 1) * rx, lz = (rand() * 2 - 1) * rz;
      if (round && Math.hypot(lx, lz) > rx * 0.9) continue;
      if (!round) { lx *= 0.96; lz *= 0.96; }
      const x = p.x + lx * cos + lz * sin, z = p.z - lx * sin + lz * cos;
      if (blocked(x, top, z)) continue;
      add(x, top, z, c.r, c.g, c.b);
    }
  }
  return spots;
}

export function createGrass(scene: Scene, level: Level, terrain: Mesh | null) {
  rand.reset();
  const spots = collectSpots(level, terrain);
  const mat = plantMaterial(scene);
  const chunks: { mesh: Mesh; center: Vector3; radius: number }[] = [];
  const up = Vector3.Up(), q = new Quaternion(), p = new Vector3(), s = new Vector3(), m = new Matrix();

  function chunk(shape: Shape, list: Spot[], name: string) {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    Object.assign(vd, shape);
    vd.applyToMesh(mesh);
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    mesh.hasVertexAlpha = false;
    const matrices = new Float32Array(list.length * 16), colors = new Float32Array(list.length * 4);
    const min = new Vector3(Infinity, Infinity, Infinity), max = min.scale(-1);
    list.forEach((sp, i) => {
      Quaternion.RotationAxisToRef(up, rand() * Math.PI * 2, q);
      s.set(sp.s, sp.s * (0.85 + rand() * 0.4), sp.s);
      p.set(sp.x, sp.y, sp.z);
      Matrix.ComposeToRef(s, q, p, m);
      m.copyToArray(matrices, i * 16);
      colors.set([sp.r, sp.g, sp.b, 1], i * 4);
      min.minimizeInPlace(p); max.maximizeInPlace(p);
    });
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, true);
    mesh.thinInstanceSetBuffer('color', colors, 4, true);
    mesh.thinInstanceRefreshBoundingInfo();
    mesh.freezeWorldMatrix();
    mesh.doNotSyncBoundingInfo = true;
    const center = min.add(max).scale(0.5);
    chunks.push({ mesh, center, radius: Vector3.Distance(min, max) / 2 });
  }

  const grid = new Map<string, Spot[]>();
  for (const sp of spots) {
    const key = `${Math.floor(sp.x / CHUNK)},${Math.floor(sp.z / CHUNK)},${Math.floor(sp.y / 30)}`;
    let l = grid.get(key);
    if (!l) grid.set(key, l = []);
    l.push(sp);
  }
  const tuft = tuftShape(), flower = flowerShape();
  for (const list of grid.values()) {
    chunk(tuft, list, 'grass');
    // flowers grow in little patches of one color
    const flowers: Spot[] = [];
    for (let k = 0; k < list.length / 260; k++) {
      const seed = list[Math.floor(rand() * list.length)];
      const c = FLOWER_COLORS[Math.floor(rand() * FLOWER_COLORS.length)];
      for (const near of list) {
        if (Math.abs(near.x - seed.x) < 0.9 && Math.abs(near.z - seed.z) < 0.9 && rand() < 0.22) {
          flowers.push({ x: near.x + rand() * 0.2 - 0.1, y: near.y, z: near.z + rand() * 0.2 - 0.1, r: c.r, g: c.g, b: c.b, s: 0.7 + rand() * 0.6 });
        }
      }
    }
    if (flowers.length) chunk(flower, flowers, 'flowers');
  }

  return {
    /** hide chunks no camera is near */
    update(cameras: readonly Camera[]) {
      for (const c of chunks) {
        const reach = FADE1 + c.radius;
        const near = cameras.some((cam) => Vector3.DistanceSquared(cam.globalPosition, c.center) < reach * reach);
        if (c.mesh.isEnabled() !== near) c.mesh.setEnabled(near);
      }
    },
    dispose() {
      for (const c of chunks) c.mesh.dispose();
      mat.dispose();
    },
  };
}
