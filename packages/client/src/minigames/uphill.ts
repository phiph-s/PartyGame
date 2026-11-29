import { Color3, Mesh, MeshBuilder, StandardMaterial, VertexBuffer, type InstancedMesh, type Scene } from '@babylonjs/core';
import {
  K_BALL, K_BARREL, K_BOULDER, K_CAR, K_LOG, KINDS, UH, UH_TOTAL, obstacleEndTime, obstaclePose, slopeAt, surfaceY,
  type Obstacle, type ObstaclePose,
} from '@party/shared/minigames/uphill.ts';
import { Boom } from './coinrain.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Gipfelsturm view: pooled low-poly obstacles (snowballs, barrels, boulders, logs, cars) following
 * the shared deterministic path, dropping out of the hopper above the gate, rolling down and
 * smashing on cover rocks. Rumble/whoosh sounds, hit explosions, a height ladder on the right
 * edge of the screen (everyone's position on the mountain) and a red flash when you get hit.
 */

interface Slot { o: Obstacle | null; k: number; mesh: Mesh; extra: Mesh | null; mat: StandardMaterial; passed: boolean; broke: boolean; warn: InstancedMesh | null }
interface Wire { o: Obstacle[]; f: number[]; h: Record<string, number> }

const POOL = [44, 38, 22, 10, 16]; // sky drops (snowballs, barrels, boulders) rain all game long
const CAR_COLORS = ['#ff5a5f', '#3d9bff', '#ffd23f', '#9be27a', '#c47dff'];
const BARREL_COLORS = ['#e0583e', '#3f7fd6', '#e8b33a', '#4fb36a', '#d65aa8'];

/** merge colored parts (each [mesh, hex]) into one flat-shaded vertex-colored mesh */
function merged(parts: [Mesh, string][], name: string): Mesh {
  for (const [m, hex] of parts) {
    m.bakeCurrentTransformIntoVertices();
    m.convertToFlatShadedMesh();
    const c = Color3.FromHexString(hex);
    const n = m.getTotalVertices(), col = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b, 1], i * 4);
    m.setVerticesData(VertexBuffer.ColorKind, col);
  }
  const out = Mesh.MergeMeshes(parts.map(([m]) => m), true)!;
  out.name = name;
  out.isPickable = false;
  return out;
}

export function createUphillView(): MinigameView {
  const slots: Slot[] = [];
  const mats: StandardMaterial[] = [];
  const meshes: Mesh[] = [];
  let boom: Boom | null = null;
  let st: Wire | null = null;
  let flag: Mesh | null = null;
  let clock = 0, sndSpawn = 0, sndPass = 0, nextRumble = 0;
  const pose: ObstaclePose = { x: 0, y: 0, z: 0, pitch: 0, along: 0, live: false, done: false };
  /** where the local players are (x/z), for "near me" sounds: the eye with one player, every local player's position in split screen */
  const ears: { x: number; z: number }[] = [];
  const earPool: { x: number; z: number }[] = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }];
  const heightOf = (ctx: MgViewContext, id: number) => {
    const p = ctx.posOf(id);
    return p ? Math.max(0, Math.min(UH_TOTAL, p.y - 1 - UH.y0)) : 0;
  };

  const mk = (scene: Scene, hex: string, glow = 0.12) => {
    const m = new StandardMaterial('uhMat', scene);
    m.diffuseColor = Color3.FromHexString(hex);
    m.emissiveColor = Color3.FromHexString(hex).scale(glow);
    m.specularColor = new Color3(0.08, 0.08, 0.08);
    mats.push(m);
    return m;
  };

  const rock = (scene: Scene, seed: number, radius: number) => {
    const m = MeshBuilder.CreateIcoSphere('uhRock', { radius, subdivisions: 1, updatable: true }, scene);
    const p = m.getVerticesData(VertexBuffer.PositionKind)!;
    for (let i = 0; i < p.length; i += 3) {
      const h = Math.sin(p[i] * 12.9898 + p[i + 1] * 78.233 + p[i + 2] * 37.719 + seed) * 43758.5453;
      const k = 0.84 + (h - Math.floor(h)) * 0.26;
      p[i] *= k; p[i + 1] *= k; p[i + 2] *= k;
    }
    m.updateVerticesData(VertexBuffer.PositionKind, p);
    m.convertToFlatShadedMesh();
    m.isPickable = false;
    return m;
  };

  const build = (scene: Scene, k: number, i: number): Slot => {
    let mesh: Mesh, extra: Mesh | null = null, mat: StandardMaterial;
    if (k === K_BALL) {
      mesh = MeshBuilder.CreateIcoSphere('uhBall', { radius: KINDS[k].r, subdivisions: 1, flat: true }, scene);
      mat = mk(scene, '#f4f8ff', 0.35);
    } else if (k === K_BOULDER) {
      mesh = rock(scene, i * 3.7, KINDS[k].r);
      mat = mk(scene, i % 2 ? '#9a93ad' : '#a8876a', 0.1);
    } else if (k === K_BARREL) {
      const r = KINDS[k].r, hl = KINDS[k].lat - 0.05;
      const parts: [Mesh, string][] = [];
      const body = MeshBuilder.CreateCylinder('b', { diameter: r * 2, height: hl * 2, tessellation: 8 }, scene);
      parts.push([body, '#ffffff']);
      for (const y of [-hl * 0.6, hl * 0.6]) {
        const band = MeshBuilder.CreateCylinder('b', { diameter: r * 2.08, height: 0.1, tessellation: 8 }, scene);
        band.position.y = y;
        parts.push([band, '#6b6b78']);
      }
      for (const p of parts) p[0].rotation.z = Math.PI / 2;
      for (const p of parts) { p[0].position.set(p[0].position.y, 0, 0); }
      mesh = merged(parts, 'uhBarrel');
      mat = mk(scene, BARREL_COLORS[i % BARREL_COLORS.length], 0.12);
      mat.diffuseColor = Color3.FromHexString(BARREL_COLORS[i % BARREL_COLORS.length]);
    } else if (k === K_LOG) {
      const r = KINDS[k].r, hl = KINDS[k].lat;
      const log = MeshBuilder.CreateCylinder('l', { diameter: r * 2, height: hl * 2, tessellation: 7 }, scene);
      log.rotation.z = Math.PI / 2;
      const capA = MeshBuilder.CreateCylinder('l', { diameter: r * 1.7, height: 0.04, tessellation: 7 }, scene);
      capA.rotation.z = Math.PI / 2; capA.position.x = hl + 0.01;
      const capB = capA.clone('l');
      capB.position.x = -hl - 0.01;
      const knot = MeshBuilder.CreateBox('l', { width: 0.3, height: 0.25, depth: 0.25 }, scene);
      knot.position.set(hl * 0.3, r * 0.9, 0);
      mesh = merged([[log, '#8a5a3a'], [capA, '#e8c58f'], [capB, '#e8c58f'], [knot, '#6e4529']], 'uhLog');
      mat = mk(scene, '#ffffff', 0.08);
    } else {
      // car: body (colored per slot) + details (wheels, windows, lights) as a second mesh
      const K = KINDS[K_CAR];
      const W = K.lat * 2, L = K.len * 2, H = K.r * 2;
      const body = MeshBuilder.CreateBox('c', { width: W, height: H * 0.5, depth: L }, scene);
      body.position.y = -H * 0.12;
      const cab = MeshBuilder.CreateBox('c', { width: W * 0.86, height: H * 0.42, depth: L * 0.5 }, scene);
      cab.position.set(0, H * 0.3, L * 0.06);
      mesh = merged([[body, '#ffffff'], [cab, '#ffffff']], 'uhCar');
      mat = mk(scene, CAR_COLORS[i % CAR_COLORS.length], 0.12);
      const det: [Mesh, string][] = [];
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const w = MeshBuilder.CreateCylinder('w', { diameter: H * 0.48, height: 0.22, tessellation: 8 }, scene);
        w.rotation.z = Math.PI / 2;
        w.position.set(sx * (W / 2), -H * 0.3, sz * L * 0.32);
        det.push([w, '#24242e']);
      }
      const wf = MeshBuilder.CreateBox('w', { width: W * 0.8, height: H * 0.3, depth: 0.04 }, scene);
      wf.position.set(0, H * 0.3, L * 0.06 - L * 0.25 - 0.01);
      det.push([wf, '#a9e4ff']);
      const wb = wf.clone('w'); wb.position.z = L * 0.06 + L * 0.25 + 0.01;
      det.push([wb, '#a9e4ff']);
      for (const sx of [-1, 1]) {
        const hlb = MeshBuilder.CreateBox('h', { width: 0.3, height: 0.16, depth: 0.05 }, scene);
        hlb.position.set(sx * W * 0.32, -H * 0.05, -L / 2 - 0.02);
        det.push([hlb, '#fff4b0']);
      }
      extra = merged(det, 'uhCarDet');
      const dm = mk(scene, '#ffffff', 0.25);
      extra.material = dm;
      extra.parent = mesh;
    }
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.setEnabled(false);
    meshes.push(mesh);
    if (extra) meshes.push(extra);
    return { o: null, k, mesh, extra, mat, passed: false, broke: false, warn: null };
  };

  const add = (ctx: MgViewContext, o: Obstacle) => {
    if (slots.some((s) => s.o?.i === o.i) || ctx.playTime() > obstacleEndTime(o) + 0.2) return;
    const s = slots.find((q) => !q.o && q.k === o.k);
    if (!s) return;
    s.o = o;
    s.passed = false;
    s.broke = false;
    if (o.k === K_CAR) s.mat.diffuseColor = Color3.FromHexString(CAR_COLORS[o.c % CAR_COLORS.length]);
    if (o.k === K_BARREL) s.mat.diffuseColor = Color3.FromHexString(BARREL_COLORS[o.c % BARREL_COLORS.length]);
    s.mesh.rotation.set(0, o.k === K_BOULDER ? o.c : 0, 0);
    if (clock >= sndSpawn) {
      sndSpawn = clock + 0.15;
      const z0 = o.z ?? UH.spawnZ;
      ctx.audio.play('diceThrow', { at: { x: o.x, y: surfaceY(z0) + 6, z: z0 }, gain: 0.5, pitch: o.k === K_CAR ? 0.5 : 0.7 });
    }
  };

  const release = (s: Slot) => { s.o = null; s.mesh.setEnabled(false); s.warn?.setEnabled(false); };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      boom = new Boom(scene);
      // landing warning for sky drops: a dark disc on the road that grows until impact (instanced)
      const warnBase = MeshBuilder.CreateCylinder('uhWarn', { diameter: 2, height: 0.02, tessellation: 14 }, scene);
      const wm = mk(scene, '#3a0d10', 0);
      wm.alpha = 0.5;
      wm.disableLighting = true;
      wm.emissiveColor = new Color3(0.35, 0.05, 0.05);
      warnBase.material = wm;
      warnBase.isPickable = false;
      warnBase.setEnabled(false);
      meshes.push(warnBase);
      for (let k = 0; k < POOL.length; k++) for (let i = 0; i < POOL[k]; i++) {
        const s = build(scene, k, i);
        ctx.shadow.addShadowCaster(s.mesh, true);
        if (k !== K_CAR && k !== K_LOG) {
          s.warn = warnBase.createInstance('uhWarnI');
          s.warn.isPickable = false;
          s.warn.setEnabled(false);
        }
        slots.push(s);
      }
      ctx.arena.objects.forEach((o, i) => {
        if (o.tag === 'flag') { flag = ctx.meshes[i]; flag?.unfreezeWorldMatrix(); }
        // thin pitched rails: no self-shadow stripes
        if (o.tag === 'rail' || o.tag === 'cover') { const m = ctx.meshes[i]; if (m) m.receiveShadows = false; }
      });
    },

    state(ctx, s) {
      st = s as Wire;
      for (const o of st.o) add(ctx, o);
    },

    event(ctx, e) {
      const ev = e as { k: string; o?: Obstacle; id?: number; x?: number; y?: number; z?: number; kk?: number; n?: number };
      if (ev.k === 'o' && ev.o) add(ctx, ev.o);
      else if (ev.k === 'hit' && ev.id !== undefined) {
        const at = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
        const big = ev.kk === K_CAR || ev.kk === K_BOULDER;
        boom?.fire(at, big ? 1.6 : 1.0);
        if (!ctx.isLocal(ev.id)) ctx.audio.play('trapHit', { at, gain: 0.8, pitch: 0.6 }); // a local player's own: its SeatView
        if (!ctx.isLocal(ev.id) || ctx.locals().length > 1) ctx.figure(ev.id)?.hit(1.4);
        ctx.audio.play('diceHit', { at, gain: 0.8, pitch: big ? 0.4 : 0.7 });
      } else if (ev.k === 'fin' && ev.id !== undefined) {
        const p = ctx.posOf(ev.id);
        if (p) ctx.effects.confetti({ x: p.x, y: p.y - 1, z: p.z });
        if (!ctx.isLocal(ev.id)) ctx.audio.play('reveal', { gain: 0.6 });
      }
    },

    update(ctx, dt) {
      clock += dt;
      const now = ctx.playTime();
      boom?.update(dt);
      ears.length = 0;
      const locals = ctx.locals();
      if (locals.length <= 1) { const e = ctx.eye().pos; earPool[0].x = e.x; earPool[0].z = e.z; ears.push(earPool[0]); }
      else for (let i = 0; i < locals.length && i < earPool.length; i++) {
        const p = ctx.posOf(locals[i]);
        if (p) { earPool[i].x = p.x; earPool[i].z = p.z; ears.push(earPool[i]); }
      }
      let nearest = Infinity, nx = 0, ny = 0, nz = 0, nk = 0;
      for (const s of slots) {
        const o = s.o;
        if (!o) continue;
        if (now > obstacleEndTime(o) + 0.25) { release(s); continue; }
        obstaclePose(o, Math.max(now, o.t), pose);
        const u = now - o.t;
        s.mesh.setEnabled(u > -0.05);
        // sky drop: shadow on the road where it will land
        if (s.warn) {
          const D = o.dd ?? 0;
          const show = D > 0 && u > -0.05 && u < D;
          if (s.warn.isEnabled() !== show) s.warn.setEnabled(show);
          if (show) {
            const z0 = o.z ?? UH.spawnZ, k = Math.max(0, u) / D;
            const r = KINDS[o.k].lat * (0.45 + 0.75 * k);
            s.warn.position.set(o.x, surfaceY(z0) + 0.05, z0);
            s.warn.rotation.x = -slopeAt(z0);
            s.warn.scaling.set(r, 1, r);
          }
        }
        // appear: grow in the hopper
        const grow = Math.min(1, Math.max(0.05, u / 0.25));
        s.mesh.scaling.setAll(grow);
        s.mesh.position.set(pose.x, pose.y, pose.z);
        const K = KINDS[o.k];
        if (o.k === K_CAR) s.mesh.rotation.x = -pose.pitch;
        else s.mesh.rotation.x = -pose.along / K.r;
        // smashed on a cover / at the bottom
        if (pose.done && !s.broke) {
          s.broke = true;
          const onCover = o.e > UH.endZ + 0.1;
          boom?.fire({ x: pose.x, y: pose.y, z: pose.z - K.len * 0.5 }, onCover ? (o.k === K_CAR || o.k === K_BOULDER ? 1.5 : 1) : 0.8);
          if (ears.some((e) => Math.hypot(pose.x - e.x, pose.z - e.z) < 40)) ctx.audio.play('diceHit', { at: pose, gain: 0.7, pitch: 0.5 });
          s.mesh.setEnabled(false);
        }
        if (s.broke) s.mesh.setEnabled(false);
        if (pose.live) {
          for (const eye of ears) {
            const dd = Math.hypot(pose.x - eye.x, pose.z - eye.z);
            if (dd < nearest) { nearest = dd; nx = pose.x; ny = pose.y; nz = pose.z; nk = o.k; }
            if (!s.passed && dd < K.lat + 2.2 && Math.abs(pose.z - eye.z) < 1.5) {
              s.passed = true;
              if (clock >= sndPass) { sndPass = clock + 0.12; ctx.audio.play(o.k === K_CAR ? 'turbo' : 'diceThrow', { gain: 0.8, pitch: o.k === K_CAR ? 1.1 : 0.5 }); }
            }
          }
        }
      }
      if (nearest < 30 && clock >= nextRumble) {
        nextRumble = clock + 0.18;
        ctx.audio.play('diceHit', { at: { x: nx, y: ny, z: nz }, gain: nk === K_CAR ? 0.18 : 0.25, pitch: nk === K_BOULDER ? 0.3 : 0.5 + Math.random() * 0.1 });
      }
      if (flag) flag.rotation.y = Math.sin(clock * 3) * 0.25;
    },

    /** one local climber: red hit flash, message, height ladder (own dot big), own sounds, HUD line */
    seat(): SeatView {
      let root: HTMLDivElement | null = null, ladder: HTMLDivElement | null = null, flashEl: HTMLDivElement | null = null, msgEl: HTMLDivElement | null = null;
      const dots = new Map<number, HTMLDivElement>();
      let flash = 0, fellMsg = 0, finished = false;
      return {
        mount(sc) {
          root = document.createElement('div');
          root.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4;font-family:system-ui,sans-serif;';
          flashEl = document.createElement('div');
          flashEl.style.cssText = 'position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center, transparent 35%, rgba(255,60,40,0.65) 100%);';
          ladder = document.createElement('div');
          ladder.style.cssText = 'position:absolute;right:22px;top:36cqh;height:44cqh;width:10px;border-radius:5px;background:linear-gradient(to top, rgba(143,209,111,0.85), rgba(200,176,138,0.85) 50%, rgba(244,247,255,0.95));box-shadow:0 0 0 2px rgba(14,20,36,0.5);';
          const top = document.createElement('div');
          top.textContent = '🚩';
          top.style.cssText = 'position:absolute;top:-30px;left:-7px;font-size:22px;';
          ladder.appendChild(top);
          msgEl = document.createElement('div');
          msgEl.style.cssText = 'position:absolute;top:28%;left:50%;transform:translateX(-50%);color:#fff;font:900 34px system-ui,sans-serif;text-shadow:0 3px 8px rgba(0,0,0,0.6);opacity:0;transition:opacity 0.25s;white-space:nowrap;';
          root.append(flashEl, ladder, msgEl);
          sc.hudRoot.appendChild(root);
          for (const id of sc.meta().participants) {
            const d = document.createElement('div');
            const me = id === sc.myId;
            d.style.cssText = `position:absolute;left:${me ? -6 : -3}px;width:${me ? 22 : 16}px;height:${me ? 22 : 16}px;border-radius:50%;background:${sc.color(id)};border:${me ? 3 : 2}px solid #fff;box-sizing:border-box;bottom:0;transform:translateY(50%);transition:bottom 0.1s linear;${me ? 'z-index:2;' : ''}`;
            ladder.appendChild(d);
            dots.set(id, d);
          }
        },

        state(sc) { if (st?.f.includes(sc.myId)) finished = true; },

        event(sc, e) {
          const ev = e as { k: string; id?: number; kk?: number; n?: number };
          if (ev.id !== sc.myId) return;
          if (ev.k === 'hit') {
            const big = ev.kk === K_CAR || ev.kk === K_BOULDER;
            flash = 1;
            sc.audio.play('damage', { gain: 0.9 });
            sc.audio.play('trapHit', { gain: 0.8, pitch: big ? 0.5 : 0.8 });
            if (msgEl) { msgEl.textContent = ev.kk === K_CAR ? '🚗 Überfahren!' : '💥 Umgehauen!'; fellMsg = 1.2; }
          } else if (ev.k === 'fall') {
            sc.audio.play('death', { gain: 0.5, pitch: 1.3 });
            flash = 0.6;
            if (msgEl) { msgEl.textContent = '😵 Abgestürzt! Zurück zum Rastplatz'; fellMsg = 1.6; }
          } else if (ev.k === 'fin') {
            finished = true;
            sc.audio.play('trophy', { gain: 1 });
            if (msgEl) { msgEl.textContent = ev.n === 1 ? '🏆 Erster auf dem Gipfel!' : `🚩 Gipfel erreicht! Platz ${ev.n}`; fellMsg = 3; }
          }
        },

        update(sc, dt) {
          flash = Math.max(0, flash - dt * 1.6);
          if (flashEl) flashEl.style.opacity = String(Math.min(1, flash));
          fellMsg = Math.max(0, fellMsg - dt);
          if (msgEl) msgEl.style.opacity = fellMsg > 0 ? '1' : '0';
          const out = sc.meta().out;
          for (const [id, d] of dots) {
            const h = st?.f.includes(id) ? UH_TOTAL : heightOf(sc, id);
            d.style.bottom = `${(h / UH_TOTAL) * 100}%`;
            d.style.opacity = out.includes(id) ? '0.3' : '1';
          }
        },

        hud(sc) {
          const m = sc.meta();
          if (m.stage !== 'play') return `Höhe 0 / ${Math.round(UH_TOTAL)} m`;
          if (m.out.includes(sc.myId)) return 'Du schaust zu';
          const f = st?.f ?? [];
          if (finished || f.includes(sc.myId)) return `🚩 Oben! Platz ${f.indexOf(sc.myId) + 1} · warte auf die anderen`;
          const h = heightOf(sc, sc.myId);
          // place among climbers by current height (finishers ahead)
          let place = 1 + f.length;
          for (const id of m.participants) {
            if (id === sc.myId || f.includes(id) || m.out.includes(id)) continue;
            const q = sc.posOf(id);
            if (q && q.y - 1 - UH.y0 > h) place++;
          }
          return `Höhe ${Math.round(h)} / ${Math.round(UH_TOTAL)} m · Platz ${place}/${m.participants.length}`;
        },

        dispose() {
          root?.remove();
          root = null; ladder = null; flashEl = null; msgEl = null;
          dots.clear();
        },
      };
    },

    dispose(ctx) {
      for (const m of meshes) { ctx.shadow.removeShadowCaster(m, true); m.dispose(); }
      for (const m of mats) m.dispose();
      boom?.dispose();
      boom = null;
      meshes.length = 0; mats.length = 0; slots.length = 0;
      st = null; flag = null;
    },
  };
}
