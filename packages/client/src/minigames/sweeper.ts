import { Color3, MeshBuilder, StandardMaterial, type Mesh } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { SWEEP, barDir, highAngle, lowAngle, lowSpeed } from '@party/shared/minigames/sweeper.ts';
import type { MinigameView, SeatView } from './types.ts';

/**
 * Balken-Karussell: warning stripes on the bars, a floor marker under the red bar, whooshes, hit flashes.
 * Split-screen ready: bars / stripes / floor marker are shared; every local player (SeatView) has its own
 * whooshes (bars passing its position), hit feedback and HUD line.
 */
export function createSweeperView(): MinigameView {
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let floorMark: Mesh | null = null;
  let markMat: StandardMaterial | null = null;
  let t = 0;

  const mat = (scene: import('@babylonjs/core').Scene, hex: string, emissive = 0.35, alpha = 1) => {
    const m = new StandardMaterial('sweepMat', scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(emissive);
    m.specularColor = Color3.Black();
    m.alpha = alpha;
    mats.push(m);
    return m;
  };

  return {
    mount(ctx) {
      const low = ctx.meshes[SWEEP.iLow], high = ctx.meshes[SWEEP.iHigh];
      const dark = mat(ctx.scene, '#2a2433', 0.1);
      const white = mat(ctx.scene, '#ffffff', 0.55);
      // the bars themselves glow a little so they read in every light
      const lowMat = mat(ctx.scene, '#ffd23f', 0.45);
      const highMat = mat(ctx.scene, '#ff4d5e', 0.45);
      const stripes = (parent: Mesh | null, len: number, hy: number, m: StandardMaterial, step: number) => {
        if (!parent) return;
        for (let x = -len + step / 2; x < len; x += step * 2) {
          const s = MeshBuilder.CreateBox('sweepStripe', { width: step, height: hy * 2 + 0.03, depth: SWEEP.barW * 2 + 0.03 }, ctx.scene);
          s.material = m;
          s.parent = parent;
          s.position.set(x, 0, 0);
          s.isPickable = false;
          own.push(s);
        }
      };
      if (low) { low.material = lowMat; stripes(low, SWEEP.lowLen, SWEEP.lowH, dark, 0.7); }
      if (high) {
        high.material = highMat;
        stripes(high, (SWEEP.highOut - SWEEP.highIn) / 2, SWEEP.highH, white, 0.7);
        // red glowing strip on the floor below the high bar: "danger, don't jump here"
        markMat = mat(ctx.scene, '#ff4d5e', 0.9, 0.0);
        markMat.disableLighting = true;
        floorMark = MeshBuilder.CreateBox('sweepMark', { width: SWEEP.highOut - SWEEP.highIn, height: 0.02, depth: 0.9 }, ctx.scene);
        floorMark.material = markMat;
        floorMark.parent = high;
        floorMark.isPickable = false;
        own.push(floorMark);
      }
      // small lamps on the hub, also spinning
      const hub = ctx.meshes[SWEEP.iHub];
      if (hub) {
        const lamp = mat(ctx.scene, '#fff3a0', 0.9);
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2;
          const l = MeshBuilder.CreateBox('sweepLamp', { size: 0.32 }, ctx.scene);
          l.material = lamp;
          l.parent = hub;
          l.position.set(Math.cos(a) * 1.25, 0.35, Math.sin(a) * 1.25);
          l.isPickable = false;
          own.push(l);
        }
      }
    },

    event(ctx, e) {
      const ev = e as { k: string; id: number; b: number; x: number; y: number; z: number };
      if (ev.k !== 'hit') return;
      const at = { x: ev.x, y: ev.y, z: ev.z };
      // a local player's own hit feedback: its SeatView
      if (!ctx.isLocal(ev.id)) {
        ctx.figure(ev.id)?.hit(1.6);
        ctx.audio.play('trapHit', { at, gain: 0.8, pitch: ev.b ? 1.2 : 0.8 });
      } else if (ctx.locals().length > 1) ctx.figure(ev.id)?.hit(1.6);
    },

    update(ctx) {
      t = ctx.playTime();
      if (floorMark && markMat) {
        const high = ctx.meshes[SWEEP.iHigh];
        if (high) floorMark.position.y = SWEEP.floorY + 0.09 - high.position.y;
        const k = Math.min(1, Math.max(0, (t - (SWEEP.highAt - 3)) / 3));
        markMat.alpha = k * (0.35 + 0.15 * Math.sin(t * 9));
      }
    },

    /** one local player: whooshes when a bar sweeps past its position, own hit feedback, HUD line */
    seat(): SeatView {
      let prevLow = NaN, prevHigh = NaN;
      let flash = 0;
      return {
        event(sc, e) {
          const ev = e as { k: string; id: number };
          if (ev.k !== 'hit' || ev.id !== sc.myId) return;
          sc.audio.play('damage', { gain: 1 });
          sc.audio.play('trapHit', { gain: 0.6, pitch: 0.7 });
          flash = 1;
        },

        update(sc, dt) {
          flash = Math.max(0, flash - dt * 2);
          if (t < 0) return;
          // whoosh when a bar sweeps past my position
          const eye = sc.eye().pos;
          const rx = eye.x - ARENA_ORIGIN.x, rz = eye.z - ARENA_ORIGIN.z;
          const ld = barDir(lowAngle(t));
          const lAlong = rx * ld.x + rz * ld.z, lSide = ld.x * rz - ld.z * rx;
          if (Math.abs(lAlong) < SWEEP.lowLen && !Number.isNaN(prevLow) && Math.sign(lSide) !== Math.sign(prevLow)) {
            sc.audio.play('diceThrow', { gain: 0.9, pitch: 0.45 + lowSpeed(t) * 0.15 });
          }
          prevLow = lSide;
          if (t >= SWEEP.highAt - 0.2) {
            const hd = barDir(highAngle(t));
            const hAlong = rx * hd.x + rz * hd.z, hSide = hd.x * rz - hd.z * rx;
            if (hAlong > SWEEP.highIn && hAlong < SWEEP.highOut && !Number.isNaN(prevHigh) && Math.sign(hSide) !== Math.sign(prevHigh)) {
              sc.audio.play('diceThrow', { gain: 1, pitch: 1.3 });
            }
            prevHigh = hSide;
          }
        },

        hud(sc) {
          const m = sc.meta();
          const alive = m.participants.length - m.out.length;
          if (m.out.includes(sc.myId)) return `Rausgeflogen! Noch ${alive} im Spiel`;
          if (t < 0) return 'Gleich dreht sich das Karussell …';
          const tempo = Math.max(1, lowSpeed(t) / 0.95).toFixed(1).replace('.', ',');
          const warn = t > SWEEP.highAt - 3 && t < SWEEP.highAt + 4 ? ' · ⚠️ Rot = nicht springen!' : '';
          const hitMsg = flash > 0 ? '💥 Getroffen! · ' : '';
          return `${hitMsg}Noch ${alive} im Spiel · Tempo ×${tempo} · ${m.scores[sc.myId] ?? 0}× ausgewichen${warn}`;
        },
      };
    },

    dispose() {
      for (const m of own) m.dispose();
      for (const m of mats) m.dispose();
      own.length = 0;
      mats.length = 0;
      floorMark = null;
    },
  };
}
