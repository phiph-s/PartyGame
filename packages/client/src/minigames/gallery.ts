import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, type Scene } from '@babylonjs/core';
import { Spring } from '@party/shared/spring.ts';
import { GALLERY, KIND_GOLD, KIND_NORMAL, targetRadius, targetX, targetY, targetZ, type TargetWire } from '@party/shared/minigames/gallery.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Schießbude view: pooled pop-up targets with a springy rise, flip-down when hit,
 * floating score numbers, local tracers on click and other players' shots from events.
 */

interface Slot {
  kind: number;
  root: TransformNode;
  flip: TransformNode;
  w: TargetWire | null;
  rise: Spring;
  hitT: number;
  meshes: Mesh[];
}
interface Popup { mesh: Mesh; tex: DynamicTexture; mat: StandardMaterial; t: number; x: number; y: number; z: number }

const POOL = [10, 5, 6]; // normal, gold, red

export function createGalleryView(): MinigameView {
  const slots: Slot[] = [];
  const popups: Popup[] = [];
  const mats: StandardMaterial[] = [];
  const nodes: TransformNode[] = [];
  let clock = 0;

  const mat = (scene: Scene, hex: string, glow = 0.25) => {
    const m = new StandardMaterial('galMat', scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(glow);
    m.specularColor = new Color3(0.2, 0.2, 0.2);
    mats.push(m);
    return m;
  };

  const disc = (scene: Scene, parent: TransformNode, r: number, z: number, m: StandardMaterial, list: Mesh[]) => {
    const d = MeshBuilder.CreateCylinder('galDisc', { diameter: r * 2, height: 0.06, tessellation: 16 }, scene);
    d.rotation.x = Math.PI / 2;
    d.position.z = z;
    d.material = m;
    d.isPickable = false;
    d.parent = parent;
    list.push(d);
    return d;
  };

  const buildSlot = (scene: Scene, kind: number, M: Record<string, StandardMaterial>): Slot => {
    const root = new TransformNode('galTarget', scene);
    const flip = new TransformNode('galFlip', scene);
    flip.parent = root;
    nodes.push(root, flip);
    const meshes: Mesh[] = [];
    const r = GALLERY.radius[kind];
    // pivot at the bottom of the disc so it flips backwards like a real fairground target
    const disc0 = new TransformNode('galDiscRoot', scene);
    disc0.parent = flip;
    disc0.position.y = r;
    nodes.push(disc0);
    if (kind === KIND_NORMAL) {
      disc(scene, disc0, r, 0, M.white, meshes);
      disc(scene, disc0, r * 0.76, -0.035, M.blue, meshes);
      disc(scene, disc0, r * 0.5, -0.07, M.white, meshes);
      disc(scene, disc0, r * 0.25, -0.105, M.yellow, meshes);
    } else if (kind === KIND_GOLD) {
      disc(scene, disc0, r * 1.12, 0.02, M.dark, meshes);
      disc(scene, disc0, r, -0.02, M.gold, meshes);
      disc(scene, disc0, r * 0.6, -0.055, M.orange, meshes);
      disc(scene, disc0, r * 0.3, -0.09, M.gold, meshes);
      // little star spikes around the rim
      for (let i = 0; i < 6; i++) {
        const s = MeshBuilder.CreateBox('galSpike', { width: 0.12, height: 0.22, depth: 0.04 }, scene);
        const a = (i / 6) * Math.PI * 2;
        s.position.set(Math.sin(a) * r * 1.22, Math.cos(a) * r * 1.22, 0);
        s.rotation.z = -a;
        s.material = M.gold;
        s.parent = disc0;
        meshes.push(s);
      }
    } else {
      disc(scene, disc0, r, 0, M.red, meshes);
      disc(scene, disc0, r * 0.84, -0.035, M.darkRed, meshes);
      for (const a of [Math.PI / 4, -Math.PI / 4]) {
        const b = MeshBuilder.CreateBox('galX', { width: r * 1.5, height: r * 0.3, depth: 0.04 }, scene);
        b.rotation.z = a;
        b.position.z = -0.08;
        b.material = M.white;
        b.parent = disc0;
        meshes.push(b);
      }
    }
    // stick down into the board
    const post = MeshBuilder.CreateBox('galPost', { width: 0.12, height: 1.6, depth: 0.08 }, scene);
    post.position.set(0, -0.8, 0.06);
    post.material = M.wood;
    post.parent = flip;
    meshes.push(post);
    for (const m of meshes) m.isPickable = false;
    root.setEnabled(false);
    return { kind, root, flip, w: null, rise: new Spring(3.2, 0.42, 0), hitT: -1, meshes };
  };

  const bottomY = (row: number, kind: number) => targetY(row) - targetRadius(kind, row);
  const downY = (row: number, kind: number) => GALLERY.rowTop[row] - targetRadius(kind, row) * 2.3 - 0.15;

  const claim = (w: TargetWire) => {
    if (slots.some((s) => s.w && s.w[0] === w[0])) return;
    const s = slots.find((x) => x.kind === w[1] && !x.w);
    if (!s) return;
    s.w = w;
    s.hitT = -1;
    s.rise.snap(0);
    s.rise.target = 1;
    s.flip.rotation.x = 0;
    s.flip.scaling.setAll(1 + w[2] * 0.14);
    s.root.scaling.setAll(1);
    s.root.setEnabled(true);
    place(s, 0);
  };

  let now = 0;
  const place = (s: Slot, t: number) => {
    const w = s.w!;
    const row = w[2];
    const by = bottomY(row, w[1]), dy = downY(row, w[1]);
    s.root.position.set(targetX(w, t), dy + (by - dy) * s.rise.x, targetZ(row));
  };

  const myScoreRank = (ctx: MgViewContext) => {
    const sc = ctx.meta().scores;
    const ids = ctx.meta().participants;
    const mine = sc[ctx.myId] ?? 0;
    const rank = 1 + ids.filter((id) => (sc[id] ?? 0) > mine).length;
    return { mine, rank, n: ids.length };
  };

  const showPopup = (text: string, color: string, x: number, y: number, z: number) => {
    const p = popups.find((q) => q.t < 0) ?? popups[0];
    const g = p.tex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 256, 128);
    g.font = 'bold 92px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 12;
    g.strokeStyle = 'rgba(20,30,50,0.85)';
    g.strokeText(text, 128, 68);
    g.fillStyle = color;
    g.fillText(text, 128, 68);
    p.tex.update();
    p.t = 0; p.x = x; p.y = y; p.z = z;
    p.mesh.position.set(x, y, z);
    p.mesh.setEnabled(true);
  };

  return {
    mount(ctx) {
      const s = ctx.scene;
      const M: Record<string, StandardMaterial> = {
        white: mat(s, '#fff8ec', 0.35), blue: mat(s, '#2f8fff', 0.3), yellow: mat(s, '#ffd23f', 0.4),
        gold: mat(s, '#ffc928', 0.6), orange: mat(s, '#ff9a1f', 0.5), dark: mat(s, '#8a5a12', 0.2),
        red: mat(s, '#ff3b3b', 0.35), darkRed: mat(s, '#b81e2a', 0.3), wood: mat(s, '#8a5a3a', 0.1),
      };
      M.gold.specularColor = new Color3(1, 0.9, 0.5);
      M.gold.specularPower = 16;
      for (let k = 0; k < 3; k++) for (let i = 0; i < POOL[k]; i++) slots.push(buildSlot(s, k, M));
      for (const sl of slots) for (const m of sl.meshes) ctx.shadow.addShadowCaster(m, false);
      for (let i = 0; i < 8; i++) {
        const tex = new DynamicTexture('galPop', { width: 256, height: 128 }, s, true);
        tex.hasAlpha = true;
        const m = new StandardMaterial('galPopMat', s);
        m.diffuseTexture = tex;
        m.emissiveColor = Color3.White();
        m.disableLighting = true;
        m.useAlphaFromDiffuseTexture = true;
        m.fogEnabled = false;
        mats.push(m);
        const mesh = MeshBuilder.CreatePlane('galPopPlane', { width: 2.4, height: 1.2 }, s);
        mesh.material = m;
        mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
        mesh.isPickable = false;
        mesh.setEnabled(false);
        popups.push({ mesh, tex, mat: m, t: -1, x: 0, y: 0, z: 0 });
      }
    },

    state(_ctx, st) {
      const tg = (st as { tg: TargetWire[] }).tg;
      const ids = new Set(tg.map((w) => w[0]));
      for (const w of tg) claim(w);
      for (const sl of slots) if (sl.w && sl.hitT < 0 && !ids.has(sl.w[0])) sl.rise.target = 0;
    },

    event(ctx, e) {
      const ev = e as { k: string };
      if (ev.k === 'up') {
        const w = (e as { w: TargetWire }).w;
        claim(w);
        ctx.audio.play('hop', { at: { x: targetX(w, now), y: targetY(w[2]), z: targetZ(w[2]) }, gain: 0.25, pitch: w[1] === KIND_GOLD ? 1.6 : 1.1 });
      } else if (ev.k === 's') {
        const s = e as { id: number; o: number[]; d: number[]; l: number };
        if (ctx.isLocal(s.id)) return; // predicted by that seat (its tracer is a world effect: every view sees it)
        const o = { x: s.o[0], y: s.o[1] - 0.15, z: s.o[2] };
        ctx.effects.tracer(o, { x: s.d[0], y: s.d[1], z: s.d[2] }, s.l, Color3.FromHexString(ctx.color(s.id)), 0.7);
        ctx.audio.play('rifle', { at: o, gain: 0.18, pitch: 1.35 + Math.random() * 0.1 });
      } else if (ev.k === 'hit') {
        const h = e as { tid: number; by: number; pts: number; x: number; y: number; z: number };
        const sl = slots.find((x) => x.w && x.w[0] === h.tid);
        if (sl) { sl.hitT = 0; sl.rise.target = 1; }
        const p = { x: h.x, y: h.y, z: h.z };
        showPopup(h.pts > 0 ? `+${h.pts}` : `${h.pts}`, h.pts < 0 ? '#ff4a4a' : ctx.color(h.by), h.x, h.y + 0.9, h.z - 0.3);
        if (h.pts >= 3) ctx.effects.confetti({ x: p.x, y: p.y - 2, z: p.z });
        if (!ctx.isLocal(h.by)) ctx.audio.play('diceHit', { at: p, gain: 0.5 }); // a local shooter's feedback: its SeatView
      }
    },

    update(ctx, dt) {
      clock += dt;
      now = Math.max(0, ctx.playTime());
      for (const sl of slots) {
        if (!sl.w) continue;
        if (sl.hitT < 0 && now > sl.w[8]) sl.rise.target = 0;
        sl.rise.update(dt);
        if (sl.hitT >= 0) {
          sl.hitT += dt;
          // flip backwards and shrink a bit, then drop away
          const k = Math.min(1, sl.hitT / 0.22);
          sl.flip.rotation.x = k * k * Math.PI * 0.5;
          const punch = 1 + Math.sin(Math.min(1, sl.hitT / 0.15) * Math.PI) * 0.25;
          sl.root.scaling.setAll(punch);
          if (sl.hitT > 0.3) sl.rise.target = 0;
        } else if (sl.kind === KIND_GOLD) {
          sl.flip.rotation.z = Math.sin(clock * 9 + sl.w[0]) * 0.12;
        }
        place(sl, now);
        if (sl.rise.target === 0 && sl.rise.x < 0.03 && Math.abs(sl.rise.v) < 0.5) {
          sl.w = null;
          sl.root.setEnabled(false);
        }
      }
      for (const p of popups) {
        if (p.t < 0) continue;
        p.t += dt;
        p.mesh.position.set(p.x, p.y + p.t * 1.4, p.z);
        const sc = p.t < 0.12 ? 0.4 + p.t / 0.12 * 0.8 : 1.2 - Math.min(0.2, (p.t - 0.12));
        p.mesh.scaling.setAll(sc);
        p.mat.alpha = Math.max(0, 1 - Math.max(0, p.t - 0.6) / 0.5);
        if (p.t > 1.1) { p.t = -1; p.mesh.setEnabled(false); }
      }
    },

    /** one local shooter: own shots (tracer + sound), hit feedback, accuracy, HUD line */
    seat(): SeatView {
      let lastFire = -9;
      let shots = 0, hits = 0;
      return {
        event(sc, e) {
          const h = e as { k: string; by?: number; pts?: number };
          if (h.k !== 'hit' || h.by !== sc.myId) return;
          hits++;
          sc.audio.play('hitMarker', { gain: 0.8 });
          sc.hitmarker();
          sc.audio.play(h.pts! > 0 ? 'coin' : 'coinLoss', { gain: 0.7, pitch: h.pts! >= 3 ? 1.25 : 1 });
        },

        action(sc, a) {
          if (a !== 'fire') return;
          const t = sc.playTime();
          if (t - lastFire < GALLERY.fireCooldown) return;
          lastFire = t;
          shots++;
          const { pos, dir } = sc.eye();
          // local guess how far the shot goes (server decides what is hit)
          let len = 45;
          if (dir.z > 1e-4) {
            for (const sl of slots) {
              if (!sl.w || sl.hitT >= 0 || sl.rise.target === 0) continue;
              const z = targetZ(sl.w[2]);
              const s = (z - pos.z) / dir.z;
              const hx = pos.x + dir.x * s, hy = pos.y + dir.y * s;
              const r = targetRadius(sl.w[1], sl.w[2]) * 1.12;
              if (s > 0 && s < len && (hx - targetX(sl.w, now)) ** 2 + (hy - targetY(sl.w[2])) ** 2 <= r * r) len = s;
            }
          }
          // start slightly below/right of the eye so the tracer is visible
          const rx = dir.z, rz = -dir.x, rl = Math.hypot(rx, rz) || 1;
          const o = { x: pos.x + rx / rl * 0.18 + dir.x * 0.4, y: pos.y - 0.18 + dir.y * 0.4, z: pos.z + rz / rl * 0.18 + dir.z * 0.4 };
          const end = { x: pos.x + dir.x * len, y: pos.y + dir.y * len, z: pos.z + dir.z * len };
          const dx = end.x - o.x, dy = end.y - o.y, dz = end.z - o.z, dl = Math.hypot(dx, dy, dz);
          sc.effects.tracer(o, { x: dx / dl, y: dy / dl, z: dz / dl }, dl, Color3.FromHexString(sc.color(sc.myId)), 0.6);
          sc.audio.play('rifle', { gain: 0.45, pitch: 1.3 + Math.random() * 0.1 });
        },

        hud(sc) {
          if (sc.meta().out.includes(sc.myId)) return 'Du schaust zu';
          const { mine, rank, n } = myScoreRank(sc);
          const acc = shots ? ` · Treffer ${hits}/${shots}` : '';
          return n > 1 ? `${mine} Punkte · Platz ${rank}/${n}${acc}` : `${mine} Punkte${acc}`;
        },
      };
    },

    dispose(ctx) {
      for (const sl of slots) for (const m of sl.meshes) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      for (const p of popups) { p.mesh.dispose(); p.tex.dispose(); }
      for (const n of nodes) n.dispose();
      for (const m of mats) m.dispose();
      slots.length = 0; popups.length = 0; nodes.length = 0; mats.length = 0;
    },
  };
}
