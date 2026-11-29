import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3, VertexBuffer, type Scene } from '@babylonjs/core';
import { Spring } from '@party/shared/spring.ts';
import { PAIRS, PAIRS_N, PAIR_SHAPES, pairColor, pairLabel, pairShape, pairTilePos, type PairShape } from '@party/shared/minigames/pairs.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Paare finden view: every tile gets a card that flips up (front = symbol colour) plus a hovering,
 * spinning low-poly symbol. Open tiles get a frame in the owner's colour, matched pairs glow in
 * the finder's colour.
 * Split-screen: own match / miss sounds and the HUD line per seat.
 */

interface PairsState { s: number[]; f: number[]; w: number[]; n: number }

interface Tile {
  x: number; z: number;
  card: TransformNode;
  front: Mesh;
  back: Mesh;
  frame: Mesh;
  sym: number;
  symMesh: Mesh | null;
  /** flip progress 0 (face down) .. 1 (face up) */
  p: number;
  target: number;
  scale: Spring;
  state: number;
  owner: number;
  pulse: number;
}

/** Prism from a radial outline: cylinder whose rim vertices are pushed to r(phi), phi = 0 right, pi/2 up. */
function radialPrism(scene: Scene, n: number, depth: number, r: (phi: number) => number): Mesh {
  const m = MeshBuilder.CreateCylinder('pairPrism', { diameter: 1, height: depth, tessellation: n }, scene);
  const pos = m.getVerticesData(VertexBuffer.PositionKind)!;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], z = pos[i + 2];
    const d = Math.hypot(x, z);
    if (d < 1e-4) continue;
    // after rotation.x = pi/2 a cap point (x, z) ends up at (x, -z)
    const k = r(Math.atan2(-z, x)) / 0.5 * (d / 0.5);
    pos[i] = x / d * 0.5 * k;
    pos[i + 2] = z / d * 0.5 * k;
  }
  m.setVerticesData(VertexBuffer.PositionKind, pos);
  m.rotation.x = Math.PI / 2;
  m.bakeCurrentTransformIntoVertices();
  return m;
}

function heartRadius(): (phi: number) => number {
  // sample the classic heart curve, polar around a point inside it
  const pts: [number, number][] = [];
  for (let k = 0; k < 720; k++) {
    const t = (k / 720) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 2;
    pts.push([Math.atan2(y, x), Math.hypot(x, y)]);
  }
  const maxR = Math.max(...pts.map((p) => p[1]));
  return (phi) => {
    let best = pts[0], bd = 9;
    for (const p of pts) {
      let d = Math.abs(p[0] - phi);
      if (d > Math.PI) d = Math.PI * 2 - d;
      if (d < bd) { bd = d; best = p; }
    }
    return (best[1] / maxR) * 0.52;
  };
}

function buildShape(scene: Scene, shape: PairShape): Mesh {
  let m: Mesh;
  switch (shape) {
    case 'star':
      m = radialPrism(scene, 10, 0.22, (phi) => {
        const k = Math.round((phi - Math.PI / 2) / (Math.PI / 5));
        return ((k % 2) + 2) % 2 === 0 ? 0.52 : 0.22;
      });
      break;
    case 'heart': m = radialPrism(scene, 28, 0.24, heartRadius()); break;
    case 'flower': m = radialPrism(scene, 30, 0.2, (phi) => 0.26 + 0.24 * (0.5 + 0.5 * Math.cos(5 * (phi - Math.PI / 2)))); break;
    case 'ring':
      m = MeshBuilder.CreateTorus('pairRing', { diameter: 0.74, thickness: 0.22, tessellation: 10 }, scene);
      m.rotation.x = Math.PI / 2;
      m.bakeCurrentTransformIntoVertices();
      break;
    case 'moon': {
      const path: Vector3[] = [];
      const n = 12;
      for (let i = 0; i <= n; i++) {
        const a = Math.PI * 0.25 + (i / n) * Math.PI * 1.5;
        path.push(new Vector3(Math.cos(a) * 0.32 + 0.05, Math.sin(a) * 0.32, 0));
      }
      m = MeshBuilder.CreateTube('pairMoon', { path, tessellation: 6, cap: Mesh.CAP_ALL, radiusFunction: (i) => 0.035 + 0.17 * Math.sin((i / n) * Math.PI) }, scene);
      break;
    }
    case 'diamond':
      m = MeshBuilder.CreatePolyhedron('pairGem', { type: 1, size: 0.36 }, scene);
      m.scaling.set(1, 1.45, 1);
      m.bakeCurrentTransformIntoVertices();
      break;
    case 'cube':
      m = MeshBuilder.CreateBox('pairCube', { size: 0.5 }, scene);
      m.rotation.set(Math.atan(1 / Math.SQRT2), 0, Math.PI / 4);
      m.bakeCurrentTransformIntoVertices();
      break;
    case 'pyramid':
      m = MeshBuilder.CreateCylinder('pairPyr', { diameterTop: 0, diameterBottom: 0.85, height: 0.8, tessellation: 4 }, scene);
      break;
    case 'plus': {
      const a = MeshBuilder.CreateBox('pairPlusA', { width: 0.8, height: 0.24, depth: 0.24 }, scene);
      const b = MeshBuilder.CreateBox('pairPlusB', { width: 0.24, height: 0.8, depth: 0.24 }, scene);
      m = Mesh.MergeMeshes([a, b], true)!;
      break;
    }
  }
  m.convertToFlatShadedMesh();
  m.isPickable = false;
  m.setEnabled(false);
  return m;
}

export function createPairsView(): MinigameView {
  const tiles: Tile[] = [];
  const mats: StandardMaterial[] = [];
  const meshes: Mesh[] = [];
  const nodes: TransformNode[] = [];
  const shapeMasters = new Map<PairShape, Mesh>();
  const symMats = new Map<number, StandardMaterial>();
  const frontMats = new Map<number, StandardMaterial>();
  const playerMats = new Map<string, StandardMaterial>();
  let st: PairsState | null = null;
  let clock = 0;
  let scene: Scene | null = null;
  let frontMatDefault: StandardMaterial | null = null;

  const mkMat = (s: Scene, hex: string, glow: number) => {
    const m = new StandardMaterial('pairMat', s);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(glow);
    m.specularColor = new Color3(0.25, 0.25, 0.25);
    mats.push(m);
    return m;
  };
  const playerMat = (hex: string) => {
    let m = playerMats.get(hex);
    if (!m) { m = mkMat(scene!, hex, 0.55); playerMats.set(hex, m); }
    return m;
  };
  const symMat = (sym: number) => {
    let m = symMats.get(sym);
    if (!m) {
      m = mkMat(scene!, pairColor(sym), 0.4);
      m.specularColor = new Color3(0.6, 0.6, 0.6);
      m.specularPower = 24;
      symMats.set(sym, m);
    }
    return m;
  };
  /** card front: pale version of the symbol colour */
  const frontMat = (sym: number) => {
    let m = frontMats.get(sym);
    if (!m) {
      const c = Color3.FromHexString(pairColor(sym));
      m = new StandardMaterial('pairFront', scene!);
      m.diffuseColor = Color3.Lerp(c, Color3.White(), 0.12).scale(0.85);
      m.emissiveColor = c.scale(0.22);
      m.specularColor = Color3.Black();
      mats.push(m);
      frontMats.set(sym, m);
    }
    return m;
  };

  const symMeshFor = (ctx: MgViewContext, t: Tile) => {
    if (t.symMesh || t.sym < 0) return t.symMesh;
    const master = shapeMasters.get(pairShape(t.sym));
    if (!master) return null;
    const m = master.clone('pairSym')!;
    m.material = symMat(t.sym);
    m.setEnabled(true);
    m.scaling.setAll(0.001);
    m.position.set(t.x, PAIRS.tileTop + 2.05, t.z);
    ctx.shadow.addShadowCaster(m, false);
    meshes.push(m);
    t.symMesh = m;
    return m;
  };

  const apply = (ctx: MgViewContext, s: PairsState) => {
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const sym = s.s[i] ?? -1;
      const f = s.f[i] ?? 0, w = s.w[i] ?? -1;
      if (sym >= 0 && t.sym !== sym) { t.sym = sym; t.front.material = frontMat(sym); }
      if (f !== 0 && t.sym >= 0) symMeshFor(ctx, t);
      t.target = f === 0 ? 0 : 1;
      if (f !== t.state || w !== t.owner) {
        t.pulse = 0;
        if (f === 1 || f === 2 || f === 3) {
          t.frame.material = playerMat(ctx.color(w));
          t.frame.setEnabled(true);
        } else t.frame.setEnabled(false);
        if (f === 3) t.front.material = playerMat(ctx.color(w));
        else if (t.sym >= 0) t.front.material = frontMat(t.sym);
      }
      t.state = f; t.owner = w;
    }
  };

  return {
    mount(ctx) {
      const s = ctx.scene;
      scene = s;
      for (const sh of PAIR_SHAPES) shapeMasters.set(sh, buildShape(s, sh));
      for (const m of shapeMasters.values()) meshes.push(m);
      const backMat = mkMat(s, '#fff1d6', 0.15);
      const backMat2 = mkMat(s, '#ffe2b8', 0.15);
      frontMatDefault = mkMat(s, '#ffffff', 0.2);
      const hw = PAIRS.half - 0.04;
      for (let i = 0; i < PAIRS_N; i++) {
        const p = pairTilePos(i);
        const card = new TransformNode('pairCard', s);
        card.position.set(p.x, PAIRS.tileTop + 0.04, p.z);
        nodes.push(card);
        const c = i % PAIRS.cols, r = Math.floor(i / PAIRS.cols);
        const back = MeshBuilder.CreateBox('pairBack', { width: hw * 2, height: 0.05, depth: hw * 2 }, s);
        back.material = (c + r) % 2 ? backMat2 : backMat;
        back.position.y = 0.025;
        back.parent = card;
        const front = MeshBuilder.CreateBox('pairFrontBox', { width: hw * 2, height: 0.05, depth: hw * 2 }, s);
        front.material = frontMatDefault;
        front.position.y = -0.025;
        front.parent = card;
        const frame = MeshBuilder.CreateTorus('pairFrame', { diameter: (PAIRS.half + 0.05) * 2 / Math.SQRT1_2, thickness: 0.14, tessellation: 4 }, s);
        frame.rotation.y = Math.PI / 4;
        frame.position.set(p.x, PAIRS.tileTop + 0.04, p.z);
        frame.isPickable = false;
        frame.setEnabled(false);
        for (const m of [back, front]) { m.isPickable = false; m.receiveShadows = true; }
        card.setEnabled(false);
        meshes.push(back, front, frame);
        tiles.push({ x: p.x, z: p.z, card, front, back, frame, sym: -1, symMesh: null, p: 0, target: 0, scale: new Spring(3, 0.45, 0), state: 0, owner: -1, pulse: 0 });
      }
    },

    state(ctx, s) {
      st = s as PairsState;
      apply(ctx, st);
    },

    event(ctx, e) {
      const ev = e as { k: string; i?: number; s?: number; id?: number; a?: number; b?: number; t?: number[]; first?: number };
      const mine = ev.id !== undefined && ctx.isLocal(ev.id);
      const at = (i: number) => ({ x: tiles[i].x, y: PAIRS.tileTop + 0.6, z: tiles[i].z });
      if (ev.k === 'flip' && ev.i !== undefined && ev.s !== undefined) {
        const t = tiles[ev.i];
        if (!t) return;
        // reveal right away (the state follows a moment later)
        if (t.sym !== ev.s) { t.sym = ev.s; t.front.material = frontMat(ev.s); }
        symMeshFor(ctx, t);
        t.target = 1;
        if (ev.id !== undefined && t.state === 0) { t.frame.material = playerMat(ctx.color(ev.id)); t.frame.setEnabled(true); }
        ctx.audio.play('reveal', { at: at(ev.i), gain: mine ? 0.7 : 0.4, pitch: 0.9 + (ev.s % 9) * 0.05 });
      } else if (ev.k === 'match' && ev.a !== undefined && ev.b !== undefined) {
        for (const i of [ev.a, ev.b]) {
          tiles[i].pulse = 0;
          ctx.effects.confetti({ x: tiles[i].x, y: PAIRS.tileTop, z: tiles[i].z });
        }
        if (!mine) ctx.audio.play('itemGet', { at: at(ev.b), gain: 0.5 });
      } else if (ev.k === 'miss' && ev.b !== undefined) {
        if (!mine) ctx.audio.play('click', { at: at(ev.b), gain: 0.3 });
      } else if (ev.k === 'back' && ev.t) {
        for (const i of ev.t) if (tiles[i]) tiles[i].target = 0;
        ctx.audio.play('hop', { at: at(ev.t[0]), gain: 0.25, pitch: 0.7 });
      }
    },

    update(_ctx, dt) {
      clock += dt;
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        // flip: ~0.35 s, a little lift in the middle
        const sp = dt / 0.35;
        t.p = t.target > t.p ? Math.min(t.target, t.p + sp) : Math.max(t.target, t.p - sp);
        const on = t.p > 0.001;
        if (t.card.isEnabled() !== on) t.card.setEnabled(on);
        if (on) {
          const e = t.p * t.p * (3 - 2 * t.p);
          t.card.rotation.z = e * Math.PI;
          t.card.position.y = PAIRS.tileTop + 0.04 + Math.sin(e * Math.PI) * 0.55;
        }
        if (t.target === 0 && t.p < 0.5 && t.frame.isEnabled()) t.frame.setEnabled(false);
        // symbol: pops up once the card is half way, smaller + lower when matched
        const matched = t.state === 3;
        t.scale.target = t.target === 1 && t.p > 0.5 ? (matched ? 0.72 : 1) : 0;
        t.scale.update(dt);
        if (t.symMesh) {
          const sc = Math.max(0, t.scale.x);
          const vis = sc > 0.01;
          if (t.symMesh.isEnabled() !== vis) t.symMesh.setEnabled(vis);
          if (vis) {
            t.symMesh.scaling.setAll(sc * 1.15);
            t.symMesh.position.set(t.x, PAIRS.tileTop + (matched ? 0.95 : 2.05) + Math.sin(clock * 2.2 + i) * 0.08, t.z);
            t.symMesh.rotation.y = clock * (matched ? 0.8 : 1.6) + i;
          }
        }
        // frame: pulsing while open, solid when matched, blinking on a wrong pair
        if (t.frame.isEnabled()) {
          t.pulse += dt;
          const k = t.state === 2 ? (Math.sin(t.pulse * 22) > 0 ? 1.08 : 0.94) : t.state === 1 ? 1 + Math.sin(clock * 6) * 0.03 : 1 + Math.max(0, 0.3 - t.pulse) * 0.6;
          t.frame.scaling.set(k, 1, k);
        }
      }
    },

    seat(): SeatView {
      return {
        event(sc, e) {
          const ev = e as { k: string; id?: number; a?: number; b?: number };
          if (ev.id !== sc.myId || ev.b === undefined) return;
          if (ev.k === 'match' && ev.a !== undefined) { sc.audio.play('coin', { gain: 0.9 }); sc.audio.play('itemGet', { gain: 0.7 }); }
          else if (ev.k === 'miss') sc.audio.play('coinLoss', { gain: 0.55 });
        },

        hud(ctx) {
          if (ctx.meta().out.includes(ctx.myId)) return 'Du schaust zu';
          const sc = ctx.meta().scores[ctx.myId] ?? 0;
          const found = Math.round(sc / 2);
          let open = 'Offen: –';
          if (st) {
            for (let i = 0; i < PAIRS_N; i++) {
              if (st.w[i] !== ctx.myId) continue;
              if (st.f[i] === 1 && st.s[i] >= 0) open = `Offen: ${pairLabel(st.s[i])}`;
              if (st.f[i] === 2) open = 'Leider falsch!';
            }
          }
          const ids = ctx.meta().participants;
          const scores = ctx.meta().scores;
          const rank = 1 + ids.filter((id) => (scores[id] ?? 0) > sc).length;
          const left = st ? ` · ${st.n} übrig` : '';
          return `${found} ${found === 1 ? 'Paar' : 'Paare'} · ${open}${ids.length > 1 ? ` · Platz ${rank}/${ids.length}` : ''}${left}`;
        },
      };
    },

    dispose(ctx) {
      for (const m of meshes) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      for (const n of nodes) n.dispose();
      for (const m of mats) m.dispose();
      meshes.length = 0; nodes.length = 0; mats.length = 0; tiles.length = 0;
      shapeMasters.clear(); symMats.clear(); frontMats.clear(); playerMats.clear();
    },
  };
}
