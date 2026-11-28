import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, type Material } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { BLINK, blinkPhase, PARKOUR_CPS, PARKOUR_FINISH_Z, PARKOUR_GOAL, sweeperIndices } from '@party/shared/minigames/parkour.ts';
import type { MinigameView } from './types.ts';

const FLAG_IDLE = '#e8e4da';

interface PState { cp: Record<number, number>; fin: number[] }

/** Parkour-Rennen: checkpoint flags in your color, goal sign, hazard stripes, blink warnings. */
export function createParkourView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let tex: DynamicTexture | null = null;
  const flagMats: StandardMaterial[] = [];
  let myCp = 0, myPlace = 0;
  let fin: number[] = [];
  let blinks: { i: number; g: number; mat: Material | null }[] = [];
  let warnMat: StandardMaterial | null = null;
  let t = 0;
  let flash = 0;

  const mat = (ctx: Parameters<NonNullable<MinigameView['mount']>>[0], name: string, c: string, emissive = 0) => {
    const m = new StandardMaterial(name, ctx.scene);
    m.diffuseColor = Color3.FromHexString(c);
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    m.emissiveColor = Color3.FromHexString(c).scale(emissive);
    mats.push(m);
    return m;
  };

  return {
    mount(ctx) {
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      const poleMat = mat(ctx, 'pkPole', '#f4f1ea');
      // checkpoint flags (both sides of each checkpoint platform)
      for (let k = 1; k < PARKOUR_CPS.length; k++) {
        const c = PARKOUR_CPS[k];
        const fm = mat(ctx, 'pkFlag' + k, FLAG_IDLE, 0.35);
        flagMats.push(fm);
        for (const sx of [-1, 1]) {
          const pole = MeshBuilder.CreateCylinder('pkPole', { diameter: 0.12, height: 3, tessellation: 6 }, ctx.scene);
          pole.position.set(ox + sx * (c.hx - 0.3), oy + c.top + 1.5, oz + c.z0 + 0.4);
          pole.material = poleMat;
          const flag = MeshBuilder.CreateBox('pkFlag', { width: 1.3, height: 0.85, depth: 0.05 }, ctx.scene);
          flag.position.set(ox + sx * (c.hx - 0.3) - sx * 0.68, oy + c.top + 2.6, oz + c.z0 + 0.4);
          flag.material = fm;
          flag.convertToFlatShadedMesh();
          for (const m of [pole, flag]) { m.isPickable = false; ctx.shadow.addShadowCaster(m, false); own.push(m); }
        }
        // number plate on the ground
        const plate = MeshBuilder.CreateBox('pkPlate', { width: 2.2, height: 0.04, depth: 0.6 }, ctx.scene);
        plate.position.set(ox, oy + c.top + 0.03, oz + c.z0 + 0.4);
        plate.material = fm;
        plate.isPickable = false;
        own.push(plate);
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

    state(ctx, s) {
      const st = s as PState;
      fin = st.fin;
      const n = st.cp[ctx.myId] ?? 0;
      if (n !== myCp) {
        myCp = n;
        const col = Color3.FromHexString(ctx.color(ctx.myId));
        flagMats.forEach((m, k) => {
          const lit = k + 1 <= myCp;
          m.diffuseColor = lit ? col : Color3.FromHexString(FLAG_IDLE);
          m.emissiveColor = lit ? col.scale(0.45) : Color3.FromHexString(FLAG_IDLE).scale(0.35);
        });
      }
      const place = fin.indexOf(ctx.myId);
      myPlace = place >= 0 ? place + 1 : 0;
    },

    event(ctx, e) {
      const ev = e as { k: string; id: number; n?: number; place?: number; x?: number; y?: number; z?: number };
      const me = ev.id === ctx.myId;
      const p = me ? { x: ctx.eye().pos.x, y: ctx.eye().pos.y - 1.5, z: ctx.eye().pos.z } : ctx.posOf(ev.id);
      if (ev.k === 'cp') {
        ctx.audio.play(me ? 'itemGet' : 'select', { at: p, gain: me ? 0.9 : 0.3 });
        if (me) flash = 1;
      } else if (ev.k === 'fin') {
        if (p) ctx.effects.confetti(p);
        ctx.audio.play(me ? 'trophy' : 'coin', { at: p, gain: me ? 1 : 0.5 });
      } else if (ev.k === 'hit') {
        ctx.audio.play('damage', { at: { x: ev.x!, y: ev.y!, z: ev.z! }, gain: me ? 0.9 : 0.5, pitch: 0.8 });
        ctx.figure(ev.id)?.hit(1.5);
      } else if (ev.k === 'respawn' && me) {
        ctx.audio.play('reveal', { gain: 0.6 });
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
      // flags wave a little; flash when reached
      flash = Math.max(0, flash - dt * 1.5);
      for (let k = 0; k < flagMats.length; k++) {
        if (k + 1 === myCp && flash > 0) {
          const col = Color3.FromHexString(ctx.color(ctx.myId));
          flagMats[k].emissiveColor = col.scale(0.45 + flash * 0.6);
        }
      }
    },

    hud() {
      if (myPlace) return `Ziel! Platz ${myPlace}`;
      return `Checkpoint ${myCp}/${PARKOUR_CPS.length - 1}`;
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
