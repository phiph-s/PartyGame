import { Color3, Mesh, MeshBuilder, PointLight, StandardMaterial, Vector3 } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { LAVA, lavaHeight, lavaSpeed } from '@party/shared/minigames/lava.ts';
import { EYE_OFFSET } from '@party/shared/movement.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

const FOOT = 0.9;
const HOT = Color3.FromHexString('#ff5a1f');
const BRIGHT = Color3.FromHexString('#ffb347');

interface Ember { m: Mesh; vx: number; vy: number; vz: number; life: number; max: number; s: number }
interface Bubble { m: Mesh; x: number; z: number; t: number; dur: number; r: number }
interface Crust { m: Mesh; x: number; z: number; ph: number; spin: number }

/** Lava steigt view: rising glowing lava plane, crust plates, embers, bubbles, heat glow, cracking ledges. */
export function createLavaView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let lavaMesh: Mesh | null = null, lavaMat: StandardMaterial | null = null;
  let light: PointLight | null = null;
  const embers: Ember[] = [];
  const bubbles: Bubble[] = [];
  const crusts: Crust[] = [];
  let shaking = new Set<number>();
  let finished: number[] = [];
  let beam: Mesh | null = null, beamMat: StandardMaterial | null = null;
  let t = 0, emberAcc = 0, bubbleAcc = 0;
  /** current lava surface height (world y), set in the shared update */
  let ly = 0;
  let ei = 0;

  const mat = (ctx: MgViewContext, name: string, c: string, emissive: number, lit = true) => {
    const m = new StandardMaterial(name, ctx.scene);
    m.diffuseColor = Color3.FromHexString(c);
    m.specularColor = Color3.Black();
    m.emissiveColor = Color3.FromHexString(c).scale(emissive);
    if (!lit) m.disableLighting = true;
    mats.push(m);
    return m;
  };

  const spawnEmber = (x: number, y: number, z: number, burst = 1) => {
    const e = embers[ei++ % embers.length];
    e.m.position.set(x, y, z);
    e.vx = (Math.random() - 0.5) * 1.2 * burst;
    e.vz = (Math.random() - 0.5) * 1.2 * burst;
    e.vy = (1.2 + Math.random() * 2.2) * burst;
    e.max = e.life = 1.2 + Math.random() * 1.8;
    e.s = 0.6 + Math.random() * 0.8;
    e.m.setEnabled(true);
  };

  return {
    mount(ctx) {
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      // --- lava surface ---
      lavaMat = mat(ctx, 'lvLava', '#ff5a1f', 1, false);
      lavaMesh = MeshBuilder.CreateDisc('lvLava', { radius: 160, tessellation: 40 }, ctx.scene);
      lavaMesh.rotation.x = Math.PI / 2;
      lavaMesh.position.set(ox, oy + lavaHeight(0), oz);
      lavaMesh.material = lavaMat;
      lavaMesh.isPickable = false;
      own.push(lavaMesh);
      // brighter inner pool around the tower
      const pool = MeshBuilder.CreateDisc('lvPool', { radius: 26, tessellation: 9 }, ctx.scene);
      pool.parent = lavaMesh;
      pool.position.z = -0.03; // local -Z = up (the disc is rotated flat)
      pool.material = mat(ctx, 'lvPool', '#ffb347', 1, false);
      pool.isPickable = false;
      own.push(pool);

      // --- dark crust plates drifting on the lava ---
      const crustMat = mat(ctx, 'lvCrust', '#5a2a1a', 0.25);
      for (let i = 0; i < 26; i++) {
        const a = (i / 26) * Math.PI * 2 + Math.random() * 0.2, d = 11 + Math.random() * 28;
        const m = MeshBuilder.CreateCylinder('lvCrust', { diameter: 1.2 + Math.random() * 2.6, height: 0.25, tessellation: 5 + (i % 3) }, ctx.scene);
        m.convertToFlatShadedMesh();
        m.material = crustMat;
        m.isPickable = false;
        own.push(m);
        crusts.push({ m, x: ox + Math.cos(a) * d, z: oz + Math.sin(a) * d, ph: Math.random() * 6, spin: (Math.random() - 0.5) * 0.3 });
      }
      // --- embers (pool) ---
      const emberMat = mat(ctx, 'lvEmber', '#ffd36e', 1, false);
      for (let i = 0; i < 60; i++) {
        const m = MeshBuilder.CreateBox('lvEmber', { size: 0.09 }, ctx.scene);
        m.material = emberMat;
        m.isPickable = false;
        m.setEnabled(false);
        own.push(m);
        embers.push({ m, vx: 0, vy: 0, vz: 0, life: 0, max: 1, s: 1 });
      }
      // --- bubbles (pool) ---
      const bubMat = mat(ctx, 'lvBubble', '#ff8a2a', 0.9, false);
      for (let i = 0; i < 10; i++) {
        const m = MeshBuilder.CreateSphere('lvBubble', { diameter: 1, segments: 3 }, ctx.scene);
        m.convertToFlatShadedMesh();
        m.material = bubMat;
        m.isPickable = false;
        m.setEnabled(false);
        own.push(m);
        bubbles.push({ m, x: 0, z: 0, t: 0, dur: 0, r: 1 });
      }
      // --- golden beam above the summit: the goal ---
      beamMat = mat(ctx, 'lvBeam', '#ffe08a', 1, false);
      beamMat.alpha = 0.22;
      beamMat.backFaceCulling = false;
      beam = MeshBuilder.CreateCylinder('lvBeam', { diameterTop: LAVA.summitR * 1.2, diameterBottom: LAVA.summitR * 1.7, height: 14, tessellation: 6, cap: 0 }, ctx.scene);
      beam.position.set(ox, oy + LAVA.summit + 7, oz);
      beam.material = beamMat;
      beam.isPickable = false;
      own.push(beam);
      // --- warm glow from below ---
      light = new PointLight('lvLight', new Vector3(ox, oy, oz), ctx.scene);
      light.diffuse = Color3.FromHexString('#ff7a30');
      light.specular = Color3.Black();
      light.range = 22;
      light.intensity = 0.8;
    },

    state(_ctx, s) {
      const st = s as { s: number[]; f?: number[] };
      shaking = new Set(st.s);
      finished = st.f ?? [];
    },

    event(ctx, e) {
      const ev = e as { k: string; i?: number; id?: number; x?: number; y?: number; z?: number };
      if (ev.k === 'drop' && ev.i !== undefined) {
        const o = ctx.arena.objects[ev.i];
        ctx.audio.play('trapHit', { at: o, gain: 0.35, pitch: 0.55 + Math.random() * 0.2 });
      } else if (ev.k === 'back' && ev.i !== undefined) {
        ctx.audio.play('hop', { at: ctx.arena.objects[ev.i], gain: 0.25, pitch: 0.8 });
      } else if (ev.k === 'finish' && ev.id !== undefined) {
        const place = (ev as { place?: number }).place ?? 1;
        if (!finished.includes(ev.id)) finished = [...finished, ev.id];
        const at = { x: ev.x!, y: ev.y!, z: ev.z! };
        ctx.effects.confetti(at);
        // local players get their trophy in their SeatView
        if (!ctx.isLocal(ev.id)) ctx.audio.play(place === 1 ? 'trophy' : 'coin', { at, gain: 0.7 });
      } else if (ev.k === 'burn') {
        const me = ev.id !== undefined && ctx.isLocal(ev.id);
        ctx.audio.play('damage', { at: { x: ev.x!, y: ev.y!, z: ev.z! }, gain: me ? 1 : 0.6, pitch: 0.55 });
        for (let i = 0; i < 24; i++) spawnEmber(ev.x! + (Math.random() - 0.5), ev.y! + 0.1, ev.z! + (Math.random() - 0.5), 2.2);
      }
    },

    update(ctx, dt) {
      t += dt;
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      const pt = Math.max(0, ctx.playTime());
      ly = oy + lavaHeight(pt);
      // --- lava surface: rises with the shared curve, color pulses ---
      if (lavaMesh && lavaMat) {
        lavaMesh.position.y = ly + Math.sin(t * 1.3) * 0.04;
        const k = 0.5 + 0.5 * Math.sin(t * 2.1) * Math.sin(t * 0.73 + 1);
        Color3.LerpToRef(HOT, BRIGHT, k * 0.45, lavaMat.emissiveColor);
      }
      for (const c of crusts) {
        c.ph += dt * 0.4;
        c.m.position.set(c.x + Math.sin(c.ph) * 0.6, ly + 0.08 + Math.sin(c.ph * 2.3) * 0.04, c.z + Math.cos(c.ph * 0.7) * 0.6);
        c.m.rotation.y += c.spin * dt;
      }
      // the primary seat's camera drives the shared glow light and the bubble sounds
      const eye = ctx.eye().pos;
      const out = ctx.meta().out.includes(ctx.myId) || finished.includes(ctx.myId);
      const distBelow = out ? 99 : eye.y - EYE_OFFSET - FOOT - ly;
      const locals = ctx.locals();
      if (beam && beamMat) {
        beam.rotation.y = t * 0.4;
        beamMat.alpha = (ly > oy + LAVA.summit ? 0.06 : 0.16) + 0.08 * Math.sin(t * 3);
      }
      // --- embers rising around the camera and the tower ---
      emberAcc += dt * 22;
      while (emberAcc > 1) {
        emberAcc--;
        const near = Math.random() < 0.6;
        const a = Math.random() * Math.PI * 2, d = near ? 2 + Math.random() * 10 : 4 + Math.random() * 14;
        // split-screen: around a random local player
        const lp = near && locals.length > 1 ? ctx.posOf(locals[Math.floor(Math.random() * locals.length)]) : undefined;
        const c = lp ?? eye;
        const cx = near ? c.x : ox, cz = near ? c.z : oz;
        spawnEmber(cx + Math.cos(a) * d, ly + 0.1, cz + Math.sin(a) * d);
      }
      for (const e of embers) {
        if (e.life <= 0) continue;
        e.life -= dt;
        if (e.life <= 0) { e.m.setEnabled(false); continue; }
        e.m.position.x += (e.vx + Math.sin(t * 3 + e.s * 9) * 0.3) * dt;
        e.m.position.y += e.vy * dt;
        e.m.position.z += e.vz * dt;
        e.m.scaling.setAll(e.s * Math.min(1, e.life / e.max * 2));
      }
      // --- bubbles that swell and pop near the tower ---
      bubbleAcc += dt * 3;
      if (bubbleAcc > 1) {
        bubbleAcc--;
        const b = bubbles.find((q) => q.t >= q.dur);
        if (b) {
          const a = Math.random() * Math.PI * 2, d = LAVA.baseR + 1 + Math.random() * 14;
          b.x = ox + Math.cos(a) * d; b.z = oz + Math.sin(a) * d;
          b.t = 0; b.dur = 0.8 + Math.random() * 0.8; b.r = 0.5 + Math.random() * 1.1;
          b.m.setEnabled(true);
        }
      }
      for (const b of bubbles) {
        if (b.t >= b.dur) continue;
        b.t += dt;
        const p = b.t / b.dur;
        if (p >= 1) {
          b.m.setEnabled(false);
          for (let i = 0; i < 4; i++) spawnEmber(b.x, ly + 0.2, b.z, 1.4);
          if (Math.hypot(b.x - eye.x, b.z - eye.z) < 14) ctx.audio.play('land', { at: { x: b.x, y: ly, z: b.z }, gain: 0.12, pitch: 0.4 + Math.random() * 0.2 });
          continue;
        }
        const s = b.r * Math.sin(p * Math.PI * 0.5);
        b.m.scaling.set(s, s * 0.7, s);
        b.m.position.set(b.x, ly, b.z);
      }
      // --- glow light follows the lava under the camera ---
      if (light) {
        light.position.set(eye.x, ly + 1.5, eye.z);
        light.intensity = 0.15 + Math.max(0, 0.7 - Math.max(0, distBelow) / 10) + Math.sin(t * 5) * 0.05;
      }
      // --- cracking ledges wobble ---
      const off = ctx.meta().off;
      for (const i of shaking) {
        const m = ctx.meshes[i], o = ctx.arena.objects[i];
        if (!m || off.includes(i)) continue;
        m.unfreezeWorldMatrix();
        m.position.set(o.x + Math.sin(t * 61 + i) * 0.06, o.y + Math.sin(t * 47 + i) * 0.04, o.z + Math.cos(t * 53 + i) * 0.06);
      }
    },

    seat(): SeatView {
      // per player: heat vignette, distance to the lava, summit timer, warning beeps, HUD line
      let overlay: HTMLDivElement | null = null;
      let topT = 0, beep = 0, distBelow = 99;
      return {
        mount(sc) {
          overlay = document.createElement('div');
          overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4;opacity:0;transition:opacity .15s;'
            + 'background:radial-gradient(ellipse at center, rgba(255,90,20,0) 45%, rgba(255,70,10,.55) 100%);';
          sc.hudRoot.appendChild(overlay);
        },
        event(sc, e) {
          const ev = e as { k: string; id?: number };
          if (ev.k === 'finish' && ev.id === sc.myId) sc.audio.play('trophy', { gain: 1 });
        },
        update(sc, dt) {
          const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
          const eye = sc.eye().pos;
          const out = sc.meta().out.includes(sc.myId) || finished.includes(sc.myId);
          distBelow = out ? 99 : eye.y - EYE_OFFSET - FOOT - ly;
          // standing on the summit (local guess, the server decides)
          const feet = eye.y - EYE_OFFSET - FOOT;
          const onSummit = !out && Math.abs(feet - (oy + LAVA.summit)) < 0.4 && Math.hypot(eye.x - ox, eye.z - oz) < LAVA.summitR + 0.2;
          topT = onSummit ? topT + dt : 0;
          // --- heat warning ---
          if (overlay) {
            const k = distBelow < 4.5 ? Math.min(1, (4.5 - distBelow) / 4) : 0;
            overlay.style.opacity = (k * (0.75 + 0.25 * Math.sin(t * 9))).toFixed(2);
          }
          beep -= dt;
          if (!out && sc.meta().stage === 'play' && distBelow < 3 && beep <= 0) {
            beep = 0.25 + Math.max(0, distBelow) * 0.15;
            sc.audio.play('click', { gain: 0.5, pitch: 1.6 - Math.max(0, distBelow) * 0.2 });
          }
        },
        hud(sc) {
          const place = finished.indexOf(sc.myId);
          if (place >= 0) return `🏁 Gipfel erreicht – Platz ${place + 1}!`;
          if (sc.meta().out.includes(sc.myId)) return 'Verbrannt! Schau den anderen zu.';
          const pt = sc.playTime();
          if (pt < 0) return 'Gleich steigt die Lava! Ziel: der goldene Gipfel';
          if (topT > 0) return '⛰️ Oben! Kurz stehen bleiben…';
          const d = Math.max(0, distBelow).toFixed(1).replace('.', ',');
          const eye = sc.eye().pos;
          const toTop = Math.max(0, ARENA_ORIGIN.y + LAVA.summit - (eye.y - EYE_OFFSET - FOOT));
          const top = `Gipfel noch ${Math.ceil(toTop)} m`;
          const lead = finished.length ? ` · ${finished.length} schon oben` : '';
          if (distBelow < 3.5) return `🔥 Lava ${d} m unter dir! · ${top}`;
          const v = lavaSpeed(pt);
          return `${top} · Lava ${d} m unter dir${v > 1.2 ? ' · schnell!' : ''}${lead}`;
        },
        dispose() {
          overlay?.remove();
          overlay = null;
          topT = 0; distBelow = 99;
        },
      };
    },

    dispose() {
      for (const m of own) m.dispose();
      own.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
      light?.dispose();
      light = null;
      embers.length = 0; bubbles.length = 0; crusts.length = 0;
      beam = null; beamMat = null; finished = []; shaking = new Set();
    },
  };
}
