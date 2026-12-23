import { Color3, MeshBuilder, StandardMaterial, VertexBuffer, type Mesh } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { CC_COLORS, CC_NAMES } from '@party/shared/minigames/colorchaos.ts';
import { faceTint } from '../world/environment.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

interface CcState { c: number[]; a: number; e: number; d: number; r: number; p: 'cd' | 'drop' | 'pause' }

const RGB = CC_COLORS.map((h) => Color3.FromHexString(h));
const WHITE = new Color3(0.95, 0.95, 0.92);

/** Farbchaos view: recolors tiles at runtime, color ring + beacons, ticking countdown, warning dim. */
export function createColorchaosView(): MinigameView {
  let st: CcState | null = null;
  let tiles: number[] = [];
  let beacons: number[] = [];
  /** per tile: vertex shading factors, color buffer, current color index and dim */
  let shade: Float32Array[] = [];
  let buf: Float32Array[] = [];
  let cur: number[] = [];
  let dimNow: number[] = [];
  let ring: Mesh | null = null, ring2: Mesh | null = null;
  let ringMat: StandardMaterial | null = null;
  let lastTick = -1;
  let t = 0;
  let flash = 0;

  const paint = (ctx: MgViewContext, k: number, col: number, dim: number) => {
    const m = ctx.meshes[tiles[k]];
    if (!m) return;
    cur[k] = col; dimNow[k] = dim;
    const c = RGB[col] ?? WHITE, s = shade[k], b = buf[k];
    // dim = 0 normal, 1 = dark warning gray
    const g = 0.22;
    const r = c.r + (g - c.r) * dim, gg = c.g + (g - c.g) * dim, bb = c.b + (g - c.b) * dim;
    for (let v = 0; v < s.length; v++) {
      b[v * 4] = r * s[v]; b[v * 4 + 1] = gg * s[v]; b[v * 4 + 2] = bb * s[v]; b[v * 4 + 3] = 1;
    }
    m.updateVerticesData(VertexBuffer.ColorKind, b);
  };

  const setColors = (ctx: MgViewContext, c: number[]) => {
    for (let k = 0; k < tiles.length; k++) if (cur[k] !== c[k] || dimNow[k] !== 0) paint(ctx, k, c[k], 0);
  };

  const indicator = (ctx: MgViewContext, c: Color3) => {
    if (ringMat) { ringMat.emissiveColor.copyFrom(c); ringMat.diffuseColor.copyFrom(c); }
  };

  return {
    mount(ctx) {
      tiles = []; beacons = [];
      ctx.arena.objects.forEach((o, i) => {
        if (o.tag === 'tile') tiles.push(i);
        else if (o.tag === 'beacon') beacons.push(i);
      });
      shade = []; buf = []; cur = []; dimNow = [];
      for (let k = 0; k < tiles.length; k++) {
        const m = ctx.meshes[tiles[k]];
        const n = m ? m.getTotalVertices() : 0;
        const s = new Float32Array(n);
        const nrm = m?.getVerticesData(VertexBuffer.NormalKind);
        for (let v = 0; v < n; v++) {
          const ny = nrm ? nrm[v * 3 + 1] : 1;
          const tint = nrm ? faceTint(nrm[v * 3], ny, nrm[v * 3 + 2]) : 0;
          s[v] = (ny > 0.5 ? 1 : 0.72) * (0.95 + ((tint + k * 0.618) % 1) * 0.08);
        }
        shade.push(s);
        const b = new Float32Array(n * 4);
        buf.push(b);
        // make the color buffer updatable once
        if (m) m.setVerticesData(VertexBuffer.ColorKind, b, true);
        const col = CC_COLORS.indexOf(ctx.arena.objects[tiles[k]].color as typeof CC_COLORS[number]);
        cur.push(-1); dimNow.push(0);
        paint(ctx, k, Math.max(0, col), 0);
      }
      for (const i of beacons) ctx.meshes[i]?.unfreezeWorldMatrix();
      const { x, y, z } = ARENA_ORIGIN;
      ringMat = new StandardMaterial('ccRingMat', ctx.scene);
      ringMat.disableLighting = true;
      ringMat.emissiveColor = WHITE.clone();
      ringMat.diffuseColor = WHITE.clone();
      ringMat.fogEnabled = false;
      // beacons glow in the announced color too
      for (const i of beacons) { const m = ctx.meshes[i]; if (m) m.material = ringMat; }
      ring = MeshBuilder.CreateTorus('ccRing', { diameter: 23, thickness: 0.7, tessellation: 40 }, ctx.scene);
      ring.position.set(x, y + 3.1, z);
      ring.material = ringMat;
      ring.isPickable = false;
      ring2 = MeshBuilder.CreateTorus('ccRing2', { diameter: 21, thickness: 0.4, tessellation: 40 }, ctx.scene);
      ring2.position.set(x, y + 7.5, z);
      ring2.material = ringMat;
      ring2.isPickable = false;
      indicator(ctx, WHITE);
    },

    state(ctx, s) {
      const prev = st;
      st = s as CcState;
      setColors(ctx, st.c);
      if (!prev || prev.a !== st.a) indicator(ctx, st.a >= 0 ? RGB[st.a] : WHITE);
    },

    event(ctx, e) {
      const ev = e as { k: string; c?: number | number[] };
      if (ev.k === 'color' && typeof ev.c === 'number') {
        indicator(ctx, RGB[ev.c]);
        flash = 1;
        ctx.audio.play('reveal', { gain: 0.8 });
      } else if (ev.k === 'drop') {
        ctx.audio.play('trapHit', { gain: 0.7, pitch: 0.55 });
        ctx.audio.play('diceHit', { gain: 0.5, pitch: 0.6 });
      } else if (ev.k === 'reset' && Array.isArray(ev.c)) {
        setColors(ctx, ev.c);
        indicator(ctx, WHITE);
        ctx.audio.play('hop', { gain: 0.5, pitch: 1.3 });
      }
    },

    update(ctx, dt) {
      t += dt;
      flash = Math.max(0, flash - dt * 1.5);
      const now = ctx.playTime();
      const rem = st && st.p === 'cd' ? st.e - now : -1;
      // beacons spin and bob
      for (let j = 0; j < beacons.length; j++) {
        const i = beacons[j], m = ctx.meshes[i], o = ctx.arena.objects[i];
        if (!m) continue;
        m.rotation.y = t * 1.6 + j;
        m.position.y = o.y + Math.sin(t * 2 + j) * 0.25;
        m.scaling.setAll(1 + flash * 0.5);
      }
      if (ring && ring2) {
        const pulse = rem >= 0 && rem < 1.5 ? 1 + Math.abs(Math.sin(t * 14)) * 0.04 : 1 + flash * 0.05;
        ring.scaling.set(pulse, 1, pulse);
        ring2.rotation.y = t * 0.3;
      }
      if (!st || st.p !== 'cd') { lastTick = -1; return; }
      // ticking during the last seconds, faster at the end
      if (rem > 0 && rem < 3) {
        const step = rem < 1 ? 0.25 : 0.5;
        const tick = Math.floor(rem / step) + (rem < 1 ? 100 : 0);
        if (lastTick !== -1 && tick !== lastTick) ctx.audio.play('click', { gain: 0.7, pitch: 1 + (3 - rem) * 0.25 });
        lastTick = tick;
      }
      // the doomed tiles fade towards gray (and flicker) in the last second
      const warn = rem < 1 ? Math.min(1, 1 - rem) : 0;
      for (let k = 0; k < tiles.length; k++) {
        if (st.c[k] === st.a) { if (dimNow[k] !== 0) paint(ctx, k, st.c[k], 0); continue; }
        const d = warn > 0 ? warn * 0.7 * (0.75 + 0.25 * Math.sin(t * 30 + k)) : 0;
        if (Math.abs(d - dimNow[k]) > 0.03 || (d === 0 && dimNow[k] !== 0)) paint(ctx, k, st.c[k], d);
      }
    },

    seat(): SeatView {
      // everything else is shared (tiles, ring, ticks are the same for everyone): just the HUD line
      return {
        hud(sc) {
          const m = sc.meta();
          const alive = m.participants.length - m.out.length;
          if (m.stage !== 'play' || !st) return `Noch ${alive} im Spiel`;
          const out = m.out.includes(sc.myId) ? 'Ausgeschieden – ' : '';
          if (st.p === 'cd' && st.a >= 0) {
            const rem = Math.max(0, st.e - sc.playTime());
            return `${out}${CC_NAMES[st.a]}! ${rem.toFixed(1)} s · noch ${alive} im Spiel`;
          }
          if (st.p === 'drop') return `${out}Festhalten! · noch ${alive} im Spiel`;
          return `${out}Neue Farben… · noch ${alive} im Spiel`;
        },
      };
    },

    dispose() {
      ring?.dispose(); ring2?.dispose(); ringMat?.dispose();
      ring = ring2 = null; ringMat = null;
    },
  };
}
