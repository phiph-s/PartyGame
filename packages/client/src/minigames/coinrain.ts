import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3, type Scene } from '@babylonjs/core';
import { COINRAIN, CR_BIG, CR_BOMB, coinrainY } from '@party/shared/minigames/coinrain.ts';
import type { Vec3 } from '@party/shared/items.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/* ------------------------------------------------------------------------------------------------
 * Small pooled explosion effect (flash ball + shock ring + debris). Also used by Bombenpost.
 * ---------------------------------------------------------------------------------------------- */

interface Debris { mesh: Mesh; life: number; v: Vector3; spin: Vector3 }
interface Flash { ball: Mesh; ring: Mesh; ballMat: StandardMaterial; ringMat: StandardMaterial; t: number; size: number }

export class Boom {
  private flashes: Flash[] = [];
  private debris: Debris[] = [];
  private mats: StandardMaterial[] = [];

  constructor(scene: Scene) {
    const mk = (c: string, unlit = true) => {
      const m = new StandardMaterial('boomMat', scene);
      m.diffuseColor = Color3.FromHexString(c);
      m.emissiveColor = Color3.FromHexString(c);
      m.specularColor = Color3.Black();
      m.disableLighting = unlit;
      this.mats.push(m);
      return m;
    };
    for (let i = 0; i < 4; i++) {
      const ballMat = mk('#ffb13b'), ringMat = mk('#fff1b8');
      const ball = MeshBuilder.CreateIcoSphere('boomBall', { radius: 1, subdivisions: 1 }, scene);
      ball.material = ballMat; ball.isPickable = false; ball.setEnabled(false);
      const ring = MeshBuilder.CreateTorus('boomRing', { diameter: 2, thickness: 0.12, tessellation: 12 }, scene);
      ring.material = ringMat; ring.isPickable = false; ring.setEnabled(false);
      this.flashes.push({ ball, ring, ballMat, ringMat, t: 99, size: 1 });
    }
    const dm = [mk('#ff6a2b'), mk('#ffd34d'), mk('#3b3f4a', false), mk('#7a7266', false)];
    for (let i = 0; i < 48; i++) {
      const mesh = MeshBuilder.CreateBox('boomBit', { size: 1 }, scene);
      mesh.material = dm[i % dm.length];
      mesh.isPickable = false; mesh.setEnabled(false);
      this.debris.push({ mesh, life: 0, v: new Vector3(), spin: new Vector3() });
    }
  }

  fire(p: Vec3, size = 2.5) {
    const f = this.flashes.find((x) => x.t > 0.7) ?? this.flashes[0];
    f.t = 0; f.size = size;
    f.ball.position.set(p.x, p.y, p.z);
    f.ring.position.set(p.x, p.y - 0.25, p.z);
    f.ball.setEnabled(true); f.ring.setEnabled(true);
    let n = 0;
    for (const d of this.debris) {
      if (d.life > 0) continue;
      if (++n > 16) break;
      const a = Math.random() * Math.PI * 2, s = 3 + Math.random() * 6;
      d.life = 0.6 + Math.random() * 0.6;
      d.v.set(Math.cos(a) * s, 4 + Math.random() * 7, Math.sin(a) * s);
      d.spin.set(Math.random() * 12, Math.random() * 12, Math.random() * 12);
      d.mesh.position.set(p.x, p.y, p.z);
      d.mesh.scaling.setAll(0.12 + Math.random() * 0.18);
      d.mesh.setEnabled(true);
    }
  }

  update(dt: number) {
    for (const f of this.flashes) {
      if (f.t > 0.7) continue;
      f.t += dt;
      const u = Math.min(1, f.t / 0.45);
      const e = 1 - (1 - u) * (1 - u);
      f.ball.scaling.setAll(f.size * (0.3 + e * 0.6));
      f.ballMat.alpha = Math.max(0, 1 - u);
      f.ballMat.emissiveColor.set(1, 0.85 - u * 0.5, 0.35 - u * 0.3);
      const ru = Math.min(1, f.t / 0.55);
      f.ring.scaling.set(f.size * (0.2 + ru * 1.1), 1, f.size * (0.2 + ru * 1.1));
      f.ringMat.alpha = Math.max(0, 1 - ru);
      if (f.t > 0.7) { f.ball.setEnabled(false); f.ring.setEnabled(false); }
    }
    for (const d of this.debris) {
      if (d.life <= 0) continue;
      d.life -= dt;
      d.v.y -= 22 * dt;
      d.mesh.position.addInPlaceFromFloats(d.v.x * dt, d.v.y * dt, d.v.z * dt);
      d.mesh.rotation.addInPlaceFromFloats(d.spin.x * dt, d.spin.y * dt, d.spin.z * dt);
      if (d.life < 0.25) d.mesh.scaling.scaleInPlace(Math.max(0.5, 1 - dt * 6));
      if (d.life <= 0) d.mesh.setEnabled(false);
    }
  }

  dispose() {
    for (const f of this.flashes) { f.ball.dispose(); f.ring.dispose(); }
    for (const d of this.debris) d.mesh.dispose();
    for (const m of this.mats) m.dispose();
  }
}

/* ------------------------------------------------------------------------------------------------
 * Münzregen view
 * ---------------------------------------------------------------------------------------------- */

interface Slot {
  node: TransformNode;
  coin: Mesh; big: Mesh; bomb: TransformNode; spark: Mesh;
  marker: Mesh; markerMat: StandardMaterial;
  id: number; kind: number; x: number; z: number; gy: number; t0: number; active: boolean;
}

type ItemTuple = [number, number, number, number, number, number];

export function createCoinrainView(): MinigameView {
  const slots: Slot[] = [];
  const mats: StandardMaterial[] = [];
  let root: TransformNode | null = null;
  let boom: Boom | null = null;
  let t = 0;
  /** ids we already removed locally (pickup/explosion events) so a late state doesn't revive them */
  const gone = new Set<number>();

  const find = (id: number) => slots.find((s) => s.active && s.id === id);
  const release = (s: Slot) => { s.active = false; s.node.setEnabled(false); s.marker.setEnabled(false); };

  const add = (ctx: MgViewContext, id: number, kind: number, x: number, z: number, gy: number, t0: number) => {
    if (gone.has(id) || find(id)) return;
    const s = slots.find((q) => !q.active);
    if (!s) return;
    Object.assign(s, { id, kind, x, z, gy, t0, active: true });
    s.coin.setEnabled(kind !== CR_BIG && kind !== CR_BOMB);
    s.big.setEnabled(kind === CR_BIG);
    s.bomb.setEnabled(kind === CR_BOMB);
    s.node.setEnabled(true);
    s.node.position.set(x, coinrainY(gy, t0, ctx.playTime()), z);
    s.marker.position.set(x, gy + 0.035, z);
    // coins cast a dark shadow (big ones a golden one), bombs a red danger zone
    const c = kind === CR_BOMB ? '#ff2a2a' : kind === CR_BIG ? '#a86a00' : '#2a2418';
    s.markerMat.emissiveColor = Color3.FromHexString(c);
    s.marker.setEnabled(true);
  };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      root = new TransformNode('coinrainRoot', scene);
      boom = new Boom(scene);
      const mk = (c: string, emissive: number, unlit = false) => {
        const m = new StandardMaterial('crMat', scene);
        m.diffuseColor = Color3.FromHexString(c);
        m.emissiveColor = Color3.FromHexString(c).scale(emissive);
        m.specularColor = new Color3(0.6, 0.55, 0.3);
        m.disableLighting = unlit;
        mats.push(m);
        return m;
      };
      const gold = mk('#ffc531', 0.35), bigGold = mk('#ffae00', 0.55), rim = mk('#fff3b0', 0.5);
      const bombMat = mk('#2b2f3a', 0.05), fuseMat = mk('#c9a36b', 0.1), sparkMat = mk('#ffe066', 1, true);
      bombMat.specularColor = new Color3(0.4, 0.4, 0.45);
      const N = 64;
      for (let i = 0; i < N; i++) {
        const node = new TransformNode('crItem', scene);
        node.parent = root;
        const coin = MeshBuilder.CreateCylinder('crCoin', { height: 0.09, diameter: 0.6, tessellation: 10 }, scene);
        coin.material = gold; coin.rotation.x = Math.PI / 2; coin.parent = node;
        const big = MeshBuilder.CreateCylinder('crBig', { height: 0.14, diameter: 1.05, tessellation: 8 }, scene);
        big.material = bigGold; big.rotation.x = Math.PI / 2; big.parent = node;
        const star = MeshBuilder.CreateCylinder('crStar', { height: 0.18, diameter: 0.5, tessellation: 5 }, scene);
        star.material = rim; star.parent = big;
        const bomb = new TransformNode('crBomb', scene);
        bomb.parent = node;
        const ball = MeshBuilder.CreateIcoSphere('crBombBall', { radius: 0.42, subdivisions: 1 }, scene);
        ball.material = bombMat; ball.parent = bomb;
        const fuse = MeshBuilder.CreateCylinder('crFuse', { height: 0.25, diameter: 0.1, tessellation: 6 }, scene);
        fuse.material = fuseMat; fuse.position.y = 0.45; fuse.parent = bomb;
        const spark = MeshBuilder.CreateIcoSphere('crSpark', { radius: 0.11, subdivisions: 1 }, scene);
        spark.material = sparkMat; spark.position.y = 0.6; spark.parent = bomb;
        for (const m of [coin, big, star, ball, fuse, spark]) m.isPickable = false;
        for (const m of [coin, big, ball]) ctx.shadow.addShadowCaster(m, false);
        const marker = MeshBuilder.CreateCylinder('crMarker', { height: 0.02, diameter: 1, tessellation: 16 }, scene);
        const markerMat = new StandardMaterial('crMarkerMat', scene);
        markerMat.disableLighting = true;
        markerMat.diffuseColor = Color3.Black();
        markerMat.alpha = 0.5;
        markerMat.zOffset = -2;
        mats.push(markerMat);
        marker.material = markerMat; marker.isPickable = false; marker.parent = root;
        node.setEnabled(false); marker.setEnabled(false);
        slots.push({ node, coin, big, bomb, spark, marker, markerMat, id: 0, kind: 0, x: 0, z: 0, gy: 0, t0: 0, active: false });
      }
    },

    state(ctx, s) {
      const list = (s as { it: ItemTuple[] }).it;
      const want = new Set(list.map((i) => i[0]));
      for (const sl of slots) if (sl.active && !want.has(sl.id)) release(sl);
      for (const [id, kind, x, z, gy, t0] of list) add(ctx, id, kind, x, z, gy, t0);
    },

    event(ctx, e) {
      const ev = e as { k: string; i: number; t: number; x: number; y: number; z: number; s: number; by: number; v: number; h: number[] };
      if (ev.k === 's') {
        add(ctx, ev.i, ev.t, ev.x, ev.z, ev.y, ev.s);
      } else if (ev.k === 'c') {
        gone.add(ev.i);
        const sl = find(ev.i);
        if (sl) release(sl);
        const p = { x: ev.x, y: ev.y, z: ev.z };
        // a local player's own pickup: sound, confetti and coin flight in their SeatView
        if (!ctx.isLocal(ev.by)) {
          ctx.audio.play('coin', { at: p, gain: 0.35, pitch: 1.1 + Math.random() * 0.2 });
          const by = ev.by;
          ctx.effects.coinFlight(() => p, () => ctx.posOf(by) ?? p, ev.v, () => {});
        }
      } else if (ev.k === 'x') {
        gone.add(ev.i);
        const sl = find(ev.i);
        if (sl) release(sl);
      } else if (ev.k === 'b') {
        gone.add(ev.i);
        const sl = find(ev.i);
        if (sl) release(sl);
        const p = { x: ev.x, y: ev.y, z: ev.z };
        boom?.fire(p, COINRAIN.bombRadius);
        ctx.audio.play('shotgun', { at: p, gain: 1, pitch: 0.45 });
        ctx.audio.play('trapHit', { at: p, gain: 0.6, pitch: 0.6 });
      }
    },

    update(ctx, dt) {
      t += dt;
      boom?.update(dt);
      const now = ctx.playTime();
      for (const s of slots) {
        if (!s.active) continue;
        const y = coinrainY(s.gy, s.t0, now);
        const fallU = Math.min(1, Math.max(0, (now - s.t0) / COINRAIN.fallTime));
        const landed = fallU >= 1;
        const lieLeft = COINRAIN.fallTime + COINRAIN.lieTime - (now - s.t0);
        s.node.position.set(s.x, y + (landed && s.kind !== CR_BOMB ? 0.15 + Math.sin(t * 4 + s.id) * 0.1 : 0), s.z);
        if (s.kind === CR_BOMB) {
          s.bomb.rotation.set(Math.sin(t * 9 + s.id) * 0.25, t * 2, Math.cos(t * 7 + s.id) * 0.25);
          const blink = Math.sin(t * (14 + fallU * 30)) > 0;
          s.spark.scaling.setAll(blink ? 1.5 : 0.6);
        } else {
          s.node.rotation.y = t * (s.kind === CR_BIG ? 2.5 : 4) + s.id;
          // blink shortly before vanishing
          s.node.setEnabled(!(landed && lieLeft < 1 && Math.sin(t * 30) < 0));
        }
        // shadow marker: grows and darkens as the object comes closer
        const r = s.kind === CR_BOMB ? COINRAIN.bombRadius * 2 * (0.5 + fallU * 0.5) : (s.kind === CR_BIG ? 1.6 : 1.1) * (0.4 + fallU * 0.6);
        s.marker.scaling.set(r, 1, r);
        const pulse = s.kind === CR_BOMB ? 0.5 + 0.5 * Math.sin(t * 18) : 1;
        s.markerMat.alpha = landed ? 0.3 : (s.kind === CR_BOMB ? 0.3 + fallU * 0.4 * pulse : 0.25 + fallU * 0.35);
      }
    },

    seat(): SeatView {
      // per player: own pickup / bomb feedback and the score line
      return {
        event(sc, e) {
          const ev = e as { k: string; x: number; y: number; z: number; by: number; v: number; h: number[] };
          if (ev.k === 'c' && ev.by === sc.myId) {
            const p = { x: ev.x, y: ev.y, z: ev.z };
            sc.audio.play('coin', { gain: ev.v > 1 ? 1 : 0.7, pitch: ev.v > 1 ? 0.8 : 1 + Math.random() * 0.15 });
            if (ev.v > 1) { sc.audio.play('itemGet', { gain: 0.6 }); sc.effects.confetti({ x: p.x, y: p.y - 1.8, z: p.z }); }
            const me = () => { const e2 = sc.eye(); return { x: e2.pos.x, y: e2.pos.y - 1.2, z: e2.pos.z }; };
            sc.effects.coinFlight(() => p, me, ev.v, () => {});
          } else if (ev.k === 'b' && ev.h.includes(sc.myId)) {
            sc.audio.play('coinLoss', { gain: 0.9 });
            sc.audio.play('damage', { gain: 0.7 });
          }
        },
        hud(sc) {
          const m = sc.meta();
          const mine = m.scores[sc.myId] ?? 0;
          if (!m.participants.includes(sc.myId)) return '';
          const better = m.participants.filter((id) => (m.scores[id] ?? 0) > mine).length;
          return m.participants.length > 1
            ? `🪙 ${mine} Punkte · Platz ${better + 1} von ${m.participants.length}`
            : `🪙 ${mine} Punkte`;
        },
      };
    },

    dispose(ctx) {
      for (const s of slots) {
        for (const m of s.node.getChildMeshes()) ctx.shadow.removeShadowCaster(m, false);
      }
      root?.dispose();
      for (const m of mats) m.dispose();
      boom?.dispose();
      slots.length = 0;
      gone.clear();
    },
  };
}
