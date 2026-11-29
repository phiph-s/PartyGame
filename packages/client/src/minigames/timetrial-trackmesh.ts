import { Color3, Mesh, StandardMaterial, VertexData, type Scene } from '@babylonjs/core';
import { nextIdx, ROAD_HY, roadsAround, trackAt, WALL_H, WALL_T, type Track } from '@party/shared/minigames/timetrial-track.ts';

/*
 * Merged low-poly visuals for a race track (the colliders are invisible boxes): one mesh for the
 * road ribbon + walls + floating rocks + gates (vertex colors, flat shaded), one emissive mesh for
 * the boost arrows. A whole track costs 2 draw calls.
 */

type V3 = [number, number, number];

/** triangle soup with per-face normals and colors */
export class MeshBuf {
  pos: number[] = []; nrm: number[] = []; col: number[] = []; idx: number[] = [];

  /** triangle a, b, c; `out` = rough outward direction (winding + normal are fixed up to face it) */
  tri(a: V3, b: V3, c: V3, rgb: Color3, out?: V3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    if (out && nx * out[0] + ny * out[1] + nz * out[2] < 0) { nx = -nx; ny = -ny; nz = -nz; const t = b; b = c; c = t; }
    // Babylon (left-handed, clockwise front faces): flip the index order for our right-handed cross
    const base = this.pos.length / 3;
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(nx, ny, nz);
      this.col.push(rgb.r, rgb.g, rgb.b, 1);
    }
    this.idx.push(base, base + 2, base + 1);
  }
  /** quad a-b-c-d (in order around the edge) */
  quad(a: V3, b: V3, c: V3, d: V3, rgb: Color3, out?: V3) {
    this.tri(a, b, c, rgb, out);
    this.tri(a, c, d, rgb, out);
  }
  /** box with center, yaw, half extents */
  box(cx: number, cy: number, cz: number, yaw: number, hx: number, hy: number, hz: number, top: Color3, side: Color3 = top) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    const P = (x: number, y: number, z: number): V3 => [cx + x * c + z * s, cy + y, cz - x * s + z * c];
    const D = (x: number, y: number, z: number): V3 => [x * c + z * s, y, -x * s + z * c];
    const p = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz)];
    this.quad(p[4], p[5], p[6], p[7], top, [0, 1, 0]);
    this.quad(p[0], p[1], p[2], p[3], side, [0, -1, 0]);
    this.quad(p[0], p[1], p[5], p[4], side, D(0, 0, -1));
    this.quad(p[3], p[2], p[6], p[7], side, D(0, 0, 1));
    this.quad(p[0], p[3], p[7], p[4], side, D(-1, 0, 0));
    this.quad(p[1], p[2], p[6], p[5], side, D(1, 0, 0));
  }
  build(name: string, scene: Scene): Mesh {
    const m = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = this.pos; vd.normals = this.nrm; vd.colors = this.col; vd.indices = this.idx;
    vd.applyToMesh(m, false);
    m.isPickable = false;
    return m;
  }
}

export interface TrackStyle {
  road: string; road2: string; band: string; under: string;
  curbA: string; curbB: string; wallA: string; wallB: string;
  rock: string; grass: string; pad: string; ramp: string;
  cp: string; banner: string;
}

const hash = (n: number) => { const h = Math.sin(n * 127.1 + 311.7) * 43758.5453; return h - Math.floor(h); };

export interface TrackMeshes { road: Mesh; glow: Mesh; mats: StandardMaterial[]; glowMat: StandardMaterial }

export function buildTrackMeshes(scene: Scene, t: Track, st: TrackStyle, name: string): TrackMeshes {
  const C = (h: string) => Color3.FromHexString(h);
  const road = C(st.road), road2 = C(st.road2), band = C(st.band), under = C(st.under);
  const curbA = C(st.curbA), curbB = C(st.curbB), wallA = C(st.wallA), wallB = C(st.wallB);
  const rock = C(st.rock), rockD = rock.scale(0.8), grass = C(st.grass), padC = C(st.pad).scale(0.45), rampA = C(st.ramp), rampB = C('#2b2b36');
  const cpC = C(st.cp), banner = C(st.banner), white = C('#f4f4f4'), black = C('#22222a');
  const b = new MeshBuf();
  const { pts, w } = t;
  const n = pts.length;
  const segs = t.loop ? n : n - 1;
  const CURB = 0.7;
  // cross-section point at sample i: lateral offset `lat`, vertical offset `up`
  const X = (i: number, lat: number, up = 0): V3 => {
    const p = pts[i];
    return [p.x + Math.cos(p.h) * lat, p.y + up, p.z - Math.sin(p.h) * lat];
  };
  const isRamp = (i: number) => t.jumps.some((j) => pts[i].d >= j.d - 17 && pts[i].d < j.d);
  const onPad = (i: number) => t.boosts.find((p) => pts[i].d + 0.1 >= p.d && pts[i].d < p.d + p.len);
  const H2 = ROAD_HY * 2;

  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    if (!a.road) continue;
    const j = nextIdx(t, i);
    const sideL: V3 = [-Math.cos(a.h), 0, Math.sin(a.h)], sideR: V3 = [Math.cos(a.h), 0, -Math.sin(a.h)];
    const ramp = isRamp(i);
    const pad = onPad(i);
    // top: curb | lane | curb (ramps: warning stripes)
    const lane = ramp ? (i % 2 ? rampA : rampB) : i % 2 ? road : road2;
    const cA = ramp ? rampA : i % 2 ? curbA : curbB;
    const strip = (l0: number, l1: number, col: Color3) => b.quad(X(i, l0), X(i, l1), X(j, l1), X(j, l0), col, [0, 1, 0]);
    strip(-w, -w + CURB, cA);
    if (pad && !ramp) {
      const p0 = pad.lat - pad.hw, p1 = pad.lat + pad.hw;
      if (p0 > -w + CURB) strip(-w + CURB, p0, lane);
      strip(Math.max(-w + CURB, p0), Math.min(w - CURB, p1), padC);
      if (p1 < w - CURB) strip(p1, w - CURB, lane);
    } else strip(-w + CURB, w - CURB, lane);
    strip(w - CURB, w, cA);
    // sides + bottom
    b.quad(X(i, -w), X(j, -w), X(j, -w, -H2), X(i, -w, -H2), band, sideL);
    b.quad(X(i, w), X(j, w), X(j, w, -H2), X(i, w, -H2), band, sideR);
    b.quad(X(i, -w, -H2), X(j, -w, -H2), X(j, w, -H2), X(i, w, -H2), under, [0, -1, 0]);
    // end caps where the road starts/ends (jump gaps, open ends)
    const prev = i > 0 ? i - 1 : t.loop ? segs - 1 : -1;
    const fwd: V3 = [Math.sin(a.h), 0, Math.cos(a.h)];
    if (prev < 0 || !pts[prev].road) b.quad(X(i, -w), X(i, w), X(i, w, -H2), X(i, -w, -H2), band, [-fwd[0], 0, -fwd[2]]);
    if (!pts[j].road || (!t.loop && j === n - 1)) b.quad(X(j, -w), X(j, w), X(j, w, -H2), X(j, -w, -H2), band, fwd);
    // walls
    for (const sgn of [-1, 1]) {
      if (sgn < 0 ? !a.wl : !a.wr) continue;
      const i0 = sgn * w, i1 = sgn * (w + WALL_T);
      const out: V3 = sgn < 0 ? sideL : sideR, inn: V3 = [-out[0], 0, -out[2]];
      const top = i % 2 ? wallA : wallB;
      b.quad(X(i, i0, WALL_H), X(i, i1, WALL_H), X(j, i1, WALL_H), X(j, i0, WALL_H), top, [0, 1, 0]);
      b.quad(X(i, i0, 0), X(j, i0, 0), X(j, i0, WALL_H), X(i, i0, WALL_H), wallA.scale(0.92), inn);
      b.quad(X(i, i1, -H2), X(j, i1, -H2), X(j, i1, WALL_H), X(i, i1, WALL_H), wallA.scale(0.8), out);
      const pw = prev >= 0 ? (sgn < 0 ? pts[prev].wl : pts[prev].wr) && pts[prev].road : false;
      if (!pw) b.quad(X(i, i0, 0), X(i, i1, 0), X(i, i1, WALL_H), X(i, i0, WALL_H), wallA.scale(0.85), [-fwd[0], 0, -fwd[2]]);
      const nw = (sgn < 0 ? pts[j].wl : pts[j].wr) && pts[j].road && (t.loop || j < n - 1);
      if (!nw) b.quad(X(j, i0, 0), X(j, i1, 0), X(j, i1, WALL_H), X(j, i0, WALL_H), wallA.scale(0.85), fwd);
    }
  }

  // floating rocks under the road
  let nextRock = 12;
  for (let i = 0; i < segs; i++) {
    if (!pts[i].road || pts[i].d < nextRock) continue;
    nextRock = pts[i].d + 38 + hash(i) * 20;
    const p = pts[i];
    const r0 = w * 0.75 + hash(i + 1) * 1.5;
    const top = p.y - H2 - 0.05, sides = 6, rot = hash(i + 3) * Math.PI;
    // keep clear of road passing underneath (rock bottom stays above a kart's head there)
    const { below } = roadsAround(t, p.x, p.z, r0 * 1.15 + 1, top, p.d, r0 + 8);
    const depth = Math.min(7 + hash(i + 2) * 6, top - (below + 3.2));
    if (depth < 2.5) continue;
    const ring = (r: number, y: number, k: number): V3 => {
      const a = rot + (k / sides) * Math.PI * 2;
      const rr = r * (0.85 + hash(i * 7 + k) * 0.3);
      return [p.x + Math.cos(a) * rr, y, p.z + Math.sin(a) * rr];
    };
    const tip: V3 = [p.x + (hash(i + 5) - 0.5) * 2, top - depth, p.z + (hash(i + 6) - 0.5) * 2];
    for (let k = 0; k < sides; k++) {
      const a0 = ring(r0, top, k), a1 = ring(r0, top, k + 1);
      const m0 = ring(r0 * 0.7, top - depth * 0.35, k), m1 = ring(r0 * 0.7, top - depth * 0.35, k + 1);
      const ang = rot + ((k + 0.5) / sides) * Math.PI * 2;
      const o: V3 = [Math.cos(ang), 0, Math.sin(ang)];
      b.quad(a0, a1, m1, m0, k % 2 ? grass : grass.scale(0.9), [o[0], 0.3, o[2]]);
      b.tri(m0, m1, tip, k % 2 ? rock : rockD, [o[0], -0.4, o[2]]);
    }
  }

  // gates: start (+ finish on loops), checkpoints, finish
  const gate = (d: number, kind: 'cp' | 'start' | 'finish') => {
    const g = trackAt(t, d);
    const hh = g.h, x = g.x, y = g.y, z = g.z;
    const cx = Math.cos(hh), sz = -Math.sin(hh);
    const postC = kind === 'cp' ? cpC : kind === 'start' ? C('#5ee06a') : white;
    // a road crossing above: lower the gate so it does not poke through it
    const { above } = roadsAround(t, x, z, 1.5, y + 0.5, d, w + 6);
    const gateH = Math.max(2.6, Math.min(5.6, above - y - 0.35));
    for (const s of [-1, 1]) {
      const px = x + cx * s * (w + 0.9), pz = z + sz * s * (w + 0.9);
      b.box(px, y + (gateH - 0.4) / 2, pz, hh, 0.35, (gateH + 0.4) / 2, 0.35, postC, postC.scale(0.85));
    }
    const bannerTop = y + gateH;
    if (kind === 'finish') {
      const cells = 14;
      for (let k = 0; k < cells; k++) {
        const l = -w - 1.2 + ((k + 0.5) / cells) * (2 * w + 2.4);
        for (let row = 0; row < 2; row++) {
          const col = (k + row) % 2 ? white : black;
          b.box(x + cx * l, bannerTop - 0.3 - row * 0.6, z + sz * l, hh, (w + 1.2) / cells, 0.3, 0.2, col);
        }
      }
      // checkered line on the road
      for (let k = 0; k < 10; k++) for (let row = 0; row < 2; row++) {
        const l = -w + ((k + 0.5) / 10) * 2 * w;
        const col = (k + row) % 2 ? white : black;
        const fx = Math.sin(hh), fz = Math.cos(hh);
        b.box(x + cx * l + fx * (row - 0.5) * 1.3, y + 0.02, z + sz * l + fz * (row - 0.5) * 1.3, hh, w / 10, 0.02, 0.65, col);
      }
    } else {
      b.box(x, bannerTop - 0.6, z, hh, w + 1.25, 0.6, 0.25, kind === 'cp' ? banner : C('#5ee06a'), postC.scale(0.8));
    }
  };
  if (t.loop) gate(0, 'finish');
  else { gate(4, 'start'); gate(t.finish, 'finish'); }
  for (const d of t.cps) gate(d, 'cp');

  const mat = new StandardMaterial(name + 'Mat', scene);
  mat.diffuseColor = Color3.White();
  mat.specularColor = new Color3(0.06, 0.06, 0.06);
  mat.backFaceCulling = false;
  const roadMesh = b.build(name + 'Road', scene);
  roadMesh.material = mat;
  roadMesh.receiveShadows = true;
  roadMesh.freezeWorldMatrix();
  roadMesh.alwaysSelectAsActiveMesh = true;

  // boost arrows (emissive, pulsed by the view)
  const g = new MeshBuf();
  const gc = Color3.White();
  for (const p of t.boosts) {
    for (let k = 0; k < 3; k++) {
      const d = p.d + 1.2 + k * ((p.len - 1.4) / 3);
      const tip = trackAt(t, d + 1.1, p.lat), tipY = tip.y + 0.06;
      for (const s of [-1, 1]) {
        const bl = trackAt(t, d - 0.6, p.lat + s * p.hw * 0.75), bi = trackAt(t, d - 0.1, p.lat + s * p.hw * 0.75 - s * 0.6);
        const tipO = trackAt(t, d + 1.1 - 0.55, p.lat);
        g.quad([tip.x, tipY, tip.z], [bl.x, bl.y + 0.06, bl.z], [bi.x, bi.y + 0.06, bi.z], [tipO.x, tipO.y + 0.06, tipO.z], gc, [0, 1, 0]);
      }
    }
  }
  const glowMat = new StandardMaterial(name + 'Glow', scene);
  glowMat.disableLighting = true;
  glowMat.emissiveColor = C(st.pad);
  glowMat.backFaceCulling = false;
  glowMat.zOffset = -2;
  const glow = g.build(name + 'Glow', scene);
  glow.material = glowMat;
  glow.freezeWorldMatrix();
  glow.alwaysSelectAsActiveMesh = true;
  return { road: roadMesh, glow, mats: [mat, glowMat], glowMat };
}
