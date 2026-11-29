import { Color3, MeshBuilder, StandardMaterial, type Mesh } from '@babylonjs/core';
import { MEM, memGoalZ } from '@party/shared/minigames/memory.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import type { MinigameView, SeatView } from './types.ts';

interface MemState { p: 'show' | 'run'; s?: [number, number][]; f: number[]; b: Record<string, number> }

interface Glow { plate: Mesh; beam: Mesh; mat: StandardMaterial; beamMat: StandardMaterial; row: number; t: number; on: boolean }

/**
 * Merk-Pfad view: glowing plates + light beams over the safe pads during the show, sounds, confetti.
 * Split-screen: own drop / finish / respawn sounds and the HUD line per seat.
 */
export function createMemoryView(): MinigameView {
  let st: MemState | null = null;
  const glows: Glow[] = [];
  let pads: number[][] = [];
  let lit = new Set<number>();
  let t = 0;

  const glowFor = (row: number): Glow | undefined => glows.find((g) => g.on && g.row === row) ?? glows.find((g) => !g.on);

  return {
    mount(ctx) {
      pads = [];
      ctx.arena.objects.forEach((o, i) => {
        const m = o.tag?.match(/^pad:(\d+):(\d+)$/);
        if (m) (pads[+m[1]] ??= [])[+m[2]] = i;
      });
      for (let k = 0; k < 4; k++) {
        const mat = new StandardMaterial('memGlow' + k, ctx.scene);
        mat.disableLighting = true;
        mat.emissiveColor = new Color3(1, 0.93, 0.35);
        mat.alpha = 0;
        const plate = MeshBuilder.CreateBox('memPlate' + k, { width: MEM.pad * 2 + 0.16, height: 0.08, depth: MEM.pad * 2 + 0.16 }, ctx.scene);
        plate.material = mat;
        plate.isPickable = false;
        plate.setEnabled(false);
        const beamMat = new StandardMaterial('memBeam' + k, ctx.scene);
        beamMat.disableLighting = true;
        beamMat.emissiveColor = new Color3(1, 0.97, 0.6);
        beamMat.alpha = 0;
        beamMat.backFaceCulling = false;
        const beam = MeshBuilder.CreateCylinder('memBeam' + k, { diameterTop: 0.5, diameterBottom: 1.5, height: 7, tessellation: 6 }, ctx.scene);
        beam.material = beamMat;
        beam.isPickable = false;
        beam.setEnabled(false);
        glows.push({ plate, beam, mat, beamMat, row: -1, t: 0, on: false });
      }
    },

    state(ctx, s) {
      const prev = st;
      st = s as MemState;
      if (st.p === 'show' && st.s) {
        const now = new Set<number>();
        for (const [r, l] of st.s) {
          now.add(r);
          if (lit.has(r)) continue;
          const g = glowFor(r);
          const i = pads[r]?.[l];
          if (!g || i === undefined) continue;
          const o = ctx.arena.objects[i];
          g.on = true; g.row = r; g.t = 0;
          g.plate.position.set(o.x, o.y + o.hy + 0.05, o.z);
          g.beam.position.set(o.x, o.y + 3.6, o.z);
          g.plate.setEnabled(true); g.beam.setEnabled(true);
          ctx.audio.play('select', { gain: 0.8, pitch: 0.8 + r * 0.09 });
        }
        for (const g of glows) if (g.on && !now.has(g.row)) g.on = false;
        lit = now;
      }
      if (st.p === 'run') { for (const g of glows) g.on = false; lit.clear(); }
      if (prev && prev.p === 'show' && st.p === 'run') ctx.audio.play('round', { gain: 0.8 });
    },

    event(ctx, e) {
      const ev = e as { k: string; i?: number; id?: number; place?: number };
      if (ev.k === 'drop' && ev.i !== undefined) {
        const o = ctx.arena.objects[ev.i];
        ctx.audio.play('trapHit', { at: o, gain: 0.8, pitch: 0.7 + Math.random() * 0.2 });
      } else if (ev.k === 'fin' && ev.id !== undefined) {
        const p = ctx.posOf(ev.id) ?? { x: ARENA_ORIGIN.x, y: ARENA_ORIGIN.y + 1, z: memGoalZ() };
        ctx.effects.confetti({ x: p.x, y: p.y - 1, z: p.z });
        if (!ctx.isLocal(ev.id)) ctx.audio.play('coin', { at: p, gain: 0.6 });
      }
    },

    update(_ctx, dt) {
      t += dt;
      for (const g of glows) {
        if (!g.plate.isEnabled()) continue;
        g.t += dt;
        // fade in fast, out a bit slower
        const target = g.on ? 1 : 0;
        const a = g.mat.alpha + (target - g.mat.alpha) * Math.min(1, dt * (g.on ? 14 : 6));
        g.mat.alpha = a;
        g.beamMat.alpha = a * 0.32;
        const pop = 1 + Math.max(0, 0.25 - g.t) * 1.6 + Math.sin(t * 9) * 0.03;
        g.plate.scaling.set(pop, 1, pop);
        g.beam.scaling.set(pop, 1, pop);
        g.beam.rotation.y = t * 1.5;
        if (!g.on && a < 0.02) { g.plate.setEnabled(false); g.beam.setEnabled(false); g.mat.alpha = 0; }
      }
    },

    seat(): SeatView {
      return {
        event(sc, e) {
          const ev = e as { k: string; i?: number; id?: number };
          if (ev.id !== sc.myId) return;
          if (ev.k === 'drop' && ev.i !== undefined) sc.audio.play('coinLoss', { gain: 0.6 });
          else if (ev.k === 'fin') sc.audio.play('trophy', { gain: 1 });
          else if (ev.k === 'respawn') sc.audio.play('death', { gain: 0.4, pitch: 1.4 });
        },

        hud(ctx) {
          const m = ctx.meta();
          if (m.stage !== 'play' || !st) return 'Merk dir den Weg!';
          if (st.p === 'show') {
            const row = lit.size ? Math.max(...lit) + 1 : 0;
            return row ? `Merk dir den Weg! · Reihe ${row}/${MEM.rows}` : 'Gut aufpassen…';
          }
          const place = st.f.indexOf(ctx.myId);
          if (place >= 0) return `Ziel erreicht als ${place + 1}.!`;
          const b = st.b[String(ctx.myId)] ?? 0;
          const fin = st.f.length ? ` · ${st.f.length} im Ziel` : '';
          return `Reihe ${b}/${MEM.rows}${fin}`;
        },
      };
    },

    dispose() {
      for (const g of glows) { g.plate.dispose(); g.beam.dispose(); g.mat.dispose(); g.beamMat.dispose(); }
      glows.length = 0;
    },
  };
}
