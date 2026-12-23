import {
  CreateBoxVertexData, CreateCylinderVertexData, CreateIcoSphereVertexData, CreateTorusVertexData, Matrix, Mesh, Quaternion,
  Vector3, VertexData, type Scene,
} from '@babylonjs/core';
import { AVATAR_COLORS, type AvatarLook } from '@party/shared/avatar.ts';

/*
 * The player figure's geometry, built from code: low-poly primitives with vertex colors, merged per
 * moving part (torso, back item, head, hands, propeller). Feet at y = 0 (torso space), head space is
 * centered on the head; +Z is the front. Used by the in-game figure, the editor preview and corpses.
 */

export const HEAD_Y = 1.28;
export const HAND_X = 0.52;
export const HAND_Y = 0.55;

type V3 = readonly [number, number, number];

const WHITE = '#f4f2ec', BLACK = '#20222b', DARK = '#3a3f4d', SILVER = '#c6cfdb', STEEL = '#8d99ab', GOLD = '#ffc93a';
const RED = '#e0383e', PINK = '#ff93ad', IVORY = '#f1e6c8', BROWN_D = '#5d3b23', DENIM = '#41639f';

function mix(a: string, b: string, k: number): string {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  const c = (s: number) => Math.round(((x >> s) & 255) * (1 - k) + ((y >> s) & 255) * k);
  return '#' + ((1 << 24) | (c(16) << 16) | (c(8) << 8) | c(0)).toString(16).slice(1);
}
const shade = (hex: string, k: number) => mix(hex, '#10121c', 1 - k);
const tint = (hex: string, k: number) => mix(hex, '#ffffff', k);
const luma = (hex: string) => {
  const x = parseInt(hex.slice(1), 16);
  return (((x >> 16) & 255) * 0.3 + ((x >> 8) & 255) * 0.59 + (x & 255) * 0.11) / 255;
};

interface Xf { p?: V3; r?: V3; s?: V3 | number }

/** Collects colored triangles for one mesh. */
class Geo {
  private pos: number[] = [];
  private col: number[] = [];
  /** highest vertex (for the name tag above tall hats) */
  top = 0;

  private tri(a: Vector3, b: Vector3, c: Vector3, rgb: readonly number[]) {
    for (const v of [a, b, c]) {
      this.pos.push(v.x, v.y, v.z);
      this.col.push(rgb[0], rgb[1], rgb[2], 1);
      if (v.y > this.top) this.top = v.y;
    }
  }

  private static rgb(hex: string) {
    const x = parseInt(hex.slice(1), 16);
    return [((x >> 16) & 255) / 255, ((x >> 8) & 255) / 255, (x & 255) / 255];
  }

  private static matrix(t: Xf) {
    const s = typeof t.s === 'number' ? [t.s, t.s, t.s] : t.s ?? [1, 1, 1];
    const r = t.r ?? [0, 0, 0], p = t.p ?? [0, 0, 0];
    return Matrix.Compose(new Vector3(s[0], s[1], s[2]), Quaternion.FromEulerAngles(r[0], r[1], r[2]), new Vector3(p[0], p[1], p[2]));
  }

  add(vd: VertexData, color: string, t: Xf = {}) {
    const m = Geo.matrix(t), rgb = Geo.rgb(color), ix = vd.indices!, p = vd.positions!;
    const at = (i: number) => Vector3.TransformCoordinates(new Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]), m);
    for (let i = 0; i < ix.length; i += 3) this.tri(at(ix[i]), at(ix[i + 1]), at(ix[i + 2]), rgb);
    return this;
  }

  box(color: string, w: number, h: number, d: number, t: Xf = {}) { return this.add(CreateBoxVertexData({ width: w, height: h, depth: d }), color, t); }
  ico(color: string, radius: number, t: Xf = {}, subdivisions = 1) { return this.add(CreateIcoSphereVertexData({ radius, subdivisions, flat: true }), color, t); }
  cyl(color: string, top: number, bottom: number, height: number, tess: number, t: Xf = {}) {
    return this.add(CreateCylinderVertexData({ diameterTop: top, diameterBottom: bottom, height, tessellation: tess }), color, t);
  }
  torus(color: string, diameter: number, thickness: number, tess: number, t: Xf = {}) {
    return this.add(CreateTorusVertexData({ diameter, thickness, tessellation: tess }), color, t);
  }

  /** triangle wound so that its front faces away from `inside` */
  face(color: string, a: Vector3, b: Vector3, c: Vector3, inside: Vector3) {
    const n = Vector3.Cross(b.subtract(a), c.subtract(a));
    const out = a.add(b).add(c).scaleInPlace(1 / 3).subtractInPlace(inside);
    if (Vector3.Dot(n, out) > 0) this.tri(a, c, b, Geo.rgb(color));
    else this.tri(a, b, c, Geo.rgb(color));
    return this;
  }

  /**
   * Surface of revolution through `rings` [y, radius, center x, center z], closed at both ends.
   * Segment 0 faces the front, tess/2 the back; `color` may vary per band and segment.
   */
  lathe(rings: readonly (readonly [number, number, number?, number?])[], tess: number, color: string | ((band: number, seg: number) => string), zScale = 1, t: Xf = {}) {
    const m = Geo.matrix(t);
    const center = (i: number) => Vector3.TransformCoordinates(new Vector3(rings[i][2] ?? 0, rings[i][0], rings[i][3] ?? 0), m);
    const pt = (i: number, k: number) => {
      const [y, r, cx = 0, cz = 0] = rings[i], a = ((k - 0.5) / tess) * Math.PI * 2;
      return Vector3.TransformCoordinates(new Vector3(cx + Math.sin(a) * r, y, cz + Math.cos(a) * r * zScale), m);
    };
    const col = typeof color === 'string' ? () => color : color;
    for (let i = 0; i + 1 < rings.length; i++) {
      const inside = center(i).add(center(i + 1)).scaleInPlace(0.5);
      for (let k = 0; k < tess; k++) {
        const c = col(i, k);
        if (rings[i][1] > 0) this.face(c, pt(i, k), pt(i, k + 1), pt(i + 1, k + 1), inside);
        if (rings[i + 1][1] > 0) this.face(c, pt(i, k), pt(i + 1, k + 1), pt(i + 1, k), inside);
      }
    }
    for (const [i, j] of [[0, 1], [rings.length - 1, rings.length - 2]]) {
      if (rings[i][1] <= 0) continue;
      for (let k = 0; k < tess; k++) this.face(col(j < i ? j : i, k), center(i), pt(i, k), pt(i, k + 1), center(j));
    }
    return this;
  }

  /** tapered tube through `points` with a radius per point */
  tube(color: string, points: readonly V3[], radii: readonly number[] | number, tess = 5) {
    const pts = points.map((p) => new Vector3(p[0], p[1], p[2]));
    const rad = (i: number) => (typeof radii === 'number' ? radii : radii[i]);
    const rings = pts.map((p, i) => {
      const dir = pts[Math.min(i + 1, pts.length - 1)].subtract(pts[Math.max(i - 1, 0)]).normalize();
      const u = Vector3.Cross(dir, Math.abs(dir.y) > 0.9 ? Vector3.Right() : Vector3.Up()).normalize();
      const v = Vector3.Cross(dir, u);
      return Array.from({ length: tess }, (_, k) => {
        const a = (k / tess) * Math.PI * 2;
        return p.add(u.scale(Math.cos(a) * rad(i))).addInPlace(v.scale(Math.sin(a) * rad(i)));
      });
    });
    for (let i = 0; i + 1 < pts.length; i++) {
      const inside = pts[i].add(pts[i + 1]).scaleInPlace(0.5);
      for (let k = 0; k < tess; k++) {
        const j = (k + 1) % tess;
        this.face(color, rings[i][k], rings[i][j], rings[i + 1][j], inside);
        this.face(color, rings[i][k], rings[i + 1][j], rings[i + 1][k], inside);
      }
    }
    for (const [i, j] of [[0, 1], [pts.length - 1, pts.length - 2]]) {
      for (let k = 0; k < tess; k++) this.face(color, pts[i], rings[i][k], rings[i][(k + 1) % tess], pts[j]);
    }
    return this;
  }

  /** flat convex-or-star outline in the XY plane (facing +Z), extruded to `depth` */
  plate(color: string, outline: readonly (readonly [number, number])[], depth: number, t: Xf = {}) {
    const m = Geo.matrix(t);
    const v = (x: number, y: number, z: number) => Vector3.TransformCoordinates(new Vector3(x, y, z), m);
    const cx = outline.reduce((a, p) => a + p[0], 0) / outline.length, cy = outline.reduce((a, p) => a + p[1], 0) / outline.length;
    const h = depth / 2, mid = v(cx, cy, 0);
    outline.forEach(([x, y], i) => {
      const [x2, y2] = outline[(i + 1) % outline.length];
      this.face(color, v(cx, cy, h), v(x, y, h), v(x2, y2, h), mid);
      this.face(color, v(cx, cy, -h), v(x, y, -h), v(x2, y2, -h), mid);
      this.face(color, v(x, y, h), v(x2, y2, h), v(x2, y2, -h), mid);
      this.face(color, v(x, y, h), v(x2, y2, -h), v(x, y, -h), mid);
    });
    return this;
  }

  get empty() { return this.pos.length === 0; }

  mesh(name: string, scene: Scene): Mesh {
    const vd = new VertexData();
    const indices = Array.from({ length: this.pos.length / 3 }, (_, i) => i);
    const normals: number[] = [];
    VertexData.ComputeNormals(this.pos, indices, normals);
    vd.positions = this.pos;
    vd.normals = normals;
    vd.colors = this.col;
    vd.indices = indices;
    const mesh = new Mesh(name, scene);
    vd.applyToMesh(mesh, true); // updatable: the figure greys out when it dies
    mesh.isPickable = false;
    return mesh;
  }
}

const star = (outer: number, inner: number, points = 5): [number, number][] =>
  Array.from({ length: points * 2 }, (_, i) => {
    const a = (i / (points * 2)) * Math.PI * 2, r = i % 2 ? inner : outer;
    return [Math.sin(a) * r, Math.cos(a) * r];
  });

// ---------------------------------------------------------------- torso

/** the classic body: a squashed icosphere */
const eggBody = (g: Geo, color: string) => g.ico(color, 0.42, { p: [0, 0.55, 0], s: [1, 1.12, 0.92] });
/** rounded body profile for outfits with bands (same silhouette as the egg) */
const PROFILE: [number, number][] = [[0.13, 0.17], [0.24, 0.31], [0.38, 0.385], [0.52, 0.405], [0.66, 0.39], [0.8, 0.33], [0.9, 0.24], [0.97, 0.12]];
const Z = 0.9;
/** front surface of the outfit profile at height y */
function frontZ(y: number, profile = PROFILE, z = Z) {
  let i = 0;
  while (i + 2 < profile.length && profile[i + 1][0] < y) i++;
  const [y0, r0] = profile[i], [y1, r1] = profile[i + 1];
  const k = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)));
  return (r0 + (r1 - r0) * k) * Math.cos(Math.PI / 10) * z;
}

const TOPS: Record<string, (g: Geo, c: string, trim: string) => void> = {
  classic: (g, c) => { eggBody(g, c); },
  stripes: (g, c, trim) => {
    const rings: [number, number][] = [[0.13, 0.17], [0.24, 0.31], [0.34, 0.367], [0.43, 0.395], [0.52, 0.405], [0.61, 0.397], [0.7, 0.376], [0.8, 0.33], [0.9, 0.24], [0.97, 0.12]];
    g.lathe(rings, 10, (band) => (band === 2 || band === 4 || band === 6 ? trim : c), Z);
    g.torus(trim, 0.27, 0.05, 10, { p: [0, 0.955, 0] });
  },
  jersey: (g, c, trim) => {
    g.lathe(PROFILE, 10, (band, seg) => (band < 2 ? DARK : seg === 3 || seg === 7 ? trim : c), Z);
    g.torus(trim, 0.28, 0.06, 10, { p: [0, 0.95, 0] });
    g.lathe([[0.345, 0.379], [0.395, 0.392]], 10, trim, Z);
    // "7" on the chest and on the back
    for (const side of [1, -1]) {
      const z = side * (frontZ(0.6) + 0.012);
      g.box(trim, 0.22, 0.062, 0.02, { p: [0, 0.73, side * (frontZ(0.73) + 0.014)] });
      g.tube(trim, [[side * 0.075, 0.72, z], [side * 0.018, 0.6, z + side * 0.012], [side * -0.025, 0.45, z]], 0.037, 4);
    }
  },
  hoodie: (g, c) => {
    const d = shade(c, 0.76);
    eggBody(g, c);
    g.ico(d, 0.25, { p: [0, 0.9, -0.24], s: [1.2, 0.85, 0.82] });
    g.torus(d, 0.33, 0.085, 10, { p: [0, 0.945, -0.015], r: [0.12, 0, 0] });
    g.plate(d, [[-0.22, -0.09], [0.22, -0.09], [0.14, 0.09], [-0.14, 0.09]], 0.05, { p: [0, 0.37, 0.335], r: [0.18, 0, 0] });
    for (const s of [-1, 1]) {
      g.tube(WHITE, [[s * 0.07, 0.92, 0.19], [s * 0.085, 0.82, 0.31], [s * 0.09, 0.66, 0.385]], 0.016, 4);
      g.ico(WHITE, 0.03, { p: [s * 0.09, 0.64, 0.39] });
    }
  },
  overalls: (g, c) => {
    const denim = c === AVATAR_COLORS[1].hex || luma(c) < 0.42 ? shade(DENIM, 0.62) : DENIM;
    g.lathe(PROFILE, 10, (band) => (band < 3 ? denim : c), Z);
    g.lathe([[0.505, 0.415], [0.55, 0.414]], 10, shade(denim, 0.75), Z);
    g.plate(denim, [[-0.19, -0.12], [0.19, -0.12], [0.15, 0.12], [-0.15, 0.12]], 0.05, { p: [0, 0.63, frontZ(0.62) - 0.008], r: [-0.04, 0, 0] });
    g.box(shade(denim, 0.75), 0.15, 0.085, 0.02, { p: [0, 0.6, frontZ(0.6) + 0.02] });
    for (const s of [-1, 1]) {
      g.tube(denim, [[s * 0.12, 0.73, 0.36], [s * 0.19, 0.88, 0.22], [s * 0.19, 0.95, 0], [s * 0.19, 0.86, -0.24], [s * 0.1, 0.56, -0.37]], 0.036, 5);
      g.ico(GOLD, 0.033, { p: [s * 0.12, 0.72, frontZ(0.72) + 0.04] });
    }
  },
  suit: (g, c) => {
    const jacket = shade(c, 0.5);
    g.lathe(PROFILE, 10, jacket, Z);
    const zTop = frontZ(0.9) + 0.006, zMid = frontZ(0.66) + 0.012, zLow = frontZ(0.46) + 0.008;
    // white shirt: a V opening, bent along the body
    g.face(WHITE, new Vector3(-0.14, 0.9, zTop), new Vector3(0.14, 0.9, zTop), new Vector3(0, 0.66, zMid + 0.014), Vector3.Zero());
    g.face(WHITE, new Vector3(-0.14, 0.9, zTop), new Vector3(0, 0.66, zMid + 0.014), new Vector3(-0.07, 0.66, zMid), Vector3.Zero());
    g.face(WHITE, new Vector3(0.14, 0.9, zTop), new Vector3(0.07, 0.66, zMid), new Vector3(0, 0.66, zMid + 0.014), Vector3.Zero());
    g.face(WHITE, new Vector3(-0.07, 0.66, zMid), new Vector3(0.07, 0.66, zMid), new Vector3(0, 0.48, zLow), Vector3.Zero());
    g.tube(c, [[0, 0.87, zTop + 0.025], [0, 0.72, zMid + 0.045], [0, 0.57, zMid + 0.02]], [0.022, 0.042, 0.012], 4);
    for (const s of [-1, 1]) {
      g.tube(shade(c, 0.34), [[s * 0.15, 0.91, zTop], [s * 0.12, 0.72, zMid + 0.015], [s * 0.01, 0.46, zLow + 0.01]], [0.035, 0.038, 0.01], 4);
      g.plate(WHITE, [[0, 0], [s * 0.11, 0.015], [s * 0.04, -0.08]], 0.03, { p: [s * 0.015, 0.925, zTop - 0.01], r: [-0.35, 0, 0] });
    }
    for (const y of [0.38, 0.28]) g.ico(GOLD, 0.026, { p: [0.03, y, frontZ(y) + 0.006] });
  },
  hawaii: (g, c) => {
    g.lathe(PROFILE, 10, (band) => (band === 0 ? DARK : c), Z);
    const petals = [WHITE, '#ffd94d', '#ff7fb0', '#7fe0ff'];
    // flowers scattered over the shirt
    const spots: [number, number][] = [[0.74, -0.75], [0.62, 0.55], [0.44, -0.35], [0.33, 0.9], [0.55, -1.4], [0.7, 1.45], [0.36, -2.1], [0.6, 2.4], [0.75, -2.5], [0.42, 1.95], [0.5, 3.14], [0.78, 3.0]];
    spots.forEach(([y, a], i) => {
      const r = frontZ(y, PROFILE, 1) + 0.022;
      const t: Xf = { p: [Math.sin(a) * r, y, Math.cos(a) * r * Z], r: [0, a, i] };
      g.plate(petals[i % petals.length], star(0.1, 0.052), 0.022, t);
      g.ico('#ff9a1f', 0.032, { p: [Math.sin(a) * (r + 0.012), y, Math.cos(a) * (r + 0.012) * Z] });
    });
    for (const s of [-1, 1]) g.plate(tint(c, 0.45), [[0, 0], [s * 0.19, 0.03], [s * 0.1, -0.12]], 0.035, { p: [s * 0.01, 0.92, frontZ(0.88) + 0.01], r: [-0.45, s * 0.25, 0] });
    g.tube(tint(c, 0.45), [[0, 0.86, frontZ(0.86) + 0.008], [0, 0.66, frontZ(0.66) + 0.01], [0, 0.3, frontZ(0.3) + 0.008]], 0.016, 4);
    for (const y of [0.76, 0.6, 0.44]) g.ico(WHITE, 0.022, { p: [0, y, frontZ(y) + 0.02] });
  },
  dress: (g, c, trim) => {
    g.lathe([[0.08, 0.5], [0.16, 0.47], [0.32, 0.37], [0.5, 0.27], [0.56, 0.27], [0.72, 0.32], [0.86, 0.27], [0.97, 0.12]], 10,
      (band) => (band === 0 ? trim : band === 3 ? shade(c, 0.6) : c), 0.92);
    g.torus(trim, 0.27, 0.05, 10, { p: [0, 0.955, 0] });
    const z = 0.27 * 0.92 + 0.012;
    g.ico(trim, 0.035, { p: [0, 0.53, z] });
    for (const s of [-1, 1]) {
      g.plate(trim, [[0, 0], [s * 0.1, 0.055], [s * 0.1, -0.055]], 0.03, { p: [s * 0.015, 0.53, z - 0.005] });
      g.tube(trim, [[s * 0.015, 0.52, z], [s * 0.05, 0.4, 0.34]], 0.016, 4);
    }
  },
  hero: (g, c) => {
    const d = shade(c, 0.45);
    g.lathe([[0.12, 0.13], [0.24, 0.24], [0.38, 0.25], [0.45, 0.265], [0.64, 0.39], [0.8, 0.45], [0.9, 0.34], [0.97, 0.13]], 10,
      (band, seg) => (band < 2 ? d : band === 2 ? GOLD : seg === 3 || seg === 7 ? d : c), 0.8);
    g.plate(GOLD, [[0, -0.14], [0.17, 0.05], [0.11, 0.12], [-0.11, 0.12], [-0.17, 0.05]], 0.05, { p: [0, 0.68, 0.315], r: [-0.22, 0, 0] });
    g.plate(RED, star(0.085, 0.04), 0.03, { p: [0, 0.69, 0.35], r: [-0.22, 0, 0] });
    g.box(GOLD, 0.11, 0.075, 0.03, { p: [0, 0.415, 0.215] });
  },
  knight: (g, c) => {
    g.lathe([[0.13, 0.19], [0.26, 0.33], [0.42, 0.38], [0.6, 0.42], [0.76, 0.41], [0.88, 0.31], [0.97, 0.13]], 10, (band) => (band === 0 ? DARK : SILVER), 0.9);
    g.lathe([[0.355, 0.385], [0.425, 0.395]], 10, BROWN_D, 0.9);
    g.box(GOLD, 0.11, 0.09, 0.04, { p: [0, 0.39, 0.34] });
    // tabard in the player color with a golden cross
    const zs = [[0.86, 0.31], [0.74, 0.385], [0.6, 0.4], [0.45, 0.37]];
    for (let i = 0; i + 1 < zs.length; i++) {
      const [y0, z0] = zs[i], [y1, z1] = zs[i + 1], w = (j: number) => 0.12 + j * 0.012;
      const a = new Vector3(-w(i), y0, z0), b = new Vector3(w(i), y0, z0), d = new Vector3(-w(i + 1), y1, z1), e = new Vector3(w(i + 1), y1, z1);
      g.face(c, a, b, e, Vector3.Zero());
      g.face(c, a, e, d, Vector3.Zero());
    }
    g.box(c, 0.3, 0.2, 0.025, { p: [0, 0.255, 0.355], r: [0.12, 0, 0] });
    g.box(GOLD, 0.045, 0.2, 0.02, { p: [0, 0.66, 0.41], r: [-0.04, 0, 0] });
    g.box(GOLD, 0.13, 0.045, 0.02, { p: [0, 0.69, 0.412], r: [-0.04, 0, 0] });
    for (const s of [-1, 1]) {
      g.ico(SILVER, 0.165, { p: [s * 0.37, 0.82, 0], s: [1.05, 0.82, 1.1] });
      g.torus(GOLD, 0.27, 0.035, 8, { p: [s * 0.385, 0.775, 0], r: [0, 0, s * -0.45] });
    }
    g.torus(STEEL, 0.29, 0.07, 10, { p: [0, 0.955, 0] });
  },
  robot: (g, c) => {
    const d = shade(c, 0.62);
    g.box(c, 0.66, 0.6, 0.5, { p: [0, 0.58, 0] });
    g.box(d, 0.56, 0.08, 0.42, { p: [0, 0.92, 0] });
    g.box(STEEL, 0.46, 0.12, 0.36, { p: [0, 0.22, 0] });
    g.cyl(SILVER, 0.2, 0.22, 0.1, 8, { p: [0, 0.99, 0] });
    g.box(DARK, 0.42, 0.3, 0.04, { p: [0, 0.62, 0.255] });
    [RED, GOLD, '#5ee06a'].forEach((col, i) => g.box(col, 0.075, 0.075, 0.03, { p: [-0.12 + i * 0.12, 0.69, 0.28] }));
    g.cyl(SILVER, 0.12, 0.12, 0.03, 8, { p: [-0.09, 0.56, 0.28], r: [Math.PI / 2, 0, 0] });
    g.box(RED, 0.015, 0.06, 0.015, { p: [-0.09, 0.575, 0.3], r: [0, 0, -0.6] });
    for (let i = 0; i < 3; i++) g.box('#5fe6ff', 0.15, 0.022, 0.02, { p: [0.09, 0.595 - i * 0.042, 0.28] });
    for (const s of [-1, 1]) {
      g.cyl(SILVER, 0.19, 0.19, 0.08, 8, { p: [s * 0.36, 0.72, 0], r: [0, 0, Math.PI / 2] });
      g.cyl(DARK, 0.08, 0.08, 0.03, 6, { p: [s * 0.41, 0.72, 0], r: [0, 0, Math.PI / 2] });
      for (const y of [0.34, 0.82]) g.ico(SILVER, 0.025, { p: [s * 0.28, y, 0.255] });
    }
  },
};

// ---------------------------------------------------------------- back items (torso space)

const BACKS: Record<string, (g: Geo, c: string) => void> = {
  backpack: (g) => {
    const main = '#d0782f', dark = '#a2571f';
    g.box(main, 0.46, 0.46, 0.2, { p: [0, 0.56, -0.44] });
    g.cyl(main, 0.2, 0.2, 0.46, 8, { p: [0, 0.79, -0.44], r: [0, 0, Math.PI / 2] });
    g.box(dark, 0.32, 0.2, 0.08, { p: [0, 0.47, -0.57] });
    g.box(GOLD, 0.06, 0.05, 0.02, { p: [0, 0.53, -0.618] });
    g.cyl('#5d8f4a', 0.14, 0.14, 0.5, 8, { p: [0, 0.29, -0.44], r: [0, 0, Math.PI / 2] });
    for (const s of [-1, 1]) g.tube(dark, [[s * 0.2, 0.8, -0.34], [s * 0.24, 0.94, -0.05], [s * 0.25, 0.82, 0.27], [s * 0.26, 0.55, 0.37], [s * 0.3, 0.35, 0.22], [s * 0.2, 0.38, -0.34]], 0.032, 4);
  },
  cape: (g, c) => {
    const outer = shade(c, 0.66), inner = shade(c, 0.42);
    // [y, z, half width]: from the shoulders down and away from the body
    const rows: [number, number, number][] = [[0.97, -0.14, 0.2], [0.88, -0.36, 0.33], [0.66, -0.47, 0.4], [0.4, -0.52, 0.45], [0.18, -0.6, 0.5], [0.1, -0.64, 0.52]];
    const COLS = 6;
    const pt = (i: number, k: number, off: number) => {
      const [y, z, w] = rows[i], u = (k / COLS) * 2 - 1;
      return new Vector3(u * w, y, z + u * u * 0.1 + (k % 2 && i > 1 ? -0.035 * Math.min(1, (i - 1) / 3) : 0) + off);
    };
    for (let i = 0; i + 1 < rows.length; i++) {
      for (let k = 0; k < COLS; k++) {
        for (const [off, col] of [[0, outer], [0.02, inner]] as const) {
          const a = pt(i, k, off), b = pt(i, k + 1, off), d = pt(i + 1, k, off), e = pt(i + 1, k + 1, off);
          const from = a.add(e).scaleInPlace(0.5);
          from.z += off ? -1 : 1; // each side faces away from the other
          const hem = i === rows.length - 2 ? GOLD : col;
          g.face(hem, a, b, e, from);
          g.face(hem, a, e, d, from);
        }
      }
    }
    for (const s of [-1, 1]) {
      g.tube(outer, [[s * 0.2, 0.96, -0.14], [s * 0.2, 0.93, 0.14]], 0.03, 4);
      g.cyl(GOLD, 0.085, 0.085, 0.04, 8, { p: [s * 0.2, 0.9, 0.2], r: [Math.PI / 2 - 0.6, 0, 0] });
    }
  },
  wings: (g) => {
    for (const s of [-1, 1]) {
      // fan of feathers, longest on top
      const feathers: [number, number][] = [[0.66, 0.74], [0.34, 0.7], [0.02, 0.58], [-0.3, 0.45]];
      feathers.forEach(([ang, len], i) => {
        const cx = s * (0.17 + Math.cos(ang) * len * 0.55), cy = 0.72 + Math.sin(ang) * len * 0.55;
        g.ico(i % 2 ? '#dbe4f4' : WHITE, 0.5, { p: [cx, cy, -0.44 - i * 0.012], r: [0, s * 0.3, s * ang], s: [len, 0.19, 0.07] });
      });
      g.tube(WHITE, [[s * 0.1, 0.7, -0.38], [s * 0.4, 1.0, -0.47], [s * 0.7, 1.17, -0.56]], [0.075, 0.06, 0.025], 5);
    }
  },
  jetpack: (g) => {
    g.box(DARK, 0.3, 0.3, 0.1, { p: [0, 0.6, -0.39] });
    for (const s of [-1, 1]) {
      g.cyl(SILVER, 0.19, 0.19, 0.46, 9, { p: [s * 0.14, 0.61, -0.5] });
      g.cyl(RED, 0.02, 0.19, 0.13, 9, { p: [s * 0.14, 0.905, -0.5] });
      g.cyl(RED, 0.205, 0.205, 0.05, 9, { p: [s * 0.14, 0.7, -0.5] });
      g.cyl(DARK, 0.11, 0.17, 0.1, 9, { p: [s * 0.14, 0.33, -0.5] });
      g.cyl('#ffb23a', 0.11, 0, 0.17, 6, { p: [s * 0.14, 0.2, -0.5] });
      g.cyl('#ffe680', 0.06, 0, 0.11, 6, { p: [s * 0.14, 0.225, -0.5] });
      g.tube(DARK, [[s * 0.14, 0.8, -0.4], [s * 0.24, 0.93, -0.05], [s * 0.26, 0.8, 0.28], [s * 0.28, 0.56, 0.35]], 0.03, 4);
    }
  },
  shell: (g) => {
    g.ico('#3f8f4a', 0.5, { p: [0, 0.57, -0.34], s: [0.9, 1.0, 0.56] }, 2);
    g.torus('#d9c57a', 0.86, 0.1, 14, { p: [0, 0.57, -0.33], r: [Math.PI / 2, 0, 0], s: [0.95, 1, 1.04] });
    const plates: V3[] = [[0, 0.6, -0.625], [-0.2, 0.78, -0.56], [0.2, 0.78, -0.56], [-0.21, 0.42, -0.57], [0.21, 0.42, -0.57]];
    for (const [i, p] of plates.entries()) g.cyl('#63b35c', 0.13, 0.17, 0.05, 6, { p, r: [-Math.PI / 2 + (p[1] - 0.6) * -1.4, p[0] * -1.6, i ? 0 : 0] });
  },
  surfboard: (g, c) => {
    const tilt = 0.55;
    const t: Xf = { p: [0.03, 0.74, -0.48], r: [0, 0, tilt] };
    const outline: [number, number][] = [[0, 0.95], [0.11, 0.76], [0.19, 0.45], [0.21, 0.05], [0.18, -0.38], [0.1, -0.6], [-0.1, -0.6], [-0.18, -0.38], [-0.21, 0.05], [-0.19, 0.45], [-0.11, 0.76]];
    g.plate(WHITE, outline, 0.07, t);
    const stripe: [number, number][] = [[0, 0.93], [0.045, 0.76], [0.045, -0.59], [-0.045, -0.59], [-0.045, 0.76]];
    g.plate(shade(c, 0.85), stripe, 0.085, t);
    g.plate(DARK, [[0, -0.36], [0.02, -0.56], [-0.02, -0.56]], 0.16, t);
  },
};

// ---------------------------------------------------------------- hats (head space)

const dome = (g: Geo, color: string | ((band: number, seg: number) => string), y: number, r: number, h: number, tess = 10) =>
  g.lathe([[y, r], [y + h * 0.45, r * 0.93], [y + h * 0.8, r * 0.66], [y + h, 0]], tess, color);

const HATS: Record<string, (g: Geo, c: string, spin: Geo) => void> = {
  cap: (g, c) => {
    const main = luma(c) < 0.45 ? tint(c, 0.35) : shade(c, 0.58);
    dome(g, main, 0.13, 0.318, 0.3);
    g.cyl(shade(main, 0.75), 0.38, 0.4, 0.035, 10, { p: [0, 0.165, 0.29], r: [0.14, 0, 0], s: [1, 1, 0.82] });
    g.ico(WHITE, 0.035, { p: [0, 0.435, 0] });
    g.cyl(WHITE, 0.12, 0.12, 0.03, 8, { p: [0, 0.27, 0.285], r: [Math.PI / 2 - 0.45, 0, 0] });
  },
  beanie: (g, c) => {
    dome(g, tint(c, 0.55), 0.14, 0.318, 0.32);
    g.lathe([[0.11, 0.325], [0.14, 0.342], [0.22, 0.338], [0.24, 0.31]], 10, (_, seg) => (seg % 2 ? shade(c, 0.6) : shade(c, 0.72)));
    g.ico(WHITE, 0.1, { p: [0, 0.5, 0] });
  },
  tophat: (g, c) => {
    const t: Xf = { p: [0.02, 0.22, -0.01], r: [-0.05, 0, -0.11] };
    g.lathe([[0, 0.34], [0.045, 0.34]], 12, BLACK, 1, t);
    g.lathe([[0.04, 0.21], [0.4, 0.235]], 12, '#2b2d38', 1, t);
    g.lathe([[0.05, 0.218], [0.13, 0.223]], 12, c, 1, t);
    g.lathe([[0.4, 0.235], [0.405, 0.2]], 12, '#343745', 1, t);
  },
  party: (g) => {
    const t: Xf = { p: [-0.09, 0.22, 0], r: [-0.08, 0, 0.26] };
    const colors = ['#ff4f9a', GOLD, '#45c8ff', GOLD, '#ff4f9a'];
    g.lathe([[0, 0.19], [0.11, 0.152], [0.22, 0.112], [0.33, 0.072], [0.43, 0.035], [0.52, 0]], 9, (band) => colors[band], 1, t);
    g.torus(WHITE, 0.37, 0.045, 10, t);
    g.ico(WHITE, 0.065, { p: [-0.224, 0.72, -0.04] });
  },
  crown: (g) => {
    g.lathe([[0.22, 0.235], [0.36, 0.265]], 10, GOLD);
    g.lathe([[0.22, 0.245], [0.255, 0.253]], 10, '#e0a41c');
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      g.cyl(GOLD, 0, 0.12, 0.15, 4, { p: [Math.sin(a) * 0.225, 0.43, Math.cos(a) * 0.225], r: [0, a, 0] });
      g.ico(WHITE, 0.028, { p: [Math.sin(a) * 0.228, 0.515, Math.cos(a) * 0.228] });
      const b = a + Math.PI / 5;
      g.ico(i % 2 ? '#4aa8ff' : RED, 0.036, { p: [Math.sin(b) * 0.25, 0.29, Math.cos(b) * 0.25] });
    }
    g.ico(RED, 0.042, { p: [0, 0.3, 0.262] });
  },
  cowboy: (g) => {
    const leather = '#a86c38', inner = 0.22, N = 16;
    const rim = (k: number, r: number, dy: number) => {
      const a = (k / N) * Math.PI * 2, s = Math.sin(a);
      const f = (r - inner) / (0.48 - inner);
      return new Vector3(s * r, 0.2 + dy + f * (s * s * 0.14 - 0.02), Math.cos(a) * r * 0.9);
    };
    for (let k = 0; k < N; k++) {
      for (const [dy, col] of [[0.028, leather], [0, shade(leather, 0.75)]] as const) {
        const a = rim(k, inner, dy), b = rim(k + 1, inner, dy), d = rim(k, 0.48, dy), e = rim(k + 1, 0.48, dy);
        const from = new Vector3((a.x + e.x) / 2, (a.y + e.y) / 2 + (dy ? -1 : 1), (a.z + e.z) / 2);
        g.face(col, a, b, e, from);
        g.face(col, a, e, d, from);
      }
      const d = rim(k, 0.48, 0), e = rim(k + 1, 0.48, 0), f = rim(k, 0.48, 0.028), h = rim(k + 1, 0.48, 0.028);
      const from = new Vector3(0, 0.2, 0);
      g.face(leather, d, e, h, from);
      g.face(leather, d, h, f, from);
    }
    g.lathe([[0.2, 0.25], [0.34, 0.228], [0.45, 0.19], [0.47, 0.11], [0.44, 0]], 10, leather);
    g.lathe([[0.215, 0.256], [0.285, 0.246]], 10, BROWN_D);
    g.plate(GOLD, star(0.05, 0.022), 0.025, { p: [0, 0.255, 0.25], r: [-0.12, 0, 0] });
  },
  wizard: (g) => {
    const robe = '#5a3aa8';
    g.lathe([[0.19, 0.42], [0.225, 0.41]], 12, shade(robe, 0.8));
    g.lathe([[0.21, 0.28], [0.4, 0.2, 0, -0.01], [0.57, 0.13, -0.01, -0.03], [0.72, 0.075, -0.05, -0.07], [0.82, 0.03, -0.15, -0.11], [0.84, 0, -0.21, -0.13]], 10, robe);
    g.lathe([[0.215, 0.285], [0.285, 0.254]], 10, GOLD);
    g.plate(GOLD, star(0.07, 0.03), 0.02, { p: [0.05, 0.41, 0.19], r: [-0.42, 0.25, 0.2] });
    g.plate(GOLD, star(0.042, 0.018), 0.02, { p: [-0.08, 0.55, 0.1], r: [-0.4, -0.6, 0] });
    g.plate(IVORY, star(0.035, 0.015), 0.02, { p: [0.14, 0.53, -0.04], r: [-0.3, 1.8, 0.3] });
    g.plate(IVORY, star(0.035, 0.015), 0.02, { p: [-0.13, 0.36, -0.16], r: [0.4, -2.45, 0] });
  },
  viking: (g) => {
    dome(g, (_, seg) => (seg % 5 === 0 ? STEEL : SILVER), 0.14, 0.33, 0.29);
    g.lathe([[0.135, 0.338], [0.215, 0.335]], 10, STEEL);
    g.tube(STEEL, [[0, 0.2, 0.32], [0, 0.34, 0.26], [0, 0.43, 0.08], [0, 0.43, -0.08], [0, 0.34, -0.26], [0, 0.2, -0.32]], 0.03, 4);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      g.ico(GOLD, 0.026, { p: [Math.sin(a) * 0.335, 0.175, Math.cos(a) * 0.335] });
    }
    for (const s of [-1, 1]) {
      g.cyl(GOLD, 0.15, 0.15, 0.07, 8, { p: [s * 0.31, 0.22, 0], r: [0, 0, s * -1.25] });
      g.tube(IVORY, [[s * 0.33, 0.23, 0], [s * 0.45, 0.28, 0], [s * 0.52, 0.39, 0.01], [s * 0.52, 0.53, 0.02]], [0.07, 0.058, 0.04, 0.006], 7);
    }
  },
  propeller: (g, _c, spin) => {
    const cols = [RED, GOLD, '#3f9bff', '#4cc96a'];
    dome(g, (_, seg) => cols[seg % 4], 0.13, 0.32, 0.28, 8);
    g.torus('#3f9bff', 0.64, 0.035, 12, { p: [0, 0.135, 0] });
    g.cyl(DARK, 0.03, 0.03, 0.09, 6, { p: [0, 0.445, 0] });
    for (const s of [-1, 1]) spin.ico(s > 0 ? RED : GOLD, 0.5, { p: [s * 0.13, 0.5, 0], r: [s * 0.3, 0, 0], s: [0.26, 0.025, 0.1] });
    spin.ico(DARK, 0.038, { p: [0, 0.5, 0] });
  },
  chef: (g) => {
    g.lathe([[0.18, 0.285], [0.37, 0.27]], 10, (_, seg) => (seg % 2 ? '#e6e8ee' : WHITE));
    g.ico(WHITE, 0.19, { p: [0, 0.47, 0], s: [1, 0.9, 1] });
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.3;
      g.ico(WHITE, 0.145, { p: [Math.sin(a) * 0.17, 0.45, Math.cos(a) * 0.17] });
    }
  },
  headphones: (g, c) => {
    const arc: V3[] = Array.from({ length: 9 }, (_, i) => {
      const a = ((i - 4) / 4) * (Math.PI / 2) * 0.98;
      return [Math.sin(a) * 0.345, Math.cos(a) * 0.345, -0.03];
    });
    g.tube(DARK, arc, 0.033, 6);
    g.tube(tint(c, 0.4), arc.slice(2, 7).map((p) => [p[0] * 1.07, p[1] * 1.07, p[2]] as V3), 0.026, 5);
    for (const s of [-1, 1]) {
      g.cyl('#2a2d38', 0.21, 0.21, 0.06, 10, { p: [s * 0.3, -0.01, -0.02], r: [0, 0, Math.PI / 2] });
      g.cyl(DARK, 0.25, 0.25, 0.08, 10, { p: [s * 0.36, -0.01, -0.02], r: [0, 0, Math.PI / 2] });
      g.cyl(tint(c, 0.4), 0.13, 0.13, 0.03, 10, { p: [s * 0.41, -0.01, -0.02], r: [0, 0, Math.PI / 2] });
    }
  },
  bunny: (g, c) => {
    for (const s of [-1, 1]) {
      const bend = s > 0 ? 0.12 : 0;
      g.tube(c, [[s * 0.1, 0.25, -0.02], [s * 0.15, 0.45, -0.02], [s * (0.19 + bend * 0.4), 0.64, -0.02], [s * (0.21 + bend), 0.76 - bend * 0.5, 0]], [0.06, 0.095, 0.08, 0.02], 6);
      g.tube(PINK, [[s * 0.115, 0.3, 0.04], [s * 0.158, 0.46, 0.065], [s * (0.19 + bend * 0.4), 0.63, 0.048], [s * (0.2 + bend * 0.8), 0.7 - bend * 0.3, 0.02]], [0.02, 0.048, 0.038, 0.008], 5);
    }
  },
  flowers: (g) => {
    g.torus('#4e9e47', 0.6, 0.055, 14, { p: [0, 0.205, 0] });
    const petals = [WHITE, PINK, '#ffd94d', '#c79bff'];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const t: Xf = { p: [Math.sin(a) * 0.315, 0.225, Math.cos(a) * 0.315], r: [-0.5, a, 0] };
      g.plate(petals[i % 4], star(0.082, 0.05, 6), 0.03, t);
      g.ico(i % 4 === 2 ? '#ff8a1f' : GOLD, 0.03, { p: [Math.sin(a) * 0.335, 0.235, Math.cos(a) * 0.335] });
      const b = a + Math.PI / 9;
      g.ico('#64bd55', 0.05, { p: [Math.sin(b) * 0.3, 0.22, Math.cos(b) * 0.3], r: [0, b, 0], s: [1.4, 0.45, 0.7] });
    }
  },
};

// ---------------------------------------------------------------- glasses + face (head space; eyes at +-0.12 / 0.04, z 0.3)

const EX = 0.12, EY = 0.04;
/** both temples: from the frame at (x, y, z) back to the ears */
function temples(g: Geo, color: string, x: number, y: number, z: number, r = 0.012) {
  for (const s of [-1, 1]) g.tube(color, [[s * x, y, z], [s * 0.305, y + 0.01, 0.19], [s * 0.315, y - 0.035, 0]], r, 4);
}

const GLASSES: Record<string, (g: Geo, c: string) => void> = {
  round: (g) => {
    const metal = '#2b2f3c';
    for (const s of [-1, 1]) g.torus(metal, 0.178, 0.022, 12, { p: [s * EX, EY, 0.352], r: [Math.PI / 2, 0, 0] });
    g.tube(metal, [[-0.035, EY + 0.02, 0.355], [0, EY + 0.042, 0.362], [0.035, EY + 0.02, 0.355]], 0.01, 4);
    temples(g, metal, 0.208, EY, 0.35);
  },
  shades: (g) => {
    const lens: [number, number][] = [[-0.105, 0.055], [0.105, 0.055], [0.095, -0.025], [0.05, -0.065], [-0.05, -0.065], [-0.095, -0.025]];
    for (const s of [-1, 1]) {
      g.plate('#15171f', lens, 0.03, { p: [s * 0.125, EY + 0.008, 0.35], r: [0, s * 0.13, 0] });
      g.plate('#7d8db5', [[-0.06, 0.035], [-0.03, 0.035], [-0.065, -0.005]], 0.008, { p: [s * 0.125, EY + 0.008, 0.368], r: [0, s * 0.13, 0] });
    }
    g.box('#15171f', 0.07, 0.028, 0.025, { p: [0, EY + 0.05, 0.362] });
    temples(g, '#15171f', 0.228, EY + 0.04, 0.335, 0.016);
  },
  nerd: (g) => {
    for (const s of [-1, 1]) {
      const x = s * 0.125;
      for (const dy of [-0.075, 0.075]) g.box(BLACK, 0.19, 0.036, 0.035, { p: [x, EY + dy, 0.352] });
      for (const dx of [-0.079, 0.079]) g.box(BLACK, 0.036, 0.15, 0.035, { p: [x + dx, EY, 0.352] });
    }
    g.box(BLACK, 0.06, 0.028, 0.03, { p: [0, EY + 0.028, 0.355] });
    g.box(WHITE, 0.036, 0.048, 0.04, { p: [0, EY + 0.028, 0.357] });
    temples(g, BLACK, 0.215, EY + 0.045, 0.34, 0.017);
  },
  star: (g) => {
    for (const s of [-1, 1]) {
      g.plate('#ff3f9d', star(0.158, 0.085), 0.028, { p: [s * 0.14, EY + 0.012, 0.35], r: [0, s * 0.1, s * -0.12] });
      g.plate('#2c1640', star(0.092, 0.05), 0.03, { p: [s * 0.14, EY + 0.012, 0.359], r: [0, s * 0.1, s * -0.12] });
    }
    g.box('#ff3f9d', 0.08, 0.026, 0.025, { p: [0, EY + 0.02, 0.36] });
    temples(g, '#ff3f9d', 0.25, EY + 0.04, 0.33, 0.015);
  },
  monocle: (g) => {
    g.torus(GOLD, 0.19, 0.028, 14, { p: [EX, EY, 0.352], r: [Math.PI / 2, 0, 0] });
    g.tube(GOLD, [[EX + 0.092, EY - 0.03, 0.35], [0.27, -0.09, 0.27], [0.25, -0.2, 0.21], [0.16, -0.27, 0.2]], 0.008, 4);
    g.ico(GOLD, 0.02, { p: [0.155, -0.275, 0.2] });
  },
  diver: (g) => {
    const rubber = '#ffb31f';
    const frame: [number, number][] = [[-0.26, 0.11], [0.26, 0.11], [0.27, -0.03], [0.19, -0.1], [0.05, -0.095], [0, -0.05], [-0.05, -0.095], [-0.19, -0.1], [-0.27, -0.03]];
    g.plate(rubber, frame, 0.09, { p: [0, EY, 0.305] });
    g.plate('#a9e6ff', frame.map(([x, y]) => [x * 0.84, y * 0.76] as [number, number]), 0.02, { p: [0, EY, 0.352] });
    for (const s of [-1, 1]) {
      g.ico(BLACK, 0.048, { p: [s * EX, EY + 0.004, 0.362], s: [0.8, 1.2, 0.35] });
      g.tube(DARK, [[s * 0.25, EY + 0.02, 0.31], [s * 0.32, EY + 0.03, 0.14], [s * 0.325, EY + 0.04, -0.06], [s * 0.2, EY + 0.05, -0.25], [0, EY + 0.06, -0.31]], 0.028, 4);
    }
    g.tube('#2f3442', [[0.1, -0.17, 0.3], [0.27, -0.17, 0.22], [0.37, -0.05, 0.13], [0.375, 0.2, 0.1], [0.375, 0.4, 0.06]], 0.032, 7);
    g.cyl(rubber, 0.085, 0.085, 0.12, 8, { p: [0.375, 0.45, 0.05] });
    g.ico(DARK, 0.042, { p: [0.09, -0.17, 0.3] });
  },
  visor: (g) => {
    const arc = (y: number, r: number): V3[] => Array.from({ length: 9 }, (_, i) => {
      const a = ((i - 4) / 4) * 1.05;
      return [Math.sin(a) * r, y, Math.cos(a) * r];
    });
    for (const [y0, y1, r, col] of [[-0.035, 0.11, 0.378, '#3fe8ff'], [0.11, 0.14, 0.384, DARK], [-0.062, -0.035, 0.384, DARK]] as const) {
      const lo = arc(y0, r), hi = arc(y1, r);
      for (let i = 0; i < 8; i++) {
        const v = (p: V3) => new Vector3(p[0], p[1], p[2]);
        g.face(col, v(lo[i]), v(lo[i + 1]), v(hi[i + 1]), Vector3.Zero());
        g.face(col, v(lo[i]), v(hi[i + 1]), v(hi[i]), Vector3.Zero());
      }
    }
    g.tube('#d8fbff', arc(0.072, 0.384).slice(1, 4), 0.009, 4);
    for (const s of [-1, 1]) g.cyl(DARK, 0.11, 0.11, 0.09, 8, { p: [s * 0.325, 0.04, 0.18], r: [0, 0, Math.PI / 2] });
    temples(g, DARK, 0.32, 0.04, 0.18, 0.022);
  },
  eyepatch: (g) => {
    const patch: [number, number][] = [[-0.09, 0.06], [0.09, 0.06], [0.085, -0.03], [0.035, -0.085], [-0.035, -0.085], [-0.085, -0.03]];
    g.plate(BLACK, patch, 0.035, { p: [EX, EY + 0.005, 0.345], r: [0, 0.18, 0] });
    g.plate(WHITE, [[0, 0.035], [0.03, 0], [0.012, -0.03], [-0.012, -0.03], [-0.03, 0]], 0.01, { p: [EX, EY, 0.368], r: [0, 0.18, 0] });
    g.tube(BLACK, [[EX + 0.07, EY + 0.055, 0.34], [0.285, 0.1, 0.17], [0.3, 0.12, -0.04], [0.14, 0.15, -0.27]], 0.016, 4);
    g.tube(BLACK, [[EX - 0.07, EY + 0.055, 0.345], [-0.05, 0.165, 0.29], [-0.24, 0.215, 0.16], [-0.3, 0.2, -0.06], [-0.12, 0.17, -0.28]], 0.016, 4);
  },
};

function mustache(g: Geo, color: string, y = -0.085, z = 0.315) {
  for (const s of [-1, 1]) {
    g.tube(color, [[0, y, z], [s * 0.075, y - 0.035, z - 0.005], [s * 0.15, y - 0.03, z - 0.05], [s * 0.19, y + 0.025, z - 0.075]], [0.038, 0.042, 0.022, 0.005], 6);
  }
}

const FACES: Record<string, (g: Geo, c: string) => void> = {
  mustache: (g, c) => { mustache(g, luma(c) < 0.45 || c === AVATAR_COLORS[10].hex ? '#2a1c16' : BROWN_D); },
  beard: (g) => {
    const hair = '#6b4327';
    g.ico(hair, 0.15, { p: [0, -0.23, 0.18], s: [1.2, 1.15, 0.85] });
    g.ico(hair, 0.11, { p: [0, -0.34, 0.17] });
    g.ico(hair, 0.07, { p: [0, -0.14, 0.24], s: [1.3, 0.8, 0.8] });
    for (const s of [-1, 1]) {
      g.ico(hair, 0.105, { p: [s * 0.14, -0.18, 0.17] });
      g.ico(hair, 0.06, { p: [s * 0.22, -0.11, 0.14] });
    }
    mustache(g, '#7b4f2f', -0.085, 0.32);
  },
  clown: (g) => {
    g.ico(RED, 0.088, { p: [0, -0.055, 0.33] }, 2);
    g.ico('#ff9a9a', 0.022, { p: [-0.035, -0.02, 0.402] });
  },
  beak: (g) => {
    const t: Xf = { r: [Math.PI / 2, 0, 0] };
    g.cyl('#ff9d1f', 0.07, 0.25, 0.2, 8, { ...t, p: [0, -0.07, 0.38], s: [1, 1, 0.34] });
    g.cyl('#e57d12', 0.05, 0.18, 0.14, 8, { ...t, p: [0, -0.125, 0.345], s: [1, 1, 0.3] });
    for (const s of [-1, 1]) g.ico('#a9590d', 0.013, { p: [s * 0.03, -0.042, 0.41] });
  },
  pig: (g) => {
    const t: Xf = { r: [Math.PI / 2, 0, 0] };
    g.cyl('#ff9fb4', 0.16, 0.19, 0.09, 10, { ...t, p: [0, -0.07, 0.31], s: [1, 1, 0.82] });
    for (const s of [-1, 1]) g.ico('#a8405c', 0.026, { p: [s * 0.037, -0.07, 0.357], s: [0.8, 1.25, 0.5] });
  },
  blush: (g) => {
    for (const s of [-1, 1]) g.cyl('#ff6f8d', 0.11, 0.11, 0.02, 10, { p: [s * 0.2, -0.07, 0.253], r: [Math.PI / 2, s * 0.65, 0], s: [1, 1, 0.66] });
    g.tube(BLACK, [[-0.07, -0.095, 0.292], [-0.035, -0.128, 0.3], [0, -0.138, 0.3], [0.035, -0.128, 0.3], [0.07, -0.095, 0.292]], [0.008, 0.014, 0.015, 0.014, 0.008], 4);
  },
};

// ---------------------------------------------------------------- assembly

export interface AvatarMeshes {
  torso: Mesh;
  back: Mesh | null;
  head: Mesh;
  handL: Mesh;
  handR: Mesh;
  /** propeller, turns around the head's Y axis */
  spinner: Mesh | null;
  /** highest point above the head center */
  hatTop: number;
}

/**
 * A player lying on their back, head towards -Z, the middle of the body at the origin (floor level):
 * the same outfit as the figure, merged per part with closed eyes.
 */
export function buildLyingAvatar(scene: Scene, look: AvatarLook, color: string): Mesh[] {
  const a = buildAvatar(scene, look, color);
  const eyes = new Geo();
  for (const s of [-1, 1]) eyes.box(BLACK, 0.1, 0.028, 0.025, { p: [s * 0.12, 0.035, 0.295], r: [0, s * 0.2, 0] });
  const lids = eyes.mesh('avEyes', scene);
  // [mesh, position in the standing figure]
  const parts: [Mesh | null, V3][] = [
    [a.torso, [0, 0, 0]], [a.back, [0, 0, 0]], [a.head, [0, HEAD_Y, 0]], [lids, [0, HEAD_Y, 0]], [a.spinner, [0, HEAD_Y, 0]],
    [a.handL, [-0.62, 0.5, -0.2]], [a.handR, [0.66, 0.74, -0.2]],
  ];
  const meshes: Mesh[] = [];
  for (const [m, [x, y, z]] of parts) {
    if (!m) continue;
    m.position.set(x, z + 0.4, 0.85 - y);
    m.rotation.x = -Math.PI / 2;
    meshes.push(m);
  }
  return meshes;
}

/** Build the colored meshes of a figure (unparented, at their part's local origin). `color` = main color. */
export function buildAvatar(scene: Scene, look: AvatarLook, color: string): AvatarMeshes {
  const trim = luma(color) > 0.72 ? '#3f4763' : WHITE;
  const torso = new Geo(), back = new Geo(), head = new Geo(), hand = new Geo(), spin = new Geo();
  (TOPS[look.top] ?? TOPS.classic)(torso, color, trim);
  BACKS[look.back]?.(back, color);
  head.ico(color, 0.34);
  HATS[look.hat]?.(head, color, spin);
  GLASSES[look.glasses]?.(head, color);
  FACES[look.face]?.(head, color);
  hand.ico(color, 0.13);
  const handL = hand.mesh('avHand', scene), handR = hand.mesh('avHand', scene);
  return {
    torso: torso.mesh('avTorso', scene),
    back: back.empty ? null : back.mesh('avBack', scene),
    head: head.mesh('avHead', scene),
    handL, handR,
    spinner: spin.empty ? null : spin.mesh('avSpin', scene),
    hatTop: Math.max(head.top, spin.top),
  };
}
