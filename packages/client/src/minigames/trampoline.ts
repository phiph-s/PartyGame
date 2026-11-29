import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial } from '@babylonjs/core';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS, EYE_OFFSET } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import {
  BUMPERS, LEVELS, PADS, STATIONS, TRAMP, padActive, padColor, padPhase, padPos, trampIndices,
} from '@party/shared/minigames/trampoline.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

const { x: OX, y: OY, z: OZ } = ARENA_ORIGIN;
const FEET = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;

interface TState { lv: Record<number, number>; fin: number[] }
interface TEvent { k: string; id: number; i?: number; n?: number; b?: number; place?: number; x?: number; y?: number; z?: number }

/** squash-and-stretch spring for one pad (or bumper) */
interface Boing { x: number; v: number }

const PAD_PITCH: Record<string, number> = { normal: 1, strong: 0.85, timed: 1.1, moving: 0.95, super: 0.72 };

/** Trampolin-Turm: glowing springy pads with rising rings, timed-pad warnings, bumper stripes, level signs, summit beacon. */
export function createTrampolineView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  const texs: DynamicTexture[] = [];
  let padMats: StandardMaterial[] = [];
  let rings: { m: Mesh; mat: StandardMaterial; ph: number }[] = [];
  const padBoing: Boing[] = PADS.map(() => ({ x: 0, v: 0 }));
  const bumpBoing: Boing[] = BUMPERS.map(() => ({ x: 0, v: 0 }));
  let ix: ReturnType<typeof trampIndices> | null = null;
  let beacon: Mesh | null = null, beaconMat: StandardMaterial | null = null;
  let t = 0;

  const mat = (ctx: MgViewContext, name: string, hex: string, emissive = 0, alpha = 1, unlit = false) => {
    const m = new StandardMaterial(name, ctx.scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(emissive);
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    m.alpha = alpha;
    m.disableLighting = unlit;
    mats.push(m);
    return m;
  };

  const kick = (b: Boing, s: number) => { b.v -= s; };

  const sign = (ctx: MgViewContext, text: string, bg: string) => {
    const tex = new DynamicTexture('trSign', { width: 128, height: 128 }, ctx.scene, true);
    const g = tex.getContext() as CanvasRenderingContext2D;
    g.fillStyle = bg;
    g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill();
    g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke();
    g.fillStyle = '#ffffff'; g.font = 'bold 72px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 64, 70);
    tex.hasAlpha = true;
    tex.update();
    texs.push(tex);
    const m = new StandardMaterial('trSignMat', ctx.scene);
    m.diffuseTexture = tex;
    m.useAlphaFromDiffuseTexture = true;
    m.emissiveColor = new Color3(0.8, 0.8, 0.8);
    m.specularColor = Color3.Black();
    m.backFaceCulling = false;
    mats.push(m);
    const p = MeshBuilder.CreatePlane('trSignPlane', { size: 1.3 }, ctx.scene);
    p.material = m;
    p.billboardMode = Mesh.BILLBOARDMODE_ALL;
    p.isPickable = false;
    own.push(p);
    return p;
  };

  const playPad = (ctx: MgViewContext, i: number, gain: number) => {
    const p = PADS[i];
    const q = padPos(p, ctx.playTime());
    const at = { x: OX + q.x, y: OY + p.top, z: OZ + q.z };
    ctx.audio.play('hop', { at, gain, pitch: PAD_PITCH[p.kind] * (0.95 + Math.random() * 0.1) });
    ctx.audio.play('land', { at, gain: gain * 0.6, pitch: 0.6 * PAD_PITCH[p.kind] });
    kick(padBoing[i], 9);
  };

  return {
    mount(ctx) {
      ix = trampIndices(ctx.arena);
      // glowing pad tops (own unlit materials) + base unfrozen for the springy squash
      padMats = PADS.map((p, i) => {
        const m = mat(ctx, 'trPad' + i, padColor(p), 0.85, 1, false);
        const glow = ctx.meshes[ix!.glow[i]];
        if (glow) { glow.material = m; glow.unfreezeWorldMatrix(); glow.receiveShadows = false; }
        ctx.meshes[ix!.base[i]]?.unfreezeWorldMatrix();
        return m;
      });
      // rising rings above each pad ("jump here")
      rings = PADS.map((p, i) => {
        const rm = mat(ctx, 'trRing' + i, padColor(p), 1, 0.6, true);
        const m = MeshBuilder.CreateTorus('trRing', { diameter: p.r * 1.7, thickness: 0.09, tessellation: 8 }, ctx.scene);
        m.material = rm;
        m.isPickable = false;
        own.push(m);
        return { m, mat: rm, ph: i * 0.37 };
      });
      // bumpers: white stripes + a cap, parented to the moving cylinders
      const stripe = mat(ctx, 'trStripe', '#ffffff', 0.25);
      const cap = mat(ctx, 'trCap', '#ffd23f', 0.3);
      BUMPERS.forEach((_, i) => {
        const bm = ctx.meshes[ix!.bump[i]];
        if (!bm) return;
        for (const y of [-0.3, 0.2]) {
          const s = MeshBuilder.CreateCylinder('trStripe', { diameter: TRAMP.bumperR * 2 + 0.04, height: 0.16, tessellation: 8 }, ctx.scene);
          s.parent = bm; s.position.y = y; s.material = stripe; s.isPickable = false;
          own.push(s);
        }
        const c = MeshBuilder.CreateCylinder('trCap', { diameterTop: 0.25, diameterBottom: TRAMP.bumperR * 2 + 0.1, height: 0.35, tessellation: 8 }, ctx.scene);
        c.parent = bm; c.position.y = TRAMP.bumperH / 2 + 0.17; c.material = cap; c.isPickable = false;
        ctx.shadow.addShadowCaster(c, false);
        own.push(c);
      });
      // level number signs floating at each station's outer rim
      const sc = ['#888888', '#3fa7ff', '#ffb020', '#3fbf5a', '#ff7a50', '#9a6bff', '#3fa7ff', '#ffb020', '#ff5a5f'];
      STATIONS.forEach((s, k) => {
        if (k === 0) return;
        const p = sign(ctx, k === LEVELS ? '★' : String(k), sc[k]);
        const d = Math.hypot(s.x, s.z) || 1;
        p.position.set(OX + s.x + (s.x / d) * (s.r - 0.2), OY + s.top + 2.4, OZ + s.z + (s.z / d) * (s.r - 0.2));
      });
      // summit beacon: tall soft light column so everybody sees where to go
      const sm = STATIONS[LEVELS];
      beaconMat = mat(ctx, 'trBeacon', '#ffe066', 1, 0.18, true);
      beaconMat.backFaceCulling = false;
      beacon = MeshBuilder.CreateCylinder('trBeacon', { diameterTop: 2.2, diameterBottom: 3.2, height: 30, tessellation: 8, cap: Mesh.NO_CAP }, ctx.scene);
      beacon.position.set(OX + sm.x, OY + sm.top + 15, OZ + sm.z);
      beacon.material = beaconMat;
      beacon.isPickable = false;
      own.push(beacon);
    },

    /** shared side: world effects + sounds of remote players (a local player's own sounds: its SeatView) */
    event(ctx, e) {
      const ev = e as TEvent;
      const remote = !ctx.isLocal(ev.id);
      if (ev.k === 'pad' && ev.i !== undefined) {
        if (remote) playPad(ctx, ev.i, 0.6);
      } else if (ev.k === 'lv') {
        if (remote) ctx.audio.play('select', { at: ctx.posOf(ev.id), gain: 0.3 });
      } else if (ev.k === 'fin') {
        const p = { x: ev.x ?? 0, y: (ev.y ?? 0) - 0.9, z: ev.z ?? 0 };
        ctx.effects.confetti(p);
        ctx.effects.confetti({ x: p.x + 1.5, y: p.y, z: p.z });
        if (remote) { ctx.audio.play('coin', { at: p, gain: 0.6 }); ctx.effects.trophyOver(() => ctx.posOf(ev.id), 3); }
      } else if (ev.k === 'bump') {
        if (ev.b !== undefined) kick(bumpBoing[ev.b], 7);
        if (remote) ctx.audio.play('trapHit', { at: { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 }, gain: 0.45, pitch: 1.4 });
        if (remote || ctx.locals().length > 1) ctx.figure(ev.id)?.hit(1.2);
      }
    },

    update(ctx, dt) {
      t += dt;
      if (!ix) return;
      const pt = ctx.playTime();
      const off = ctx.meta().off;
      // springs (stiff, bouncy)
      const step = (b: Boing) => { b.v += (-b.x * 260 - b.v * 9) * dt; b.x += b.v * dt; };
      PADS.forEach((p, i) => {
        const b = padBoing[i];
        step(b);
        const glow = ctx.meshes[ix!.glow[i]], base = ctx.meshes[ix!.base[i]];
        const sq = Math.max(-0.6, Math.min(0.6, b.x * 0.06));
        const gOff = off.includes(ix!.glow[i]);
        if (base) base.scaling.set(1 - sq * 0.4, 1 + sq * 1.5, 1 - sq * 0.4);
        if (glow && !gOff) {
          glow.scaling.set(1 - sq * 0.5, 1 + sq * 2, 1 - sq * 0.5);
          if (p.kind !== 'moving') glow.position.y = OY + p.top + TRAMP.padBaseH + 0.03 + sq * 0.25;
        }
        // glow pulse; timed pads blink before switching off and are dark while off
        const m = padMats[i];
        let k = 0.75 + 0.2 * Math.sin(t * 4 + i);
        if (p.kind === 'timed' && pt >= 0) {
          const ph = padPhase(p, pt);
          if (ph >= TRAMP.timedOn) k = 0.1;
          else if (TRAMP.timedOn - ph < TRAMP.timedWarn) k = Math.sin(t * 40) > 0 ? 1.2 : 0.15;
        }
        m.emissiveColor.copyFrom(m.diffuseColor).scaleInPlace(k + Math.max(0, -b.x * 0.05));
        // rising ring
        const r = rings[i];
        const active = pt < 0 || padActive(p, pt);
        r.m.setEnabled(active);
        if (active) {
          const q = padPos(p, Math.max(0, pt));
          const ph = ((t * 0.8 + r.ph) % 1);
          r.m.position.set(OX + q.x, OY + p.top + 0.3 + ph * 2.2, OZ + q.z);
          r.m.scaling.setAll(1 - ph * 0.35);
          r.mat.alpha = 0.7 * (1 - ph);
        }
      });
      BUMPERS.forEach((_, i) => {
        const b = bumpBoing[i];
        step(b);
        const m = ctx.meshes[ix!.bump[i]];
        if (m) { const s = Math.max(-0.4, Math.min(0.4, b.x * 0.05)); m.scaling.set(1 - s, 1 + s * 0.6, 1 - s); }
      });
      if (beaconMat) beaconMat.alpha = 0.13 + 0.06 * Math.sin(t * 2);
      if (beacon) beacon.rotation.y += dt * 0.3;
    },

    /** one local climber: level / place, instant own pad boing, own sounds, HUD line */
    seat(): SeatView {
      let myLevel = 0, myPlace = 0;
      let localPadAt = -9, localPadCd = 0;
      let lvFlash = 0;
      return {
        state(sc, s) {
          const st = s as TState;
          const n = st.lv[sc.myId] ?? 0;
          if (n > myLevel) lvFlash = 1;
          myLevel = n;
          const place = st.fin.indexOf(sc.myId);
          myPlace = place >= 0 ? place + 1 : 0;
        },

        event(sc, e) {
          const ev = e as TEvent;
          if (ev.id !== sc.myId) return;
          if (ev.k === 'pad' && ev.i !== undefined) {
            if (sc.playTime() - localPadAt < 0.8) return; // already played locally
            playPad(sc, ev.i, 1);
          } else if (ev.k === 'lv') {
            sc.audio.play('itemGet', { gain: 0.8 }); myLevel = Math.max(myLevel, ev.n ?? 0); lvFlash = 1;
          } else if (ev.k === 'fin') {
            sc.audio.play('trophy', { at: { x: ev.x ?? 0, y: (ev.y ?? 0) - 0.9, z: ev.z ?? 0 }, gain: 1 });
            myPlace = ev.place ?? myPlace;
          } else if (ev.k === 'bump') {
            sc.audio.play('trapHit', { at: { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 }, gain: 0.8, pitch: 1.4 });
            sc.audio.play('damage', { gain: 0.6, pitch: 1.2 });
          } else if (ev.k === 'respawn') {
            sc.audio.play('reveal', { gain: 0.6 });
          }
        },

        update(sc, dt) {
          const pt = sc.playTime();
          lvFlash = Math.max(0, lvFlash - dt * 1.2);
          localPadCd = Math.max(0, localPadCd - dt);
          // local pad detection: instant boing for my own launch (the server's launch arrives a moment later)
          if (pt >= 0 && localPadCd <= 0 && !myPlace) {
            const eye = sc.eye();
            const feet = eye.pos.y - EYE_OFFSET - FEET - OY;
            for (let i = 0; i < PADS.length; i++) {
              const p = PADS[i];
              const surf = p.top + TRAMP.padBaseH;
              if (feet < surf - TRAMP.trigBelow || feet > surf + 0.35 || !padActive(p, pt)) continue;
              const q = padPos(p, pt);
              if (Math.hypot(eye.pos.x - OX - q.x, eye.pos.z - OZ - q.z) > p.r + TRAMP.trigExtraR) continue;
              playPad(sc, i, 1);
              localPadAt = pt;
              localPadCd = 0.9;
              break;
            }
          }
        },

        hud(sc) {
          if (myPlace) return `🏁 Oben! Platz ${myPlace}`;
          const eye = sc.eye();
          const h = Math.max(0, Math.round(eye.pos.y - EYE_OFFSET - FEET - OY));
          const lv = lvFlash > 0.5 ? `⭐ Level ${myLevel}/${LEVELS}` : `Level ${myLevel}/${LEVELS}`;
          if (sc.playTime() < 0) return `🦘 Gipfel auf ${STATIONS[LEVELS].top} m – tritt auf die Sprungfelder!`;
          return `Höhe ${h} m · ${lv}`;
        },
      };
    },

    dispose(ctx) {
      for (const m of own) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      own.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
      for (const x of texs) x.dispose();
      texs.length = 0;
      rings = [];
      padMats = [];
      ix = null;
      beacon = null;
      beaconMat = null;
    },
  };
}
