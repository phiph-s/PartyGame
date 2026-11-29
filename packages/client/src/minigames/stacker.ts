import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, type Scene } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { sliderAxis, sliderOffset, STACKER, towerFrame, type StackPlayer, type StackState } from '@party/shared/minigames/stacker.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Turmbauer view: per player a pooled stack of blocks (sinking one layer per drop so the
 * top stays in view), the sliding block, falling cut-off pieces, perfect flashes and a
 * height label above each tower.
 * Split-screen: screen-edge flash, own sounds, the click on fire and the HUD line are per seat.
 */

const S = STACKER;
const TOP = ARENA_ORIGIN.y + S.topY;

interface Tower {
  id: number;
  frame: ReturnType<typeof towerFrame>;
  blocks: Mesh[];
  slider: Mesh;
  pillar: Mesh;
  label: Mesh;
  labelTex: DynamicTexture;
  labelKey: string;
  ring: Mesh;
  ringMat: StandardMaterial;
  ringT: number;
  ringSize: [number, number];
  matA: StandardMaterial;
  matB: StandardMaterial;
  matS: StandardMaterial;
  /** local copy of the server data (patched immediately by events) */
  d: StackPlayer;
  /** smoothed n for the sinking animation */
  vis: number;
  /** slider hidden until this play time (after a miss / drop) */
  pop: number;
}

interface Piece { mesh: Mesh; vx: number; vy: number; vz: number; sx: number; sz: number; life: number }

export function createStackerView(): MinigameView {
  const towers = new Map<number, Tower>();
  const pieces: Piece[] = [];
  const mats: StandardMaterial[] = [];

  const worldPos = (tw: Tower, cu: number, cv: number) => ({
    x: tw.frame.x + tw.frame.ux * cu + tw.frame.vx * cv,
    z: tw.frame.z + tw.frame.uz * cu + tw.frame.vz * cv,
  });

  const drawLabel = (ctx: MgViewContext, tw: Tower) => {
    const key = `${tw.d.n}|${tw.d.pf}`;
    if (key === tw.labelKey) return;
    tw.labelKey = key;
    const g = tw.labelTex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 512, 256);
    g.fillStyle = 'rgba(30,38,70,0.78)';
    g.beginPath();
    g.roundRect(16, 16, 480, 224, 48);
    g.fill();
    g.lineWidth = 10;
    g.strokeStyle = ctx.color(tw.id);
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '800 54px system-ui, sans-serif';
    g.fillStyle = ctx.color(tw.id);
    g.fillText(ctx.name(tw.id).slice(0, 12), 256, 70);
    g.font = '900 120px system-ui, sans-serif';
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(10,14,30,0.8)';
    g.strokeText(String(tw.d.n), 256, 160);
    g.fillStyle = '#ffffff';
    g.fillText(String(tw.d.n), 256, 160);
    if (tw.d.pf) {
      g.font = '800 40px system-ui, sans-serif';
      g.fillStyle = '#ffd36e';
      g.textAlign = 'right';
      g.fillText(`★${tw.d.pf}`, 470, 210);
    }
    tw.labelTex.update();
  };

  const spawnPiece = (tw: Tower, b: number[], y: number, ax: number, mat: StandardMaterial) => {
    let p = pieces.find((x) => x.life <= 0);
    if (!p) {
      if (pieces.length >= 32) p = pieces.reduce((a, c) => (c.life < a.life ? c : a));
      else {
        const mesh = MeshBuilder.CreateBox('stkPiece', { size: 1 }, tw.slider.getScene());
        mesh.isPickable = false;
        p = { mesh, vx: 0, vy: 0, vz: 0, sx: 0, sz: 0, life: 0 };
        pieces.push(p);
      }
    }
    const w = worldPos(tw, b[0], b[1]);
    p.mesh.material = mat;
    p.mesh.position.set(w.x, y, w.z);
    p.mesh.rotation.set(0, tw.frame.yaw, 0);
    p.mesh.scaling.set(Math.max(0.02, b[2]), S.h, Math.max(0.02, b[3]));
    // fly outwards along the cut axis
    const sgn = ax === 0 ? Math.sign(b[0]) || 1 : Math.sign(b[1]) || 1;
    const dx = ax === 0 ? tw.frame.ux : tw.frame.vx, dz = ax === 0 ? tw.frame.uz : tw.frame.vz;
    p.vx = dx * sgn * 1.6; p.vz = dz * sgn * 1.6; p.vy = 1.2;
    p.sx = (ax === 1 ? sgn : 0) * 2.5; p.sz = (ax === 0 ? -sgn : 0) * 2.5;
    p.life = 2.2;
    p.mesh.setEnabled(true);
  };

  const sliderY = (tw: Tower) => TOP + S.h / 2 - (tw.vis - tw.d.n) * S.h;

  let built = false;
  /** ctx.meta() is not available yet during mount, so the towers are built on first use */
  const build = (ctx: MgViewContext) => {
    if (built) return;
    const meta = ctx.meta() as ReturnType<MgViewContext['meta']> | null;
    if (!meta) return;
    built = true;
    {
      const s: Scene = ctx.scene;
      const parts = meta.participants;
      parts.forEach((id, idx) => {
        const frame = towerFrame(idx);
        const c = Color3.FromHexString(ctx.color(id));
        const mk = (name: string, col: Color3, em: number) => {
          const m = new StandardMaterial(name, s);
          m.diffuseColor = col;
          m.emissiveColor = col.scale(em);
          m.specularColor = new Color3(0.12, 0.12, 0.12);
          mats.push(m);
          return m;
        };
        const matA = mk('stkA', c, 0.08);
        const matB = mk('stkB', c.scale(0.78), 0.06);
        const matS = mk('stkS', c, 0.35);
        const blocks: Mesh[] = [];
        for (let k = 0; k < S.sendLayers; k++) {
          const b = MeshBuilder.CreateBox('stkBlock', { size: 1 }, s);
          b.rotation.y = frame.yaw;
          b.isPickable = false;
          b.receiveShadows = true;
          b.setEnabled(false);
          blocks.push(b);
        }
        const slider = MeshBuilder.CreateBox('stkSlider', { size: 1 }, s);
        slider.rotation.y = frame.yaw;
        slider.material = matS;
        slider.isPickable = false;
        ctx.shadow.addShadowCaster(slider, false);
        const pmat = mk('stkPillar', Color3.FromHexString('#c9c2b4'), 0.08);
        const pillar = MeshBuilder.CreateBox('stkPillar', { width: S.base * 0.9, height: 30, depth: S.base * 0.9 }, s);
        pillar.rotation.y = frame.yaw;
        pillar.material = pmat;
        pillar.isPickable = false;
        const labelTex = new DynamicTexture('stkLabel', { width: 512, height: 256 }, s, true);
        labelTex.hasAlpha = true;
        const lm = new StandardMaterial('stkLabelMat', s);
        lm.diffuseTexture = labelTex;
        lm.emissiveColor = Color3.White();
        lm.disableLighting = true;
        lm.useAlphaFromDiffuseTexture = true;
        mats.push(lm);
        const label = MeshBuilder.CreatePlane('stkLabelPlane', { width: 2.4, height: 1.2 }, s);
        label.billboardMode = Mesh.BILLBOARDMODE_Y;
        label.material = lm;
        label.isPickable = false;
        label.position.set(frame.x, TOP + 3.6, frame.z);
        const ringMat = new StandardMaterial('stkRing', s);
        ringMat.disableLighting = true;
        ringMat.emissiveColor = new Color3(1, 0.97, 0.75);
        ringMat.alpha = 0;
        mats.push(ringMat);
        const ring = MeshBuilder.CreateBox('stkRingMesh', { size: 1 }, s);
        ring.rotation.y = frame.yaw;
        ring.material = ringMat;
        ring.isPickable = false;
        ring.setEnabled(false);
        const tw: Tower = {
          id, frame, blocks, slider, pillar, label, labelTex, labelKey: '', ring, ringMat, ringT: 0, ringSize: [1, 1],
          matA, matB, matS, d: { n: 0, pf: 0, ms: 0, v: 0, t0: 0.6, L: [0, 0, S.base, S.base] }, vis: 0, pop: 0,
        };
        towers.set(id, tw);
        drawLabel(ctx, tw);
      });
    }
  };

  return {
    mount(ctx) {
      build(ctx);
    },

    state(ctx, s) {
      build(ctx);
      const st = s as StackState;
      for (const [k, d] of Object.entries(st.p)) {
        const tw = towers.get(Number(k));
        if (!tw) continue;
        // never step back behind a locally applied event
        if (d.v < tw.d.v) continue;
        tw.d = d;
        drawLabel(ctx, tw);
      }
    },

    event(ctx, e) {
      const ev = e as { k: string; id: number; n: number; st?: number; g?: number; nl?: number[]; pc?: number[]; b?: number[]; lt?: number[] | null };
      build(ctx);
      const tw = towers.get(ev.id);
      if (!tw) return;
      const mine = ctx.isLocal(ev.id);
      const top = tw.d.L.slice(-4);
      const yRel = TOP + S.h / 2 - (tw.vis - tw.d.n) * S.h;
      const at = { x: tw.frame.x, y: TOP, z: tw.frame.z };
      const now = ctx.playTime();
      if ((ev.k === 'cut' || ev.k === 'perfect') && ev.nl && ev.n === tw.d.n + 1) {
        // apply immediately (the state follows ~100 ms later)
        const L = tw.d.L.concat(ev.nl);
        tw.d = { ...tw.d, n: ev.n, v: tw.d.v + 1, pf: tw.d.pf + (ev.k === 'perfect' ? 1 : 0), t0: now + S.pause, L: L.slice(-S.sendLayers * 4) };
        tw.pop = now + 0.12;
        drawLabel(ctx, tw);
      }
      if (ev.k === 'cut' && ev.pc) {
        spawnPiece(tw, ev.pc, yRel, sliderAxis(ev.n), tw.matS);
        ctx.audio.play('land', { at, gain: mine ? 1 : 0.5, pitch: 0.8 + Math.min(0.8, ev.n * 0.025) });
      } else if (ev.k === 'perfect') {
        const nl = ev.nl ?? top;
        tw.ringT = 0.6;
        tw.ringSize = [nl[2], nl[3]];
        tw.ring.setEnabled(true);
        const st = ev.st ?? 1;
        ctx.audio.play('coin', { at, gain: mine ? 1 : 0.5, pitch: 1 + Math.min(0.6, (st - 1) * 0.1) });
        if (ev.g) ctx.audio.play('heal', { at, gain: mine ? 0.8 : 0.4 });
        if (st >= 2 || mine) {
          const w = worldPos(tw, nl[0], nl[1]);
          ctx.effects.confetti({ x: w.x, y: TOP - 1.2, z: w.z });
        }
      } else if (ev.k === 'miss' && ev.b) {
        spawnPiece(tw, ev.b, yRel, sliderAxis(ev.n), tw.matS);
        if (ev.lt && ev.n === tw.d.n + 1) {
          // the top block breaks off as well
          spawnPiece(tw, ev.lt, yRel - S.h, sliderAxis(ev.n - 1), tw.d.n % 2 ? tw.matA : tw.matB);
          tw.d = { ...tw.d, n: tw.d.n - 1, L: tw.d.L.slice(0, -4) };
          drawLabel(ctx, tw);
        }
        tw.d = { ...tw.d, v: tw.d.v + 1, ms: tw.d.ms + 1, t0: now + S.missPause };
        tw.pop = now + 0.5;
        ctx.audio.play('trapHit', { at, gain: mine ? 0.9 : 0.45, pitch: 0.7 });
      }
    },

    update(ctx, dt) {
      build(ctx);
      if (!built) return;
      const t = ctx.playTime();
      const playing = ctx.meta().stage === 'play';
      for (const tw of towers.values()) {
        const d = tw.d;
        // sink smoothly towards the current height
        tw.vis += (d.n - tw.vis) * Math.min(1, dt * 7);
        if (Math.abs(d.n - tw.vis) < 0.002) tw.vis = d.n;
        const count = d.L.length / 4;
        const first = d.n + 1 - count;
        for (let k = 0; k < tw.blocks.length; k++) {
          const b = tw.blocks[k];
          if (k >= count) { if (b.isEnabled()) b.setEnabled(false); continue; }
          const i = first + k;
          const o = k * 4;
          const w = worldPos(tw, d.L[o], d.L[o + 1]);
          const y = TOP - S.h / 2 - (tw.vis - i) * S.h;
          b.position.set(w.x, y, w.z);
          b.scaling.set(d.L[o + 2], S.h, d.L[o + 3]);
          b.material = i % 2 ? tw.matA : tw.matB;
          if (!b.isEnabled()) b.setEnabled(true);
        }
        // the pillar carries the base while it is still among the shown layers
        if (first === 0) {
          tw.pillar.setEnabled(true);
          tw.pillar.position.set(tw.frame.x, TOP - S.h - (tw.vis) * S.h - 15, tw.frame.z);
        } else tw.pillar.setEnabled(false);

        // slider
        const showSlider = playing && t >= tw.pop && t >= 0;
        tw.slider.setEnabled(showSlider);
        if (showSlider) {
          const n = d.n + 1;
          const ax = sliderAxis(n);
          const below = d.L.slice(-4);
          const off = sliderOffset(n, t, d.t0);
          const cu = ax === 0 ? below[0] + off : below[0];
          const cv = ax === 1 ? below[1] + off : below[1];
          const w = worldPos(tw, cu, cv);
          const waiting = t < d.t0;
          const k = waiting ? 0.92 + Math.sin(t * 30) * 0.04 : 1;
          tw.slider.position.set(w.x, sliderY(tw), w.z);
          tw.slider.scaling.set(below[2] * k, S.h * k, below[3] * k);
          tw.matS.alpha = waiting ? 0.75 : 1;
        }
        // perfect flash ring
        if (tw.ringT > 0) {
          tw.ringT -= dt;
          const f = 1 - Math.max(0, tw.ringT) / 0.6;
          const top = d.L.slice(-4);
          const w = worldPos(tw, top[0], top[1]);
          tw.ring.position.set(w.x, TOP - S.h / 2 - (tw.vis - d.n) * S.h, w.z);
          tw.ring.scaling.set(tw.ringSize[0] * (1.02 + f * 0.7), S.h * (1.05 - f * 0.8), tw.ringSize[1] * (1.02 + f * 0.7));
          tw.ringMat.alpha = 0.85 * (1 - f);
          if (tw.ringT <= 0) tw.ring.setEnabled(false);
        }
        tw.label.position.y = TOP + 3.6 + Math.sin(t * 2 + tw.frame.yaw) * 0.08;
      }
      // falling pieces
      for (const p of pieces) {
        if (p.life <= 0) continue;
        p.life -= dt;
        p.vy -= 22 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        p.mesh.rotation.x += p.sx * dt;
        p.mesh.rotation.z += p.sz * dt;
        if (p.life < 0.4) p.mesh.scaling.scaleInPlace(Math.max(0, 1 - dt * 4));
        if (p.life <= 0) p.mesh.setEnabled(false);
      }
    },

    seat(): SeatView {
      let flashEl: HTMLDivElement | null = null;
      let flash = 0;
      let flashColor = '255,255,255';
      return {
        mount(sc) {
          flashEl = document.createElement('div');
          flashEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;z-index:5;';
          sc.hudRoot.appendChild(flashEl);
        },

        event(sc, e) {
          const ev = e as { k: string; id: number; b?: number[]; pc?: number[] };
          if (ev.id !== sc.myId || !towers.has(ev.id)) return;
          if (ev.k === 'cut' && ev.pc) sc.audio.play('click', { gain: 0.4, pitch: 0.7 });
          else if (ev.k === 'perfect') {
            sc.audio.play('reveal', { gain: 0.5, pitch: 1.3 });
            flashColor = '255,236,140'; flash = Math.max(flash, 0.35);
          } else if (ev.k === 'miss' && ev.b) {
            sc.audio.play('coinLoss', { gain: 0.8 });
            flashColor = '255,60,60'; flash = Math.max(flash, 0.4);
          }
        },

        update(_sc, dt) {
          if (!flashEl) return;
          flash = Math.max(0, flash - dt * 1.8);
          flashEl.style.opacity = flash.toFixed(3);
          if (flash > 0) flashEl.style.background = `radial-gradient(ellipse at center, rgba(${flashColor},0) 40%, rgba(${flashColor},0.85) 100%)`;
        },

        action(ctx, a) {
          if (a === 'fire') ctx.audio.play('click', { gain: 0.35, pitch: 1.2 });
        },

        hud(ctx) {
          build(ctx);
          const tw = towers.get(ctx.myId);
          if (!tw) return 'Du schaust zu';
          const d = tw.d;
          let best = 0;
          for (const o of towers.values()) best = Math.max(best, o.d.n);
          const lead = d.n > 0 && d.n >= best ? ' · Höchster Turm!' : ` · Bester: ${best}`;
          return `Höhe ${d.n} · ${d.pf}× perfekt${d.ms ? ` · ${d.ms}× daneben` : ''}${lead}`;
        },

        dispose() { flashEl?.remove(); flashEl = null; },
      };
    },

    dispose(ctx) {
      for (const tw of towers.values()) {
        for (const b of tw.blocks) b.dispose();
        ctx.shadow.removeShadowCaster(tw.slider, false);
        tw.slider.dispose();
        tw.pillar.dispose();
        tw.label.dispose();
        tw.labelTex.dispose();
        tw.ring.dispose();
      }
      towers.clear();
      built = false;
      for (const p of pieces) p.mesh.dispose();
      pieces.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
    },
  };
}
