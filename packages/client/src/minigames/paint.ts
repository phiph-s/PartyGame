import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3, VertexBuffer, VertexData } from '@babylonjs/core';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { PAINT, paintCellAt, paintCellX, paintCellZ, paintLayoutFromArena } from '@party/shared/minigames/paint.ts';
import type { MgViewContext, MinigameView, SeatContext, SeatView } from './types.ts';

interface PaintState { g: string; p: number[]; b: [number, number, number][] }
interface Particle { mesh: Mesh; life: number; max: number; v: Vector3; size: number }
interface BucketSlot { node: TransformNode; ring: Mesh; id: number; x: number; z: number; active: boolean }

const NEUTRAL = Color3.FromHexString('#f2ede3');
const NEUTRAL2 = Color3.FromHexString('#e6dfd2');
const BLOCKED = Color3.FromHexString('#cfc7b8');

/**
 * Farbspur view: the whole grid is one mesh (4 vertices per cell) whose vertex colors are
 * rewritten when cells change owner. Own painting is predicted locally for instant feedback.
 * Split-screen: each local seat predicts its own cell, has its own splash flash and HUD line.
 */
export function createPaintView(): MinigameView {
  const n = PAINT.n, N = n * n;
  const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
  /** owner per cell as char code ('.', '#', '0'..'7') */
  const cur = new Uint8Array(N);
  /** play time until which a locally predicted cell ignores server state */
  const predUntil = new Float32Array(N);
  const shade = new Float32Array(N);
  let colors: Float32Array | null = null;
  let gridMesh: Mesh | null = null;
  let gridMat: StandardMaterial | null = null;
  let ids: number[] = [];
  let pcol: Color3[] = [];
  let pmats: StandardMaterial[] = [];
  const counts = new Int32Array(8);
  let st: PaintState | null = null;
  let colorsDirty = false;
  let root: TransformNode | null = null;
  const parts: Particle[] = [];
  let partNext = 0;
  const buckets: BucketSlot[] = [];
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let padTops: Mesh[] = [];
  let t = 0, padPulse = 0;

  const mk = (ctx: MgViewContext, hex: string | Color3, emissive: number, unlit = false) => {
    const m = new StandardMaterial('paintMat', ctx.scene);
    const c = typeof hex === 'string' ? Color3.FromHexString(hex) : hex;
    m.diffuseColor = c.clone();
    m.emissiveColor = c.scale(emissive);
    m.specularColor = new Color3(0.08, 0.08, 0.08);
    m.disableLighting = unlit;
    mats.push(m);
    return m;
  };

  const ownerIndex = (code: number) => (code >= 48 && code < 56 ? code - 48 : -1);

  const writeCell = (c: number, code: number) => {
    if (!colors) return;
    cur[c] = code;
    const o = ownerIndex(code);
    let col: Color3;
    if (code === 35) col = BLOCKED;
    else if (o >= 0 && pcol[o]) col = pcol[o];
    else col = (c + Math.floor(c / n)) % 2 ? NEUTRAL2 : NEUTRAL;
    const s = shade[c];
    for (let v = 0; v < 4; v++) {
      const b = (c * 4 + v) * 4;
      colors[b] = col.r * s; colors[b + 1] = col.g * s; colors[b + 2] = col.b * s; colors[b + 3] = 1;
    }
    colorsDirty = true;
  };

  const flush = () => {
    if (colorsDirty && gridMesh && colors) { gridMesh.updateVerticesData(VertexBuffer.ColorKind, colors); colorsDirty = false; }
  };

  const burst = (x: number, y: number, z: number, o: number, count: number, speed: number) => {
    const m = pmats[o];
    if (!m) return;
    for (let i = 0; i < count; i++) {
      const p = parts[partNext];
      partNext = (partNext + 1) % parts.length;
      const a = Math.random() * Math.PI * 2, s = speed * (0.4 + Math.random() * 0.8);
      p.v.set(Math.cos(a) * s, 2 + Math.random() * speed * 0.9, Math.sin(a) * s);
      p.life = p.max = 0.45 + Math.random() * 0.35;
      p.size = 0.09 + Math.random() * 0.12;
      p.mesh.material = m;
      p.mesh.position.set(x, y, z);
      p.mesh.scaling.setAll(p.size);
      p.mesh.setEnabled(true);
    }
  };

  const setupPlayers = (ctx: MgViewContext, list: number[]) => {
    if (list.length === ids.length && list.every((v, i) => v === ids[i])) return;
    ids = list.slice();
    for (const m of pmats) m.dispose();
    pmats = []; pcol = [];
    for (const id of ids) {
      const c = Color3.FromHexString(ctx.color(id) || '#ff5a5f');
      pcol.push(c);
      const m = new StandardMaterial('paintDrop', ctx.scene);
      m.diffuseColor = c.clone();
      m.emissiveColor = c.scale(0.45);
      m.specularColor = Color3.Black();
      pmats.push(m);
    }
    for (let c = 0; c < N; c++) writeCell(c, cur[c]);
  };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      root = new TransformNode('paintRoot', scene);
      // ---- the grid mesh ----
      const pos = new Float32Array(N * 12), nrm = new Float32Array(N * 12), idx = new Uint32Array(N * 6);
      const y = PAINT.floorY + 0.012, inset = 0.035, h = PAINT.cell / 2 - inset;
      for (let c = 0; c < N; c++) {
        const gx = c % n, gz = Math.floor(c / n);
        const cx = paintCellX(gx), cz = paintCellZ(gz);
        const quad = [cx - h, cz - h, cx + h, cz - h, cx + h, cz + h, cx - h, cz + h];
        for (let v = 0; v < 4; v++) {
          pos[c * 12 + v * 3] = quad[v * 2]; pos[c * 12 + v * 3 + 1] = y; pos[c * 12 + v * 3 + 2] = quad[v * 2 + 1];
          nrm[c * 12 + v * 3 + 1] = 1;
        }
        const b = c * 4;
        idx.set([b, b + 2, b + 1, b, b + 3, b + 2], c * 6);
        shade[c] = 0.96 + ((((c * 2654435761) >>> 0) / 4294967296) * 0.06);
      }
      gridMesh = new Mesh('paintGrid', scene);
      const vd = new VertexData();
      vd.positions = pos; vd.normals = nrm; vd.indices = idx;
      colors = new Float32Array(N * 16);
      vd.colors = colors;
      vd.applyToMesh(gridMesh, true);
      gridMat = new StandardMaterial('paintGridMat', scene);
      gridMat.diffuseColor = Color3.White();
      gridMat.specularColor = new Color3(0.05, 0.05, 0.05);
      gridMat.emissiveColor = new Color3(0.08, 0.08, 0.08);
      gridMat.backFaceCulling = false;
      gridMesh.material = gridMat;
      gridMesh.receiveShadows = true;
      gridMesh.isPickable = false;
      gridMesh.parent = root;
      // initial grid: blocked cells from the arena, rest unpainted
      const lay = paintLayoutFromArena(ctx.arena);
      // note: ctx.meta() is still null during mount (host sets it after setup) → players come with the first state
      const m0 = ctx.meta() as ReturnType<MgViewContext['meta']> | null;
      if (m0) setupPlayers(ctx, m0.participants);
      for (let c = 0; c < N; c++) writeCell(c, lay.blocked[c] ? 35 : 46);
      gridMesh.updateVerticesData(VertexBuffer.ColorKind, colors);
      colorsDirty = false;
      gridMesh.freezeWorldMatrix();

      // ---- paint droplets ----
      for (let i = 0; i < 90; i++) {
        const m = MeshBuilder.CreateIcoSphere('paintDrop', { radius: 1, subdivisions: 1, flat: true }, scene);
        m.isPickable = false;
        m.setEnabled(false);
        m.parent = root;
        own.push(m);
        parts.push({ mesh: m, life: 0, max: 1, v: new Vector3(), size: 0.1 });
      }

      // ---- paint buckets ----
      const tin = mk(ctx, '#c8d0dc', 0.15), rim = mk(ctx, '#8a93a3', 0.1);
      const goo = mk(ctx, '#ff4fa3', 0.5);
      const ringMat = mk(ctx, '#ff4fa3', 0.9, true);
      ringMat.alpha = 0.55;
      for (let i = 0; i < 6; i++) {
        const node = new TransformNode('paintBucket', scene);
        node.parent = root;
        const body = MeshBuilder.CreateCylinder('pbBody', { height: 0.62, diameterTop: 0.78, diameterBottom: 0.6, tessellation: 8 }, scene);
        body.material = tin; body.parent = node; body.position.y = 0.31;
        const band = MeshBuilder.CreateCylinder('pbBand', { height: 0.1, diameter: 0.8, tessellation: 8 }, scene);
        band.material = rim; band.parent = node; band.position.y = 0.56;
        const top = MeshBuilder.CreateCylinder('pbGoo', { height: 0.06, diameter: 0.7, tessellation: 8 }, scene);
        top.material = goo; top.parent = node; top.position.y = 0.6;
        const drip = MeshBuilder.CreateBox('pbDrip', { width: 0.14, height: 0.3, depth: 0.06 }, scene);
        drip.material = goo; drip.parent = node; drip.position.set(0.3, 0.45, 0); drip.rotation.z = -0.15;
        const handle = MeshBuilder.CreateTorus('pbHandle', { diameter: 0.72, thickness: 0.05, tessellation: 10 }, scene);
        handle.material = rim; handle.parent = node; handle.position.y = 0.62; handle.rotation.x = Math.PI / 2; handle.scaling.z = 1.2;
        const ring = MeshBuilder.CreateTorus('pbRing', { diameter: 1.5, thickness: 0.07, tessellation: 16 }, scene);
        ring.material = ringMat; ring.parent = root; ring.isPickable = false;
        for (const m of [body, band, top, drip, handle]) { m.isPickable = false; ctx.shadow.addShadowCaster(m, false); own.push(m); }
        own.push(ring);
        node.setEnabled(false); ring.setEnabled(false);
        buckets.push({ node, ring, id: -1, x: 0, z: 0, active: false });
      }
      padTops = [];
      ctx.arena.objects.forEach((o, i) => { if (o.tag === 'padtop') { const m = ctx.meshes[i]; if (m) { m.unfreezeWorldMatrix(); padTops.push(m); } } });
    },

    state(ctx, s) {
      st = s as PaintState;
      setupPlayers(ctx, st.p);
      const g = st.g;
      if (g && g.length === N) {
        const now = ctx.playTime();
        let fx = 0;
        for (let c = 0; c < N; c++) {
          const code = g.charCodeAt(c);
          if (code === cur[c]) continue;
          if (predUntil[c] > now && ownerIndex(cur[c]) >= 0 && ctx.isLocal(ids[ownerIndex(cur[c])])) continue;
          writeCell(c, code);
          const o = ownerIndex(code);
          if (o >= 0 && fx < 24) { fx++; burst(paintCellX(c % n), PAINT.floorY + 0.1, paintCellZ(Math.floor(c / n)), o, 2, 2.2); }
        }
        counts.fill(0);
        for (let c = 0; c < N; c++) { const o = ownerIndex(cur[c]); if (o >= 0) counts[o]++; }
      }
      // buckets
      for (const b of buckets) b.active = false;
      for (const [id, x, z] of st.b ?? []) {
        let slot = buckets.find((b) => b.id === id) ?? buckets.find((b) => !b.active && !st!.b.some((q) => q[0] === b.id));
        if (!slot) continue;
        if (slot.id !== id) { slot.id = id; slot.x = x; slot.z = z; }
        slot.active = true;
      }
      for (const b of buckets) {
        b.node.setEnabled(b.active); b.ring.setEnabled(b.active);
        if (!b.active) b.id = -1;
      }
    },

    event(ctx, e) {
      const ev = e as { k: string; x: number; z: number; o?: number; id?: number };
      if (ev.k === 'splash') {
        const o = ev.o ?? 0;
        burst(ev.x, PAINT.floorY + 0.6, ev.z, o, 26, 6);
        const at = { x: ev.x, y: PAINT.floorY + 0.5, z: ev.z };
        const mine = ctx.isLocal(ids[o] ?? -1);
        ctx.audio.play('itemGet', { at, gain: mine ? 1 : 0.6 });
        ctx.audio.play('stepWater', { at, gain: 0.9, pitch: 0.7 });
        for (const b of buckets) if (b.active && Math.hypot(b.x - ev.x, b.z - ev.z) < 0.3) { b.active = false; b.node.setEnabled(false); b.ring.setEnabled(false); b.id = -1; }
      } else if (ev.k === 'pad') {
        const at = { x: ev.x, y: PAINT.floorY + 0.3, z: ev.z };
        ctx.audio.play('hop', { at, gain: 1, pitch: 0.6 });
        ctx.audio.play('diceThrow', { at, gain: 0.5, pitch: 1.4 });
        const o = ids.indexOf(ev.id ?? -1);
        if (o >= 0) burst(ev.x, PAINT.floorY + 0.2, ev.z, o, 10, 3);
        padPulse = 1;
      }
    },

    update(_ctx, dt) {
      t += dt;
      padPulse = Math.max(0, padPulse - dt * 2);
      flush();
      // droplets
      for (const p of parts) {
        if (p.life <= 0) continue;
        p.life -= dt;
        p.v.y -= 20 * dt;
        const m = p.mesh;
        m.position.addInPlaceFromFloats(p.v.x * dt, p.v.y * dt, p.v.z * dt);
        if (m.position.y < PAINT.floorY + 0.03) { m.position.y = PAINT.floorY + 0.03; p.v.set(0, 0, 0); m.scaling.set(p.size * 1.8, p.size * 0.25, p.size * 1.8); }
        else m.scaling.setAll(p.size * Math.min(1, p.life / p.max * 2));
        if (p.life <= 0) m.setEnabled(false);
      }
      // buckets bob and spin
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        if (!b.active) continue;
        b.node.position.set(b.x, PAINT.floorY + 0.2 + Math.sin(t * 3 + i) * 0.12, b.z);
        b.node.rotation.y = t * 1.5 + i;
        const s = 1 + Math.sin(t * 5 + i) * 0.12;
        b.ring.position.set(b.x, PAINT.floorY + 0.04, b.z);
        b.ring.scaling.set(s, 1, s);
      }
      for (let i = 0; i < padTops.length; i++) {
        const m = padTops[i];
        const s = 1 + Math.sin(t * 6 + i) * 0.15 + padPulse * 0.4;
        m.scaling.set(s, 1, s);
      }
    },

    seat(): SeatView {
      let splashFlash = 0;
      let lastMyCell = -1;
      return {
        event(sc, e) {
          const ev = e as { k: string; o?: number };
          if (ev.k === 'splash' && ids[ev.o ?? 0] === sc.myId) splashFlash = 1.5;
        },

        update(sc: SeatContext, dt) {
          splashFlash = Math.max(0, splashFlash - dt);
          // local prediction: paint my own cell right away
          const now = sc.playTime();
          const meta = sc.meta() as ReturnType<MgViewContext['meta']> | null;
          const me = meta && meta.stage === 'play' && now > 0 ? sc.posOf(sc.myId) : undefined;
          const myIdx = ids.indexOf(sc.myId);
          if (me && meta && myIdx >= 0 && !meta.out.includes(sc.myId)) {
            const feet = me.y - FOOT;
            const c = paintCellAt(me.x, me.z);
            if (c >= 0 && Math.abs(feet - PAINT.floorY) < 0.08 && cur[c] !== 35) {
              const code = 48 + myIdx;
              if (cur[c] !== code) {
                const prevOwner = ownerIndex(cur[c]);
                if (prevOwner >= 0) counts[prevOwner]--;
                counts[myIdx]++;
                writeCell(c, code);
                predUntil[c] = now + 0.5;
                burst(paintCellX(c % n), PAINT.floorY + 0.1, paintCellZ(Math.floor(c / n)), myIdx, 3, 2.4);
                if (c !== lastMyCell) sc.audio.play('stepWater', { gain: 0.18, pitch: 1.3 + Math.random() * 0.4 });
              }
              lastMyCell = c;
            }
          }
          flush();
        },

        hud(ctx) {
          const m = ctx.meta() as ReturnType<MgViewContext['meta']> | null;
          if (!m) return '';
          const myIdx = ids.indexOf(ctx.myId);
          if (m.stage !== 'play') return 'Mal so viele Felder wie möglich in deiner Farbe an!';
          if (myIdx < 0) {
            let best = -1;
            for (let k = 0; k < ids.length; k++) if (best < 0 || counts[k] > counts[best]) best = k;
            return best >= 0 ? `Führung: ${ctx.name(ids[best])} (${counts[best]} Felder)` : '';
          }
          const mine = counts[myIdx];
          let place = 1, leader = -1;
          for (let k = 0; k < ids.length; k++) {
            if (k !== myIdx && counts[k] > mine) place++;
            if (leader < 0 || counts[k] > counts[leader]) leader = k;
          }
          const head = splashFlash > 0 ? '💦 Klecks! · ' : '';
          const lead = ids.length > 1 && leader >= 0 && leader !== myIdx && counts[leader] > mine
            ? ` · vorne: ${ctx.name(ids[leader])} ${counts[leader]}`
            : ids.length > 1 && place === 1 ? ' · du führst!' : '';
          return `${head}${mine} Felder · Platz ${place}${lead}`;
        },
      };
    },

    dispose() {
      gridMesh?.dispose(); gridMat?.dispose();
      gridMesh = null; gridMat = null; colors = null;
      for (const m of own) m.dispose();
      for (const b of buckets) b.node.dispose();
      for (const m of mats) m.dispose();
      for (const m of pmats) m.dispose();
      root?.dispose();
      own.length = 0; mats.length = 0; pmats = []; parts.length = 0; buckets.length = 0; padTops = [];
      root = null;
    },
  };
}
