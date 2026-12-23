import {
  Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, VertexBuffer, VertexData, type Scene, type ShadowGenerator,
} from '@babylonjs/core';
import { shortestPath, STALL, stallPose, TILE_RADIUS, tileOutward, type BoardDef, type BoardNode, type TileType } from '@party/shared/board.ts';
import { levelSurface, type Level } from '@party/shared/level.ts';
import { damp, Spring } from '@party/shared/spring.ts';
import { createDieMesh } from './dice.ts';
import { faceTint } from './environment.ts';

const hex = (h: string) => Color3.FromHexString(h);
export const TILE_COLORS: Record<TileType, Color3> = {
  start: hex('#ffd34d'),
  coins: hex('#3f8cff'),
  bad: hex('#ff4f5a'),
  damage: hex('#ff8a2a'),
  heal: hex('#46d36f'),
  graveyard: hex('#7a5aa8'),
  item: hex('#2fd4c4'),
  shop: hex('#e05cff'),
  special: hex('#ff4fd8'),
  cannon: hex('#3b3f4a'),
};

/** star colors of the special tiles (by special item id) */
const SPECIAL_COLORS: Record<string, string> = {
  trophyWarp: '#ffd34d', swapper: '#5ad1ff', thief: '#b36bff', meteor: '#ff6a3a', tripleDice: '#7dff8a', shield: '#8fd0ff',
};

/** Five-pointed star, extruded (local XY plane, depth along Z). */
function createStar(scene: Scene, outer: number, inner: number, depth: number): Mesh {
  const pos: number[] = [], idx: number[] = [];
  const ring = (z: number) => {
    const base = pos.length / 3;
    pos.push(0, 0, z);
    for (let i = 0; i < 10; i++) {
      const a = Math.PI / 2 + (i / 10) * Math.PI * 2, r = i % 2 ? inner : outer;
      pos.push(Math.cos(a) * r, Math.sin(a) * r, z);
    }
    return base;
  };
  const f = ring(-depth / 2), b = ring(depth / 2);
  for (let i = 0; i < 10; i++) {
    const i1 = 1 + i, i2 = 1 + ((i + 1) % 10);
    idx.push(f, f + i2, f + i1); // front (-z)
    idx.push(b, b + i1, b + i2); // back
    idx.push(f + i1, f + i2, b + i2, f + i1, b + i2, b + i1); // side
  }
  const m = new Mesh('star', scene);
  const vd = new VertexData();
  vd.positions = pos; vd.indices = idx;
  const nrm: number[] = [];
  VertexData.ComputeNormals(pos, idx, nrm);
  vd.normals = nrm;
  vd.applyToMesh(m);
  m.convertToFlatShadedMesh();
  return m;
}
const STONE = hex('#b8b2a6');
const STONE_DARK = hex('#8e877b');

function paintFlat(mesh: Mesh, c: Color3, vary = 0.06) {
  mesh.convertToFlatShadedMesh();
  const n = mesh.getTotalVertices(), nrm = mesh.getVerticesData(VertexBuffer.NormalKind)!;
  const colors = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const k = 1 + (faceTint(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) - 0.5) * 2 * vary;
    colors.set([c.r * k, c.g * k, c.b * k, 1], i * 4);
  }
  mesh.setVerticesData(VertexBuffer.ColorKind, colors);
  return mesh;
}
function place(m: Mesh, x: number, y: number, z: number, yaw = 0) {
  m.position.set(x, y, z);
  m.rotation.y = yaw;
  m.bakeCurrentTransformIntoVertices();
  return m;
}

const GOLD = hex('#ffc531'), GOLD_D = hex('#d99a12'), WHITE = hex('#f6f4ee'), DARK = hex('#2b2f38');

/** Helper for building small props from primitives: create, transform, color, collect. */
function kit(scene: Scene, parts: Mesh[]) {
  return {
    box(w: number, h: number, d: number, c: Color3, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
      const m = MeshBuilder.CreateBox('k', { width: w, height: h, depth: d }, scene);
      m.rotation.set(rx, ry, rz); m.position.set(x, y, z); m.bakeCurrentTransformIntoVertices();
      parts.push(paintFlat(m, c, 0.03)); return m;
    },
    cyl(h: number, dTop: number, dBot: number, tess: number, c: Color3, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
      const m = MeshBuilder.CreateCylinder('k', { height: h, diameterTop: dTop, diameterBottom: dBot, tessellation: tess }, scene);
      m.rotation.set(rx, ry, rz); m.position.set(x, y, z); m.bakeCurrentTransformIntoVertices();
      parts.push(paintFlat(m, c, 0.03)); return m;
    },
  };
}

/** Rotate a local (x,z) offset by yaw (Babylon: +z forward) and add to a center. */
function rot(cx: number, cz: number, yaw: number, lx: number, lz: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [cx + lx * c + lz * s, cz - lx * s + lz * c];
}

/**
 * Readable markers for every tile type: flat icons on the tile surface,
 * a gift on item tiles, a market stall next to shops, a flag at the start.
 */
function decorateTile(scene: Scene, n: BoardNode, parts: Mesh[]) {
  const k = kit(scene, parts);
  const top = n.y + 0.05; // tile surface (top disc is at y+0.02, 0.06 high)
  const o = tileOutward(n);
  const yawOut = Math.atan2(o.x, o.z);
  switch (n.type) {
    case 'coins':
      k.cyl(0.05, 0.8, 0.8, 12, GOLD, n.x, top + 0.03, n.z);
      k.cyl(0.06, 0.5, 0.5, 12, GOLD_D, n.x, top + 0.04, n.z);
      k.box(0.08, 0.07, 0.34, GOLD, n.x, top + 0.07, n.z, 0, yawOut);
      k.box(0.34, 0.07, 0.08, GOLD, n.x, top + 0.07, n.z, 0, yawOut);
      break;
    case 'bad':
      k.cyl(0.05, 0.8, 0.8, 12, GOLD_D, n.x, top + 0.03, n.z);
      k.box(0.46, 0.07, 0.12, hex('#7a0f18'), n.x, top + 0.07, n.z, 0, yawOut + Math.PI / 2);
      break;
    case 'damage':
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        k.cyl(0.32, 0, 0.18, 4, DARK, n.x + Math.cos(a) * 0.28, top + 0.16, n.z + Math.sin(a) * 0.28);
      }
      k.cyl(0.4, 0, 0.2, 4, DARK, n.x, top + 0.2, n.z);
      break;
    case 'heal':
      k.box(0.7, 0.07, 0.22, WHITE, n.x, top + 0.04, n.z, 0, yawOut);
      k.box(0.22, 0.07, 0.7, WHITE, n.x, top + 0.04, n.z, 0, yawOut);
      break;
    case 'start': {
      const [fx, fz] = rot(n.x, n.z, yawOut, 0, TILE_RADIUS * 0.82);
      k.cyl(1.9, 0.06, 0.08, 6, WHITE, fx, top + 0.95, fz);
      k.box(0.06, 0.45, 0.7, hex('#ff5a5f'), fx, top + 1.65, fz, 0, yawOut + Math.PI / 2 + 0.0, 0);
      k.cyl(0.04, 0.9, 0.9, 6, WHITE, n.x, top + 0.02, n.z, 0, Math.PI / 6);
      break;
    }
    case 'item': {
      // gift box at the rim (players stand in the middle)
      const [gx, gz] = rot(n.x, n.z, yawOut, 0, TILE_RADIUS * 0.55);
      const sz = 0.46, ry = yawOut + 0.5;
      k.box(sz, sz, sz, hex('#e8407a'), gx, top + sz / 2, gz, 0, ry);
      k.box(sz + 0.02, sz + 0.02, 0.1, GOLD, gx, top + sz / 2, gz, 0, ry);
      k.box(0.1, sz + 0.02, sz + 0.02, GOLD, gx, top + sz / 2, gz, 0, ry);
      k.box(0.2, 0.12, 0.08, GOLD, gx, top + sz + 0.06, gz, 0, ry + 0.6, 0.5);
      k.box(0.2, 0.12, 0.08, GOLD, gx, top + sz + 0.06, gz, 0, ry - 0.6, -0.5);
      break;
    }
    case 'special': {
      // glowing pedestal at the rim; the rotating star above it is animated by BoardView
      const [px, pz] = rot(n.x, n.z, yawOut, 0, TILE_RADIUS * 0.58);
      const c = hex(SPECIAL_COLORS[n.special ?? ''] ?? '#ff4fd8');
      k.cyl(0.5, 0.42, 0.56, 6, WHITE, px, top + 0.25, pz, 0, Math.PI / 6);
      k.cyl(0.08, 0.5, 0.5, 6, c, px, top + 0.54, pz, 0, Math.PI / 6);
      k.cyl(0.04, 1.2, 1.2, 6, c, n.x, top + 0.02, n.z, 0, Math.PI / 6);
      k.cyl(0.05, 0.8, 0.8, 6, TILE_COLORS.special, n.x, top + 0.03, n.z, 0, Math.PI / 6);
      break;
    }
    case 'cannon': {
      // target rings + a powder keg
      k.cyl(0.04, 1.15, 1.15, 12, hex('#ff8a2a'), n.x, top + 0.02, n.z);
      k.cyl(0.05, 0.82, 0.82, 12, DARK, n.x, top + 0.03, n.z);
      k.cyl(0.06, 0.42, 0.42, 12, hex('#ff8a2a'), n.x, top + 0.04, n.z);
      const [gx, gz] = rot(n.x, n.z, yawOut, 0.62, -TILE_RADIUS * 0.45);
      k.cyl(0.5, 0.36, 0.42, 8, hex('#8c5a32'), gx, top + 0.25, gz);
      k.cyl(0.06, 0.44, 0.44, 8, DARK, gx, top + 0.38, gz);
      k.cyl(0.06, 0.44, 0.44, 8, DARK, gx, top + 0.12, gz);
      break;
    }
    case 'shop': {
      // market stall beside the tile, facing it (collider for the counter lives in shared/level.ts)
      const st = stallPose(n);
      const P = (lx: number, lz: number) => rot(st.x, st.z, st.yaw, lx, lz);
      const wood = hex('#a8713f'), woodD = hex('#7a4d27');
      const ch = STALL.hy * 2;
      let [x, z] = P(0, 0);
      k.box(STALL.hx * 2, ch, STALL.hz * 2, wood, x, st.y + ch / 2, z, 0, st.yaw);
      [x, z] = P(0, STALL.hz + 0.02);
      k.box(STALL.hx * 2 + 0.1, 0.08, 0.12, woodD, x, st.y + ch, z, 0, st.yaw);
      for (const [lx, lz] of [[-STALL.hx, -STALL.hz], [STALL.hx, -STALL.hz], [-STALL.hx, STALL.hz], [STALL.hx, STALL.hz]]) {
        [x, z] = P(lx, lz);
        k.box(0.1, 2.3, 0.1, woodD, x, st.y + 1.15, z, 0, st.yaw);
      }
      // striped awning, sloping down towards the tile
      const stripes = 6;
      for (let i = 0; i < stripes; i++) {
        const lx = -STALL.hx - 0.1 + (i + 0.5) * ((STALL.hx + 0.1) * 2 / stripes);
        [x, z] = P(lx, 0.05);
        k.box((STALL.hx + 0.1) * 2 / stripes, 0.06, STALL.hz * 2 + 0.5, i % 2 ? WHITE : TILE_COLORS.shop, x, st.y + 2.3, z, 0.28, st.yaw);
      }
      // goods on the counter
      const goods = [hex('#e8407a'), hex('#2fd4c4'), GOLD, hex('#7ccf5a')];
      goods.forEach((c, i) => {
        [x, z] = P(-0.6 + i * 0.4, 0.05);
        if (i % 2) k.cyl(0.26, 0.2, 0.2, 7, c, x, st.y + ch + 0.13, z);
        else k.box(0.24, 0.24, 0.24, c, x, st.y + ch + 0.12, z, 0, st.yaw + i);
      });
      // small coin sign above
      [x, z] = P(0, STALL.hz + 0.28);
      k.cyl(0.06, 0.5, 0.5, 10, GOLD, x, st.y + 2.55, z, Math.PI / 2, st.yaw);
      break;
    }
  }
}

/** Static board geometry, merged into one mesh. */
function buildBoardMesh(scene: Scene, board: BoardDef, level: Level): Mesh {
  const parts: Mesh[] = [];
  const gated = (a: number, b: number) => !!board.gates?.some((g) => g.from === a && g.to === b);
  for (const n of board.nodes) {
    const h = n.y - n.baseY;
    const col = MeshBuilder.CreateCylinder('col', { height: h, diameter: TILE_RADIUS * 2, tessellation: 6 }, scene);
    parts.push(place(paintFlat(col, STONE_DARK), n.x, n.baseY + h / 2, n.z, Math.PI / 6));
    const rim = MeshBuilder.CreateCylinder('rim', { height: 0.08, diameter: TILE_RADIUS * 2 + 0.08, tessellation: 6 }, scene);
    parts.push(place(paintFlat(rim, STONE, 0.03), n.x, n.y - 0.03, n.z, Math.PI / 6));
    const top = MeshBuilder.CreateCylinder('top', { height: 0.06, diameter: TILE_RADIUS * 1.6, tessellation: 6 }, scene);
    parts.push(place(paintFlat(top, TILE_COLORS[n.type], 0.04), n.x, n.y + 0.02, n.z, Math.PI / 6));

    // stepping stones towards each successor
    for (const id of n.next) {
      const o = board.nodes[id];
      if (gated(n.id, id) || n.type === 'graveyard') continue; // drawbridge / walkway: no stones in the air
      const steps = Math.max(1, Math.floor(Math.hypot(o.x - n.x, o.z - n.z) / 1.6) - 1);
      for (let i = 1; i <= steps; i++) {
        const t = i / (steps + 1);
        const x = n.x + (o.x - n.x) * t, z = n.z + (o.z - n.z) * t;
        const ly = n.y + (o.y - n.y) * t;
        const y = levelSurface(level, x, z, ly + 1.2);
        if (y < ly - 2.5) continue; // nothing to rest on (gap, water far below)
        const s = MeshBuilder.CreateCylinder('step', { height: 0.12, diameter: 0.5, tessellation: 5 }, scene);
        parts.push(place(paintFlat(s, STONE, 0.1), x, y + 0.04, z, i));
      }
    }

    decorateTile(scene, n, parts);
    if (n.type === 'graveyard') {
      for (let i = 0; i < 3; i++) {
        const a = Math.PI * 0.75 + i * 0.75;
        const stone = MeshBuilder.CreateBox('grave', { width: 0.45, height: 0.6 + (i % 2) * 0.15, depth: 0.14 }, scene);
        const gx = n.x + Math.cos(a) * 1.7, gz = n.z + Math.sin(a) * 1.7;
        parts.push(place(paintFlat(stone, hex('#9aa0ad'), 0.1), gx, levelSurface(level, gx, gz, n.y + 1) + 0.25, gz, -a + Math.PI / 2));
      }
    }
  }
  const merged = Mesh.MergeMeshes(parts, true, true)!;
  merged.name = 'board';
  return merged;
}

export function makeTrophy(scene: Scene): TransformNode {
  const mat = new StandardMaterial('gold', scene);
  mat.diffuseColor = hex('#ffc531');
  mat.emissiveColor = hex('#6b4a00');
  mat.specularColor = hex('#fff2b0');
  mat.specularPower = 32;
  const root = new TransformNode('trophy', scene);
  const cup = MeshBuilder.CreateCylinder('cup', { height: 0.55, diameterTop: 0.75, diameterBottom: 0.3, tessellation: 8 }, scene);
  cup.position.y = 0.55;
  const stem = MeshBuilder.CreateCylinder('stem', { height: 0.3, diameter: 0.12, tessellation: 6 }, scene);
  stem.position.y = 0.15;
  const base = MeshBuilder.CreateCylinder('base', { height: 0.1, diameter: 0.5, tessellation: 8 }, scene);
  for (const sx of [-1, 1]) {
    const handle = MeshBuilder.CreateTorus('handle', { diameter: 0.32, thickness: 0.06, tessellation: 8 }, scene);
    handle.rotation.z = Math.PI / 2;
    handle.position.set(sx * 0.38, 0.58, 0);
    handle.parent = root;
    handle.material = mat;
    handle.convertToFlatShadedMesh();
  }
  for (const m of [cup, stem, base]) { m.parent = root; m.material = mat; m.convertToFlatShadedMesh(); }
  return root;
}

function makeArrow(scene: Scene, mat: StandardMaterial): Mesh {
  const shaft = MeshBuilder.CreateBox('shaft', { width: 0.22, height: 0.08, depth: 0.55 }, scene);
  shaft.position.z = -0.2;
  shaft.bakeCurrentTransformIntoVertices();
  const head = MeshBuilder.CreateCylinder('head', { height: 0.08, diameter: 0.7, tessellation: 3 }, scene);
  head.rotation.y = -Math.PI / 2;
  head.position.z = 0.25;
  head.bakeCurrentTransformIntoVertices();
  const arrow = Mesh.MergeMeshes([shaft, head], true)!;
  arrow.material = mat;
  arrow.isPickable = false;
  return arrow;
}

/** Number billboard (dice result / moves left) above the active player. */
class NumberBillboard {
  readonly mesh: Mesh;
  private tex: DynamicTexture;
  private value = -1;
  constructor(scene: Scene) {
    this.tex = new DynamicTexture('num', { width: 128, height: 128 }, scene, false);
    this.tex.hasAlpha = true;
    const mat = new StandardMaterial('numMat', scene);
    mat.diffuseTexture = this.tex;
    mat.emissiveColor = Color3.White();
    mat.disableLighting = true;
    mat.useAlphaFromDiffuseTexture = true;
    mat.backFaceCulling = false;
    this.mesh = MeshBuilder.CreatePlane('numPlane', { size: 0.9 }, scene);
    this.mesh.material = mat;
    this.mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.mesh.isPickable = false;
  }
  set(n: number) {
    if (n === this.value) return;
    this.value = n;
    const ctx = this.tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(64, 64, 58, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1b2a3a';
    ctx.font = 'bold 84px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(n), 64, 70);
    this.tex.update();
  }
}

export class BoardView {
  private board: BoardDef;
  private trophy: TransformNode;
  private trophyPop = new Spring(4, 0.35, 1);
  private trophyTile = -1;
  private trophyPos = { x: 0, y: 0, z: 0 };
  private dice: Mesh;
  private diceSpin = 0;
  private number: NumberBillboard;
  private numberPop = new Spring(5, 0.3, 0);
  private arrows: Mesh[] = [];
  private arrowMat: StandardMaterial;
  private arrowHiMat: StandardMaterial;
  private t = 0;
  /** fastest route to the trophy: pooled golden arrows */
  private pathArrows: Mesh[] = [];
  private pathMat: StandardMaterial;
  private pathKey = '';
  private pathLen = 0;

  private mesh: Mesh | null = null;
  private shadow: ShadowGenerator;
  private blocked: readonly string[] = [];
  /** rotating stars above the special tiles */
  private stars: Mesh[] = [];
  private starMats: StandardMaterial[] = [];
  private starY: number[] = [];

  constructor(scene: Scene, level: Level, shadow: ShadowGenerator, staticMat: StandardMaterial) {
    this.board = level.board;
    this.shadow = shadow;

    this.trophy = makeTrophy(scene);
    this.trophy.setEnabled(false);
    for (const m of this.trophy.getChildMeshes()) shadow.addShadowCaster(m, false);

    this.dice = createDieMesh(scene, 'floatingDie');
    this.dice.setEnabled(false);
    shadow.addShadowCaster(this.dice, false);

    this.number = new NumberBillboard(scene);
    this.number.mesh.setEnabled(false);

    this.arrowMat = new StandardMaterial('arrow', scene);
    this.arrowMat.diffuseColor = Color3.White();
    this.arrowMat.emissiveColor = new Color3(0.4, 0.4, 0.4);
    this.arrowHiMat = new StandardMaterial('arrowHi', scene);
    this.arrowHiMat.diffuseColor = hex('#ffd34d');
    this.arrowHiMat.emissiveColor = hex('#806010');
    for (let i = 0; i < 3; i++) { const a = makeArrow(scene, this.arrowMat); a.setEnabled(false); this.arrows.push(a); }

    this.pathMat = new StandardMaterial('pathArrow', scene);
    this.pathMat.diffuseColor = hex('#ffd34d');
    this.pathMat.emissiveColor = hex('#c48a00');
    this.pathMat.specularColor = Color3.Black();
    this.pathMat.alpha = 0.92;
    this.setLevel(level, staticMat);
  }

  /** (Re)build the static board for a level; the old board's meshes are disposed. */
  setLevel(level: Level, staticMat: StandardMaterial) {
    const scene = this.trophy.getScene();
    if (this.mesh) { this.shadow.removeShadowCaster(this.mesh); this.mesh.dispose(); }
    for (const s of this.stars) { this.shadow.removeShadowCaster(s); s.dispose(); }
    for (const m of this.starMats) m.dispose();
    this.stars = []; this.starMats = []; this.starY = [];
    this.board = level.board;
    const mesh = buildBoardMesh(scene, level.board, level);
    mesh.material = staticMat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    this.shadow.addShadowCaster(mesh, false);
    this.mesh = mesh;
    for (const n of level.board.nodes) {
      if (n.type !== 'special') continue;
      const o = tileOutward(n);
      const [px, pz] = rot(n.x, n.z, Math.atan2(o.x, o.z), 0, TILE_RADIUS * 0.58);
      const mat = new StandardMaterial('starMat', scene);
      const c = hex(SPECIAL_COLORS[n.special ?? ''] ?? '#ff4fd8');
      mat.diffuseColor = c;
      mat.emissiveColor = c.scale(0.75);
      mat.specularColor = Color3.Black();
      const star = createStar(scene, 0.32, 0.14, 0.12);
      star.material = mat;
      star.position.set(px, n.y + 1.05, pz);
      star.isPickable = false;
      this.shadow.addShadowCaster(star, false);
      this.stars.push(star);
      this.starY.push(star.position.y);
      this.starMats.push(mat);
    }
    this.trophyTile = -1;
    this.trophy.setEnabled(false);
    this.blocked = [];
    this.pathKey = '';
    for (const a of this.pathArrows) a.setEnabled(false);
  }

  /** map gates closed right now: the trophy route avoids them */
  setBlocked(blocked: readonly string[]) {
    this.blocked = blocked;
    this.pathKey = '';
  }

  node(id: number): BoardNode { return this.board.nodes[id]; }

  /** Highlight the fastest way from `from` to the trophy. Returns the number of moves (0 = none). */
  setTrophyPath(from: number, to: number): number {
    const key = `${from}>${to}`;
    if (key === this.pathKey) return this.pathLen;
    this.pathKey = key;
    const path = from >= 0 && to >= 0 && from !== to ? shortestPath(this.board, from, to, this.blocked) : [];
    this.pathLen = Math.max(0, path.length - 1);
    // one arrow on each tile of the route (except the goal), at the edge towards the next tile
    const need = Math.max(0, path.length - 1);
    while (this.pathArrows.length < need) {
      const a = makeArrow(this.trophy.getScene(), this.pathMat);
      a.scaling.setAll(0.75);
      this.pathArrows.push(a);
    }
    this.pathArrows.forEach((a, i) => {
      a.setEnabled(i < need);
      if (i >= need) return;
      const n = this.board.nodes[path[i]], o = this.board.nodes[path[i + 1]];
      const dx = o.x - n.x, dz = o.z - n.z, l = Math.hypot(dx, dz) || 1;
      a.position.set(n.x + (dx / l) * 0.62, n.y + 0.12, n.z + (dz / l) * 0.62);
      a.rotation.y = Math.atan2(dx, dz);
    });
    return this.pathLen;
  }

  setTrophyTile(tile: number) {
    if (tile === this.trophyTile) return;
    const first = this.trophyTile === -1;
    this.trophyTile = tile;
    this.trophy.setEnabled(tile >= 0);
    if (tile < 0) return;
    const n = this.board.nodes[tile];
    this.trophyPos = { x: n.x, y: n.y + 2.1, z: n.z };
    if (!first) { this.trophyPop.x = 0; this.trophyPop.v = 0; }
  }

  /** Index into `choices` best matching the look direction. */
  pickChoice(from: number, choices: number[], yaw: number): number {
    const f = this.board.nodes[from];
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    let best = 0, bestDot = -Infinity;
    choices.forEach((c, i) => {
      const n = this.board.nodes[c];
      const dx = n.x - f.x, dz = n.z - f.z, l = Math.hypot(dx, dz) || 1;
      const d = (dx * fx + dz * fz) / l;
      if (d > bestDot) { bestDot = d; best = i; }
    });
    return best;
  }

  /** Per frame: animated props + turn indicators. */
  update(dt: number, s: {
    activePos: { x: number; y: number; z: number } | null;
    rolling: boolean;
    number: number; // dice / moves left, 0 = hidden
    forkFrom: number; // tile id or -1
    choices: number[];
    selected: number; // index or -1
  }) {
    this.t += dt;
    this.stars.forEach((st, i) => {
      st.rotation.y = this.t * 1.8 + i;
      st.position.y = this.starY[i] + Math.sin(this.t * 2.2 + i) * 0.08;
    });
    // a pulse runs along the route towards the trophy
    for (let i = 0; i < this.pathArrows.length; i++) {
      const a = this.pathArrows[i];
      if (!a.isEnabled()) break;
      const wave = Math.max(0, Math.sin(this.t * 4 - i * 0.7));
      a.scaling.setAll(0.7 + wave * 0.25);
    }
    if (this.trophyTile >= 0) {
      const pop = this.trophyPop.update(dt);
      this.trophy.position.set(this.trophyPos.x, this.trophyPos.y + Math.sin(this.t * 2) * 0.12, this.trophyPos.z);
      this.trophy.rotation.y += dt * 1.4;
      this.trophy.scaling.setAll(Math.max(0.01, pop));
    }

    const a = s.activePos;
    this.dice.setEnabled(!!a && s.rolling);
    if (a && s.rolling) {
      this.diceSpin += dt;
      this.dice.position.set(a.x, a.y + 1.75 + Math.sin(this.t * 5) * 0.08, a.z);
      this.dice.rotationQuaternion = null;
      this.dice.rotation.set(this.diceSpin * 2.1, this.diceSpin * 1.7, this.diceSpin * 1.3);
    }

    const showNum = !!a && !s.rolling && s.number > 0;
    if (showNum && !this.number.mesh.isEnabled()) { this.numberPop.x = 0.2; this.numberPop.v = 6; }
    this.number.mesh.setEnabled(showNum);
    if (showNum && a) {
      this.number.set(s.number);
      this.numberPop.target = 1;
      this.number.mesh.position.set(a.x, a.y + 1.85, a.z);
      this.number.mesh.scaling.setAll(Math.max(0.05, this.numberPop.update(dt)));
    }

    for (let i = 0; i < this.arrows.length; i++) {
      const arrow = this.arrows[i];
      const on = s.forkFrom >= 0 && i < s.choices.length;
      arrow.setEnabled(on);
      if (!on) continue;
      const f = this.board.nodes[s.forkFrom], n = this.board.nodes[s.choices[i]];
      const dx = n.x - f.x, dz = n.z - f.z, l = Math.hypot(dx, dz) || 1;
      const hi = i === s.selected;
      const bob = hi ? Math.sin(this.t * 8) * 0.12 : 0;
      arrow.position.set(f.x + (dx / l) * (1.9 + bob), f.y + 0.35, f.z + (dz / l) * (1.9 + bob));
      arrow.rotation.y = Math.atan2(dx, dz);
      const sc = damp(arrow.scaling.x, hi ? 1.35 : 0.9, 18, dt);
      arrow.scaling.setAll(sc);
      arrow.material = hi ? this.arrowHiMat : this.arrowMat;
    }
  }
}
