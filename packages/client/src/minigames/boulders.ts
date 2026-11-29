import { Color3, Mesh, MeshBuilder, Quaternion, StandardMaterial, TransformNode, Vector3, VertexBuffer, type Scene } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { BOULDERS, boulderAt, boulderEnd, sideDir, type BoulderPose, type BoulderShot } from '@party/shared/minigames/boulders.ts';
import { Boom } from './coinrain.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

interface BState { w: number; b: BoulderShot[] }
interface Slot {
  shot: BoulderShot | null;
  big: Mesh; small: Mesh;
  lane: Mesh; laneMat: StandardMaterial; core: Mesh;
  fired: boolean; cannon: number;
  axis: Vector3; q: Quaternion;
}
interface Cannon {
  node: TransformNode; barrel: TransformNode;
  side: number; lat: number; target: number; busy: number; recoil: number;
}
interface Puff { mesh: Mesh; mat: StandardMaterial; life: number; v: Vector3; size: number }

/** Kugelhagel view: rolling rock meshes, glowing warning lanes, sliding cannons with recoil + smoke. */
export function createBouldersView(): MinigameView {
  const H = BOULDERS.half;
  const slots: Slot[] = [];
  const cannons: Cannon[] = [];
  const puffs: Puff[] = [];
  const own: (Mesh | TransformNode)[] = [];
  const mats: StandardMaterial[] = [];
  let lamps: Mesh[] = [];
  let boom: Boom | null = null;
  let st: BState | null = null;
  let t = 0, puffNext = 0;
  /** throttles so a salvo of 12 boulders doesn't play 12 sounds in the same frame */
  let sndWarn = 0, sndFire = 0;
  const RED = Color3.FromHexString('#ff4d3a'), AMBER = Color3.FromHexString('#ffb020'), PINK = Color3.FromHexString('#ff5ad1');
  const pose: BoulderPose = { x: 0, y: 0, z: 0, along: 0, lat: 0, live: false };

  const mk = (scene: Scene, hex: string, emissive: number, unlit = false) => {
    const m = new StandardMaterial('bldMat', scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(emissive);
    m.specularColor = new Color3(0.06, 0.06, 0.06);
    m.disableLighting = unlit;
    mats.push(m);
    return m;
  };

  /** low-poly rock: icosphere with deterministic vertex jitter, flat shaded */
  const rock = (scene: Scene, seed: number) => {
    const m = MeshBuilder.CreateIcoSphere('bldRock', { radius: 1, subdivisions: 1, updatable: true }, scene);
    const p = m.getVerticesData(VertexBuffer.PositionKind)!;
    // jitter by position so shared vertices stay together (no cracks)
    for (let i = 0; i < p.length; i += 3) {
      const h = Math.sin(p[i] * 12.9898 + p[i + 1] * 78.233 + p[i + 2] * 37.719 + seed) * 43758.5453;
      const k = 0.86 + (h - Math.floor(h)) * 0.24;
      p[i] *= k; p[i + 1] *= k; p[i + 2] *= k;
    }
    m.updateVerticesData(VertexBuffer.PositionKind, p);
    m.convertToFlatShadedMesh();
    m.isPickable = false;
    m.rotationQuaternion = new Quaternion();
    return m;
  };

  const findSlot = (id: number) => slots.find((s) => s.shot && s.shot.i === id);

  const release = (s: Slot) => {
    s.shot = null;
    s.big.setEnabled(false); s.small.setEnabled(false); s.lane.setEnabled(false);
  };

  const add = (ctx: MgViewContext, b: BoulderShot) => {
    if (findSlot(b.i) || ctx.playTime() > boulderEnd(b)) return;
    const s = slots.find((q) => !q.shot);
    if (!s) return;
    s.shot = b;
    s.fired = ctx.playTime() >= b.t;
    const d = sideDir(b.s);
    s.axis.set(d.z, 0, -d.x);
    const rockMesh = b.r > 0.6 ? s.big : s.small;
    (b.r > 0.6 ? s.small : s.big).setEnabled(false);
    rockMesh.scaling.setAll(b.r);
    rockMesh.setEnabled(false);
    boulderAt(b, ctx.playTime(), pose);
    rockMesh.position.set(pose.x, pose.y, pose.z);
    // lane: along the roll direction across the platform
    const w = 2 * (b.r + b.a) + 0.5;
    const along = d.x !== 0;
    s.lane.scaling.set(along ? H * 2 : w, 1, along ? w : H * 2);
    const lx = -d.z, lz = d.x;
    s.lane.position.set(ARENA_ORIGIN.x + lx * b.o, BOULDERS.floorY + 0.03, ARENA_ORIGIN.z + lz * b.o);
    s.core.scaling.set(along ? 1 : 0.18 / w, 1, along ? 0.18 / w : 1);
    s.laneMat.emissiveColor.copyFrom(b.h ? PINK : b.r > 0.6 ? RED : AMBER);
    s.laneMat.alpha = 0;
    s.lane.setEnabled(true);
    // pick a cannon on that side: the closest one that is free
    let best = -1, bestD = Infinity;
    const now = ctx.playTime();
    for (let i = 0; i < cannons.length; i++) {
      const c = cannons[i];
      if (c.side !== b.s) continue;
      const dd = Math.abs(c.target - b.o) + (c.busy > now ? 100 : 0);
      if (dd < bestD) { bestD = dd; best = i; }
    }
    s.cannon = best;
    if (best >= 0) { cannons[best].target = b.o; cannons[best].busy = b.t + 0.4; }
    if (!s.fired && t >= sndWarn) { sndWarn = t + 0.12; ctx.audio.play('select', { gain: 0.45, pitch: b.r > 1 ? 0.7 : 1.2 }); }
  };

  const smoke = (x: number, y: number, z: number, dx: number, dz: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const p = puffs[puffNext];
      puffNext = (puffNext + 1) % puffs.length;
      p.life = 0.7 + Math.random() * 0.5;
      p.size = 0.5 + Math.random() * 0.6;
      const s = 2 + Math.random() * 4;
      p.v.set(dx * s + (Math.random() - 0.5) * 2.5, 0.8 + Math.random() * 1.8, dz * s + (Math.random() - 0.5) * 2.5);
      p.mesh.position.set(x + (Math.random() - 0.5) * 0.8, y + (Math.random() - 0.5) * 0.8, z + (Math.random() - 0.5) * 0.8);
      p.mesh.scaling.setAll(p.size);
      p.mat.alpha = 0.8;
      p.mesh.setEnabled(true);
    }
  };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      boom = new Boom(scene);
      const stone = mk(scene, '#9a93ad', 0.12), stone2 = mk(scene, '#e58b4c', 0.18);
      stone.specularColor = new Color3(0.15, 0.15, 0.18);
      // ---- boulders + lanes ----
      // pool: late waves have 10+ boulders in the air at once, plus the tail of the previous wave
      for (let i = 0; i < 64; i++) {
        const big = rock(scene, i * 3.1); big.material = stone; big.setEnabled(false);
        const small = rock(scene, i * 7.7 + 1); small.material = stone2; small.setEnabled(false);
        ctx.shadow.addShadowCaster(big, false); ctx.shadow.addShadowCaster(small, false);
        const laneMat = new StandardMaterial('bldLane', scene);
        laneMat.disableLighting = true;
        laneMat.diffuseColor = Color3.Black();
        laneMat.emissiveColor = new Color3(1, 0.3, 0.2);
        laneMat.alpha = 0;
        laneMat.zOffset = -3;
        laneMat.backFaceCulling = false;
        mats.push(laneMat);
        const lane = MeshBuilder.CreateBox('bldLaneBox', { width: 1, height: 0.02, depth: 1 }, scene);
        lane.material = laneMat; lane.isPickable = false; lane.setEnabled(false);
        const core = MeshBuilder.CreateBox('bldLaneCore', { width: 1, height: 0.03, depth: 1 }, scene);
        core.material = laneMat; core.parent = lane; core.isPickable = false; core.position.y = 0.004;
        own.push(big, small, lane, core);
        slots.push({ shot: null, big, small, lane, laneMat, core, fired: false, cannon: -1, axis: new Vector3(), q: new Quaternion() });
      }
      // ---- cannons: 3 per side on the rails ----
      const wood = mk(scene, '#c98b5a', 0.12), iron = mk(scene, '#3b3f5c', 0.1), gold = mk(scene, '#ffd36e', 0.35);
      const dark = mk(scene, '#14121c', 0, true);
      iron.specularColor = new Color3(0.35, 0.35, 0.4);
      for (let s = 0; s < 4; s++) {
        const d = sideDir(s);
        for (let j = 0; j < 3; j++) {
          const node = new TransformNode('bldCannon', scene);
          node.rotation.y = Math.atan2(d.x, d.z);
          const base = MeshBuilder.CreateBox('bldCBase', { width: 2.6, height: 0.7, depth: 2.4 }, scene);
          base.material = wood; base.parent = node; base.position.set(0, -0.05, -0.6);
          for (const wx of [-1.45, 1.45]) for (const wz of [-1.4, 0.2]) {
            const wheel = MeshBuilder.CreateCylinder('bldCWheel', { diameter: 1.0, height: 0.25, tessellation: 8 }, scene);
            wheel.material = gold; wheel.parent = node; wheel.rotation.z = Math.PI / 2; wheel.position.set(wx, 0.0, wz);
            own.push(wheel);
          }
          const barrel = new TransformNode('bldCBarrel', scene);
          barrel.parent = node; barrel.position.set(0, 1.2, 0);
          const tube = MeshBuilder.CreateCylinder('bldCTube', { diameterTop: 2.9, diameterBottom: 2.4, height: 2.8, tessellation: 8 }, scene);
          tube.material = iron; tube.parent = barrel; tube.rotation.x = Math.PI / 2; tube.position.z = -0.6;
          const ring = MeshBuilder.CreateCylinder('bldCRing', { diameter: 3.2, height: 0.35, tessellation: 8 }, scene);
          ring.material = gold; ring.parent = barrel; ring.rotation.x = Math.PI / 2; ring.position.z = 0.7;
          const back = MeshBuilder.CreateIcoSphere('bldCBack', { radius: 1.25, subdivisions: 1, flat: true }, scene);
          back.material = iron; back.parent = barrel; back.position.z = -2.0;
          const hole = MeshBuilder.CreateCylinder('bldCHole', { diameter: 2.5, height: 0.05, tessellation: 8 }, scene);
          hole.material = dark; hole.parent = barrel; hole.rotation.x = Math.PI / 2; hole.position.z = 0.89;
          for (const m of [base, tube, ring, back, hole]) { m.isPickable = false; own.push(m); }
          for (const m of [base, tube, ring, back]) ctx.shadow.addShadowCaster(m, false);
          own.push(node, barrel);
          const lat = (j - 1) * 6;
          cannons.push({ node, barrel, side: s, lat, target: lat, busy: -1, recoil: 0 });
        }
      }
      // ---- smoke ----
      for (let i = 0; i < 48; i++) {
        const mat = new StandardMaterial('bldSmoke', scene);
        mat.diffuseColor = new Color3(0.92, 0.9, 0.86);
        mat.emissiveColor = new Color3(0.5, 0.48, 0.45);
        mat.specularColor = Color3.Black();
        mat.alpha = 0;
        mats.push(mat);
        const mesh = MeshBuilder.CreateIcoSphere('bldPuff', { radius: 1, subdivisions: 1, flat: true }, scene);
        mesh.material = mat; mesh.isPickable = false; mesh.setEnabled(false);
        own.push(mesh);
        puffs.push({ mesh, mat, life: 0, v: new Vector3(), size: 1 });
      }
      lamps = [];
      ctx.arena.objects.forEach((o, i) => { if (o.tag === 'lamp') { const m = ctx.meshes[i]; if (m) { m.unfreezeWorldMatrix(); lamps.push(m); } } });
    },

    state(ctx, s) {
      st = s as BState;
      for (const b of st.b) add(ctx, b);
    },

    event(ctx, e) {
      const ev = e as { k: string; b?: BoulderShot; id?: number; x: number; y: number; z: number; r?: number };
      if (ev.k === 'shot' && ev.b) add(ctx, ev.b);
      else if (ev.k === 'hit') {
        const at = { x: ev.x, y: ev.y, z: ev.z };
        boom?.fire(at, (ev.r ?? 1) > 1 ? 1.8 : 1.1);
        const local = ev.id !== undefined && ctx.isLocal(ev.id);
        // a local player's figure only shows in the other seats; their own sounds + flash: SeatView
        if (ev.id !== undefined && (!local || ctx.locals().length > 1)) ctx.figure(ev.id)?.hit(1.6);
        if (!local) ctx.audio.play('trapHit', { at, gain: 0.9, pitch: 0.6 });
        ctx.audio.play('diceHit', { at, gain: 0.8, pitch: 0.4 });
      }
    },

    update(ctx, dt) {
      t += dt;
      const now = ctx.playTime();
      boom?.update(dt);
      for (const s of slots) {
        const b = s.shot;
        if (!b) continue;
        if (now > boulderEnd(b) + 0.3) { release(s); continue; }
        boulderAt(b, now, pose);
        const m = b.r > 0.6 ? s.big : s.small;
        m.setEnabled(now >= b.t - 0.12);
        m.position.set(pose.x, pose.y, pose.z);
        Quaternion.RotationAxisToRef(s.axis, (pose.along + BOULDERS.muzzle) / b.r, s.q);
        m.rotationQuaternion!.copyFrom(s.q);
        // fire!
        if (!s.fired && now >= b.t) {
          s.fired = true;
          const d = sideDir(b.s);
          const c = s.cannon >= 0 ? cannons[s.cannon] : null;
          if (c) c.recoil = 1;
          const busy = t < sndFire;
          smoke(pose.x + d.x * 0.6, pose.y + 0.3, pose.z + d.z * 0.6, d.x, d.z, busy ? 2 : b.r > 1 ? 9 : 5);
          if (!busy) {
            sndFire = t + 0.07;
            ctx.audio.play('shotgun', { at: pose, gain: 1, pitch: b.r > 1 ? 0.38 : 0.6 });
            ctx.audio.play('diceHit', { at: pose, gain: 0.7, pitch: 0.35 });
          }
        }
        // warning lane: pulses faster towards the shot, fades once the boulder has passed
        let a: number;
        if (now < b.t) {
          const k = Math.max(0, 1 - Math.max(0, b.t - now) / BOULDERS.warn);
          a = (0.22 + 0.4 * k) * (0.75 + 0.25 * Math.sin(t * (10 + k * 18)));
        } else {
          a = 0.3 * Math.max(0, 1 - Math.max(0, pose.along + b.r - H) / 2) * (pose.along > H ? 0.5 : 1);
          // fade behind the boulder: only the part ahead stays hot
        }
        s.laneMat.alpha = a;
        s.lane.setEnabled(a > 0.01);
      }
      // cannons slide to their target lane, recoil
      for (const c of cannons) {
        const diff = c.target - c.lat, step = 16 * dt;
        c.lat += Math.abs(diff) < step ? diff : Math.sign(diff) * step;
        c.recoil = Math.max(0, c.recoil - dt * 2.2);
        const d = sideDir(c.side);
        const back = BOULDERS.muzzle + 0.9;
        c.node.position.set(ARENA_ORIGIN.x - d.x * back + -d.z * c.lat, BOULDERS.floorY - 0.2, ARENA_ORIGIN.z - d.z * back + d.x * c.lat);
        const r = c.recoil;
        c.barrel.position.z = -r * r * 1.1;
        c.barrel.rotation.x = -r * r * 0.15;
      }
      // smoke
      for (const p of puffs) {
        if (p.life <= 0) continue;
        p.life -= dt;
        p.v.scaleInPlace(Math.max(0, 1 - dt * 2.5));
        p.mesh.position.addInPlaceFromFloats(p.v.x * dt, p.v.y * dt + dt * 0.6, p.v.z * dt);
        p.size += dt * 1.4;
        p.mesh.scaling.setAll(p.size);
        p.mat.alpha = Math.max(0, Math.min(0.8, p.life));
        if (p.life <= 0) p.mesh.setEnabled(false);
      }
      for (let i = 0; i < lamps.length; i++) {
        lamps[i].rotation.y = t * 1.3 + i;
        lamps[i].position.y = BOULDERS.floorY + 2.7 + Math.sin(t * 2 + i) * 0.15;
      }
    },

    seat(): SeatView {
      // per player: own hit sounds + "hit" flash, pass-by whoosh and rumble around this camera, HUD line
      let flash = 0, nextRumble = 0, sndPass = 0;
      /** per pool slot: the shot id that already whooshed past this player */
      const passed: number[] = [];
      const p: BoulderPose = { x: 0, y: 0, z: 0, along: 0, lat: 0, live: false };
      return {
        event(sc, e) {
          const ev = e as { k: string; id?: number };
          if (ev.k !== 'hit' || ev.id !== sc.myId) return;
          sc.audio.play('damage', { gain: 1 });
          sc.audio.play('trapHit', { gain: 0.8, pitch: 0.5 });
          flash = 1.5;
        },
        update(sc, dt) {
          flash = Math.max(0, flash - dt);
          const now = sc.playTime();
          const eye = sc.eye().pos;
          let nearest = Infinity, nearX = 0, nearY = 0, nearZ = 0, nearR = 1;
          for (let k = 0; k < slots.length; k++) {
            const b = slots[k].shot;
            if (!b || now < b.t) continue;
            boulderAt(b, now, p);
            if (!p.live) continue;
            const dd = Math.hypot(p.x - eye.x, p.z - eye.z);
            if (dd < nearest) { nearest = dd; nearX = p.x; nearY = p.y; nearZ = p.z; nearR = b.r; }
            if (passed[k] !== b.i && dd < b.r + 2.5) {
              passed[k] = b.i;
              if (t >= sndPass) { sndPass = t + 0.1; sc.audio.play('diceThrow', { gain: 1, pitch: b.r > 1 ? 0.35 : 0.6 }); }
            }
          }
          if (nearest < 30 && t >= nextRumble) {
            nextRumble = t + 0.16;
            sc.audio.play('diceHit', { at: { x: nearX, y: nearY, z: nearZ }, gain: 0.25, pitch: nearR > 1 ? 0.25 + Math.random() * 0.06 : 0.45 + Math.random() * 0.1 });
          }
        },
        hud(sc) {
          const m = sc.meta() as ReturnType<MgViewContext['meta']> | null;
          if (!m) return '';
          const alive = m.participants.length - m.out.length;
          const w = st?.w ?? 0;
          if (m.stage !== 'play') return `Noch ${alive} im Spiel`;
          if (m.out.includes(sc.myId)) return `Abgeräumt! Noch ${alive} · Welle ${w}`;
          const head = flash > 0 ? '💥 Getroffen! · ' : '';
          const dodged = m.scores[sc.myId] ?? 0;
          return `${head}Noch ${alive} · Welle ${Math.max(1, w)} · ${dodged}× ausgewichen`;
        },
      };
    },

    dispose() {
      for (const o of own) o.dispose();
      for (const m of mats) m.dispose();
      boom?.dispose();
      boom = null;
      own.length = 0; mats.length = 0; slots.length = 0; cannons.length = 0; puffs.length = 0; lamps = [];
      st = null;
      sndWarn = sndFire = 0;
    },
  };
}
