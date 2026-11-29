import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, type Material } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { BLINK, blinkPhase, PARKOUR_CPS, PARKOUR_FINISH_Z, PARKOUR_GOAL, sweeperIndices } from '@party/shared/minigames/parkour.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

const FLAG_IDLE = '#e8e4da';

interface PState { cp: Record<number, number>; fin: number[] }
interface Ev { k: string; id: number; n?: number; place?: number; x?: number; y?: number; z?: number }

/** Parkour-Rennen: checkpoint flags in your color, goal sign, hazard stripes, blink warnings. */
export function createParkourView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let tex: DynamicTexture | null = null;
  let cps: Record<number, number> = {};
  let fin: number[] = [];
  let blinks: { i: number; g: number; mat: Material | null }[] = [];
  let warnMat: StandardMaterial | null = null;
  let t = 0;

  const mat = (ctx: MgViewContext, name: string, c: string, emissive = 0, list = mats) => {
    const m = new StandardMaterial(name, ctx.scene);
    m.diffuseColor = Color3.FromHexString(c);
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    m.emissiveColor = Color3.FromHexString(c).scale(emissive);
    list.push(m);
    return m;
  };

  return {
    mount(ctx) {
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      const poleMat = mat(ctx, 'pkPole', '#f4f1ea');
      // checkpoint poles (both sides of each checkpoint platform); the flags + plates are per seat (own color)
      for (let k = 1; k < PARKOUR_CPS.length; k++) {
        const c = PARKOUR_CPS[k];
        for (const sx of [-1, 1]) {
          const pole = MeshBuilder.CreateCylinder('pkPole', { diameter: 0.12, height: 3, tessellation: 6 }, ctx.scene);
          pole.position.set(ox + sx * (c.hx - 0.3), oy + c.top + 1.5, oz + c.z0 + 0.4);
          pole.material = poleMat;
          pole.isPickable = false; ctx.shadow.addShadowCaster(pole, false); own.push(pole);
        }
      }
      // "ZIEL" sign on the arch
      tex = new DynamicTexture('pkSign', { width: 512, height: 128 }, ctx.scene, true);
      const g = tex.getContext() as CanvasRenderingContext2D;
      g.fillStyle = '#ff5a5f'; g.fillRect(0, 0, 512, 128);
      g.fillStyle = '#ffffff'; g.font = 'bold 96px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('ZIEL', 256, 68);
      tex.update();
      const sm = new StandardMaterial('pkSignMat', ctx.scene);
      sm.diffuseTexture = tex;
      sm.emissiveColor = new Color3(0.6, 0.6, 0.6);
      sm.specularColor = Color3.Black();
      mats.push(sm);
      for (const side of [-1, 1]) {
        const sign = MeshBuilder.CreatePlane('pkSign', { width: 4, height: 1 }, ctx.scene);
        sign.position.set(ox, oy + PARKOUR_GOAL.top + 5.0, oz + PARKOUR_FINISH_Z + side * 0.42);
        if (side > 0) sign.rotation.y = Math.PI;
        sign.material = sm;
        sign.isPickable = false;
        own.push(sign);
      }
      // hazard stripes on the sweeper bars
      const stripe = mat(ctx, 'pkStripe', '#ffd36e', 0.25);
      for (const i of sweeperIndices(ctx.arena)) {
        const bar = ctx.meshes[i], o = ctx.arena.objects[i];
        if (!bar) continue;
        for (let s = -3; s <= 3; s++) {
          if (s === 0) continue;
          const b = MeshBuilder.CreateBox('pkStripe', { width: 0.35, height: o.hy * 2 + 0.02, depth: o.hz * 2 + 0.02 }, ctx.scene);
          b.parent = bar;
          b.position.x = (s / 3.4) * o.hx;
          b.material = stripe;
          b.isPickable = false;
          own.push(b);
        }
      }
      warnMat = mat(ctx, 'pkWarn', '#ffffff');
      blinks = ctx.arena.objects.flatMap((o, i) => (o.tag?.startsWith('blink:') ? [{ i, g: Number(o.tag.slice(6)), mat: ctx.meshes[i]?.material ?? null }] : []));
    },

    state(_ctx, s) {
      const st = s as PState;
      fin = st.fin;
      cps = st.cp;
    },

    /** shared side: effects + sounds of remote players (a local player's own: its SeatView) */
    event(ctx, e) {
      const ev = e as Ev;
      if (ctx.isLocal(ev.id)) {
        if (ev.k === 'hit' && ctx.locals().length > 1) ctx.figure(ev.id)?.hit(1.5);
        return;
      }
      const p = ctx.posOf(ev.id);
      if (ev.k === 'cp') ctx.audio.play('select', { at: p, gain: 0.3 });
      else if (ev.k === 'fin') {
        if (p) ctx.effects.confetti(p);
        ctx.audio.play('coin', { at: p, gain: 0.5 });
      } else if (ev.k === 'hit') {
        ctx.audio.play('damage', { at: { x: ev.x!, y: ev.y!, z: ev.z! }, gain: 0.5, pitch: 0.8 });
        ctx.figure(ev.id)?.hit(1.5);
      }
    },

    update(ctx, dt) {
      t += dt;
      const pt = ctx.playTime();
      // blinking tiles: flash orange shortly before they drop
      if (warnMat) {
        const k = 0.5 + 0.5 * Math.sin(t * 28);
        warnMat.emissiveColor.set(0.9 * k, 0.35 * k, 0.05);
        for (const b of blinks) {
          const m = ctx.meshes[b.i];
          if (!m) continue;
          const ph = pt >= 0 ? blinkPhase(b.g, pt) : 0;
          const warn = pt >= 0 && ph < BLINK.on && BLINK.on - ph < BLINK.warn;
          const want = warn ? warnMat : b.mat;
          if (m.material !== want) m.material = want;
        }
      }
    },

    /** one local runner: checkpoint flags + plates in MY color (only in my view), own sounds, HUD line */
    seat(): SeatView {
      const flags: Mesh[] = [];
      const fmats: StandardMaterial[] = [];
      let myCp = 0, myPlace = 0, flash = 0;
      const paint = (sc: MgViewContext) => {
        const col = Color3.FromHexString(sc.color(sc.myId)), idle = Color3.FromHexString(FLAG_IDLE);
        fmats.forEach((m, k) => {
          const lit = k + 1 <= myCp;
          m.diffuseColor = lit ? col : idle;
          m.emissiveColor = lit ? col.scale(0.45) : idle.scale(0.35);
        });
      };
      return {
        mount(sc) {
          const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
          for (let k = 1; k < PARKOUR_CPS.length; k++) {
            const c = PARKOUR_CPS[k];
            const fm = mat(sc, 'pkFlag' + k, FLAG_IDLE, 0.35, fmats);
            for (const sx of [-1, 1]) {
              const flag = MeshBuilder.CreateBox('pkFlag', { width: 1.3, height: 0.85, depth: 0.05 }, sc.scene);
              flag.position.set(ox + sx * (c.hx - 0.3) - sx * 0.68, oy + c.top + 2.6, oz + c.z0 + 0.4);
              flag.material = fm;
              flag.convertToFlatShadedMesh();
              flag.isPickable = false;
              sc.shadow.addShadowCaster(flag, false);
              flags.push(flag);
            }
            // number plate on the ground
            const plate = MeshBuilder.CreateBox('pkPlate', { width: 2.2, height: 0.04, depth: 0.6 }, sc.scene);
            plate.position.set(ox, oy + c.top + 0.03, oz + c.z0 + 0.4);
            plate.material = fm;
            plate.isPickable = false;
            flags.push(plate);
          }
          for (const m of flags) sc.onlyMe(m);
          myCp = cps[sc.myId] ?? 0;
          const place = fin.indexOf(sc.myId);
          myPlace = place >= 0 ? place + 1 : 0;
          paint(sc);
        },

        state(sc) {
          const n = cps[sc.myId] ?? 0;
          if (n !== myCp) { myCp = n; paint(sc); }
          const place = fin.indexOf(sc.myId);
          myPlace = place >= 0 ? place + 1 : 0;
        },

        event(sc, e) {
          const ev = e as Ev;
          if (ev.id !== sc.myId) return;
          const eye = sc.eye().pos;
          const p = { x: eye.x, y: eye.y - 1.5, z: eye.z };
          if (ev.k === 'cp') {
            sc.audio.play('itemGet', { at: p, gain: 0.9 });
            flash = 1;
          } else if (ev.k === 'fin') {
            sc.effects.confetti(p);
            sc.audio.play('trophy', { at: p, gain: 1 });
          } else if (ev.k === 'hit') {
            sc.audio.play('damage', { at: { x: ev.x!, y: ev.y!, z: ev.z! }, gain: 0.9, pitch: 0.8 });
          } else if (ev.k === 'respawn') {
            sc.audio.play('reveal', { gain: 0.6 });
          }
        },

        update(sc, dt) {
          // the reached flag flashes
          if (flash <= 0) return;
          flash = Math.max(0, flash - dt * 1.5);
          const m = fmats[myCp - 1];
          if (m) m.emissiveColor = Color3.FromHexString(sc.color(sc.myId)).scale(0.45 + flash * 0.6);
        },

        hud() {
          if (myPlace) return `Ziel! Platz ${myPlace}`;
          return `Checkpoint ${myCp}/${PARKOUR_CPS.length - 1}`;
        },

        dispose(sc) {
          for (const m of flags) { sc.shadow.removeShadowCaster(m, false); m.dispose(); }
          flags.length = 0;
          for (const m of fmats) m.dispose();
          fmats.length = 0;
        },
      };
    },

    dispose(ctx) {
      for (const m of own) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      own.length = 0;
      for (const b of blinks) { const m = ctx.meshes[b.i]; if (m && b.mat) m.material = b.mat; }
      for (const m of mats) m.dispose();
      mats.length = 0;
      tex?.dispose();
    },
  };
}
