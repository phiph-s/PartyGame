import { Color3, Matrix, Mesh, MeshBuilder, StandardMaterial, Vector3, VertexData } from '@babylonjs/core';
import { ARENA_ORIGIN, type ArenaObject } from '@party/shared/minigames/types.ts';
import { MAZE, cLv, floorY, mazeCellAt, mazeOf, type MazeLayout } from '@party/shared/minigames/maze.ts';
import { EYE_OFFSET } from '@party/shared/movement.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/** merged geometry buffer (flat-shaded boxes / prisms with vertex colours) */
class Geo {
  pos: number[] = []; nrm: number[] = []; col: number[] = []; idx: number[] = [];
  private m = new Matrix();
  private v = new Vector3();
  private n = new Vector3();

  private quad(p: Vector3[], n: Vector3, r: number, g: number, b: number, a: number) {
    // Babylon front faces: cross(p1 − p0, p2 − p0) points against the normal
    const ex = p[1].subtract(p[0]), ey = p[2].subtract(p[0]);
    const flip = Vector3.Dot(Vector3.Cross(ex, ey), n) > 0;
    const k = n.y > 0.5 ? 1 : n.y < -0.5 ? 0.6 : 0.8 + 0.07 * n.x + 0.04 * n.z;
    const base = this.pos.length / 3;
    for (const q of p) {
      this.pos.push(q.x, q.y, q.z);
      this.nrm.push(n.x, n.y, n.z);
      this.col.push(r * k, g * k, b * k, a);
    }
    if (flip) this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** an arena object (box, or prism with `tess` corners) in world space */
  add(o: ArenaObject, alpha = 1, skipBottom = true) {
    Matrix.RotationYawPitchRollToRef(o.yaw ?? 0, o.pitch ?? 0, 0, this.m);
    const c = Color3.FromHexString(o.color);
    const tr = (x: number, y: number, z: number) => {
      Vector3.TransformCoordinatesFromFloatsToRef(x, y, z, this.m, this.v);
      return new Vector3(this.v.x + o.x, this.v.y + o.y, this.v.z + o.z);
    };
    const dir = (x: number, y: number, z: number) => {
      Vector3.TransformNormalFromFloatsToRef(x, y, z, this.m, this.n);
      return this.n.clone();
    };
    const { hx, hy, hz } = o;
    if (o.kind === 'box') {
      const faces: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      for (const [fx, fy, fz] of faces) {
        if (skipBottom && fy === -1) continue;
        // two axes spanning the face
        const u = fx ? [0, 1, 0] : [1, 0, 0], w = fz ? [0, 1, 0] : fx ? [0, 0, 1] : [0, 0, 1];
        const cs: Vector3[] = [];
        for (const [su, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const lx = fx * hx + su * u[0] * hx + sw * w[0] * hx;
          const ly = fy * hy + su * u[1] * hy + sw * w[1] * hy;
          const lz = fz * hz + su * u[2] * hz + sw * w[2] * hz;
          cs.push(tr(lx, ly, lz));
        }
        this.quad(cs, dir(fx, fy, fz), c.r, c.g, c.b, alpha);
      }
      return;
    }
    const n = o.tess ?? 12, r = hx;
    const ring = (y: number) => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return [Math.cos(a) * r, y, -Math.sin(a) * r]; });
    const top = ring(hy), bot = ring(-hy);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, am = ((i + 0.5) / n) * Math.PI * 2;
      this.quad([tr(...(bot[i] as [number, number, number])), tr(...(bot[j] as [number, number, number])), tr(...(top[j] as [number, number, number])), tr(...(top[i] as [number, number, number]))], dir(Math.cos(am), 0, -Math.sin(am)), c.r, c.g, c.b, alpha);
    }
    // caps as fans of quads (degenerate last corner)
    const cap = (ps: number[][], ny: number) => {
      const ctr = tr(0, ny * hy, 0);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.quad([ctr, tr(...(ps[i] as [number, number, number])), tr(...(ps[j] as [number, number, number])), ctr], dir(0, ny, 0), c.r, c.g, c.b, alpha);
      }
    };
    cap(top, 1);
    if (!skipBottom) cap(bot, -1);
  }

  mesh(name: string, ctx: MgViewContext, mat: StandardMaterial): Mesh | null {
    if (!this.idx.length) return null;
    const m = new Mesh(name, ctx.scene);
    const vd = new VertexData();
    vd.positions = this.pos; vd.normals = this.nrm; vd.colors = this.col; vd.indices = this.idx;
    vd.applyToMesh(m, false);
    m.material = mat;
    m.isPickable = false;
    m.receiveShadows = true;
    m.freezeWorldMatrix();
    return m;
  }
}

/**
 * Labyrinth view: the maze itself (walls/floors/ramps per storey merged into one mesh each),
 * glowing pads, the golden goal beam, HUD with storey + remaining path distance.
 */
export function createMazeView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let L: MazeLayout | null = null;
  let padMat: StandardMaterial | null = null, glowMat: StandardMaterial | null = null, beamMat: StandardMaterial | null = null;
  let beam: Mesh | null = null;
  let finished: number[] = [];
  let t = 0;

  const mat = (ctx: MgViewContext, name: string) => {
    const m = new StandardMaterial(name, ctx.scene);
    m.diffuseColor = Color3.White();
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    mats.push(m);
    return m;
  };

  return {
    mount(ctx) {
      L = mazeOf(ctx.arena);
      const groups = new Map<string, Geo>();
      const geo = (k: string) => { let g = groups.get(k); if (!g) { g = new Geo(); groups.set(k, g); } return g; };
      for (const o of ctx.arena.objects) {
        if (o.visible !== false || !o.tag) continue;
        if (o.tag.startsWith('mzL')) geo(o.tag).add(o, 1, false); // with undersides: upper floors are ceilings when you look up
        else if (o.tag === 'mzD') geo('deco').add(o);
        else if (o.tag === 'mzJ' || o.tag === 'mzS') geo('pads').add(o);
      }
      // translucent columns above the jump pads (shows the way up)
      for (const p of L.pads) {
        if (!p.on) continue;
        const x = ARENA_ORIGIN.x + (p.x - (MAZE.n - 1) / 2) * MAZE.cell, z = ARENA_ORIGIN.z + (p.z - (MAZE.n - 1) / 2) * MAZE.cell;
        geo('glow').add({ kind: 'cyl', x, y: floorY(p.lv) + MAZE.storey / 2 + 0.3, z, hx: MAZE.padR * 0.9, hy: MAZE.storey / 2 + 0.3, hz: 0, tess: 6, color: '#ff7fbf' }, 1, true);
      }
      const solid = mat(ctx, 'mzMat');
      // lift the walls facing away from the sun (tall corridors would be nearly black otherwise)
      solid.emissiveColor = new Color3(0.3, 0.3, 0.3);
      for (const [k, g] of groups) {
        if (k === 'pads' || k === 'glow') continue;
        const m = g.mesh('mz_' + k, ctx, solid);
        if (m) own.push(m);
      }
      padMat = mat(ctx, 'mzPad');
      padMat.emissiveColor = new Color3(0.5, 0.5, 0.5);
      const pm = groups.get('pads')?.mesh('mz_pads', ctx, padMat);
      if (pm) own.push(pm);
      glowMat = mat(ctx, 'mzGlow');
      glowMat.disableLighting = true;
      glowMat.emissiveColor = Color3.White();
      glowMat.alpha = 0.18;
      glowMat.backFaceCulling = false;
      const gm = groups.get('glow')?.mesh('mz_glow', ctx, glowMat);
      if (gm) { gm.receiveShadows = false; own.push(gm); }
      // --- golden beam over the goal: visible from afar and through every gap ---
      beamMat = mat(ctx, 'mzBeam');
      beamMat.disableLighting = true;
      beamMat.emissiveColor = Color3.FromHexString('#ffe08a');
      beamMat.alpha = 0.3;
      beamMat.backFaceCulling = false;
      const top = floorY(MAZE.levels - 1);
      beam = MeshBuilder.CreateCylinder('mzBeam', { diameterTop: MAZE.goalR * 1.6, diameterBottom: MAZE.goalR * 2.2, height: 70, tessellation: 6, cap: 0 }, ctx.scene);
      beam.position.set(ARENA_ORIGIN.x, top + 35, ARENA_ORIGIN.z);
      beam.material = beamMat;
      beam.isPickable = false;
      own.push(beam);
      const core = MeshBuilder.CreateCylinder('mzBeamCore', { diameter: 0.5, height: 70, tessellation: 6, cap: 0 }, ctx.scene);
      core.parent = beam;
      const coreMat = mat(ctx, 'mzBeamCore');
      coreMat.disableLighting = true;
      coreMat.emissiveColor = Color3.FromHexString('#fff6d0');
      coreMat.alpha = 0.55;
      core.material = coreMat;
      core.isPickable = false;
      own.push(core);
    },

    state(_ctx, s) {
      finished = (s as { f?: number[] }).f ?? [];
    },

    event(ctx, e) {
      const ev = e as { k: string; id: number; place?: number; x: number; y: number; z: number };
      const at = { x: ev.x, y: ev.y, z: ev.z };
      const me = ctx.isLocal(ev.id);
      if (ev.k === 'jump') ctx.audio.play('hop', { at, gain: me ? 0.9 : 0.5, pitch: 0.6 });
      else if (ev.k === 'dash') ctx.audio.play('turbo', { at, gain: me ? 0.8 : 0.4 });
      else if (ev.k === 'finish') {
        if (!finished.includes(ev.id)) finished = [...finished, ev.id];
        ctx.effects.confetti(at);
        // local players get their trophy in their SeatView
        if (!me) ctx.audio.play(ev.place === 1 ? 'trophy' : 'coin', { gain: 0.6 });
      }
    },

    update(_ctx, dt) {
      t += dt;
      if (padMat) { const k = 0.35 + 0.25 * Math.sin(t * 5); padMat.emissiveColor.set(k, k, k); }
      if (glowMat) glowMat.alpha = 0.12 + 0.06 * Math.sin(t * 3);
      if (beam && beamMat) { beam.rotation.y = t * 0.5; beamMat.alpha = 0.24 + 0.08 * Math.sin(t * 2.5); }
    },

    seat(): SeatView {
      // per player: own push / finish sounds and the "level + distance to the goal" line
      let hudCell = -1, hudT = 0;
      return {
        event(sc, e) {
          const ev = e as { k: string; id: number };
          if (ev.id !== sc.myId) return;
          if (ev.k === 'push') sc.audio.play('hop', { gain: 0.5, pitch: 1.2 });
          else if (ev.k === 'finish') sc.audio.play('trophy', { gain: 1 });
        },
        update(_sc, dt) { hudT -= dt; },
        hud(sc) {
          const place = finished.indexOf(sc.myId);
          if (place >= 0) return `🏁 Im Ziel – Platz ${place + 1}!`;
          if (sc.meta().out.includes(sc.myId)) return 'Ausgeschieden – schau den anderen zu.';
          if (sc.playTime() < 0) return 'Finde den Weg nach oben zum goldenen Lichtstrahl!';
          if (!L) return '';
          // cell lookup ~10× per second is plenty
          if (hudT <= 0) {
            hudT = 0.1;
            const p = sc.eye().pos;
            const c = mazeCellAt(L, p.x, p.y - EYE_OFFSET, p.z);
            if (c >= 0) hudCell = c;
          }
          if (hudCell < 0) return '';
          const m = Math.max(5, Math.round((L.dist[hudCell] * MAZE.cell) / 5) * 5);
          const lead = finished.length ? ` · ${finished.length} im Ziel` : '';
          return `Ebene ${cLv(hudCell) + 1}/${MAZE.levels} · Ziel noch ~${m} m${lead}`;
        },
      };
    },

    dispose() {
      for (const m of own) m.dispose();
      own.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
      L = null; beam = null; padMat = null; glowMat = null; beamMat = null;
      finished = [];
    },
  };
}
