import { Color3, StandardMaterial, type Material } from '@babylonjs/core';
import { SUMO } from '@party/shared/minigames/sumo.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

interface SumoEvent { k: string; id?: number; by?: number; i?: number; x?: number; y?: number; z?: number; dx?: number; dz?: number }

/**
 * Sumo-Ring: punch/dash feedback, hit flashes, wobbling segments before they drop.
 * Split-screen ready: segments and the others' sounds are shared; every local player (SeatView) has its
 * own punch / dash clocks, cooldown ring, hit feedback and HUD line.
 */
export function createSumoView(): MinigameView {
  let warnMat: StandardMaterial | null = null;
  const orig = new Map<number, Material | null>();
  let warn = new Set<number>();
  let t = 0;

  const isOut = (ctx: MgViewContext, id: number) => ctx.meta().out.includes(id);

  return {
    mount(ctx) {
      warnMat = new StandardMaterial('sumoWarn', ctx.scene);
      warnMat.diffuseColor = new Color3(1, 0.45, 0.35);
      warnMat.specularColor = Color3.Black();
    },

    state(ctx, s) {
      const next = new Set((s as { warn: number[] }).warn);
      // restore segments that are no longer warned
      for (const i of warn) {
        if (next.has(i)) continue;
        const m = ctx.meshes[i];
        if (m && orig.has(i)) m.material = orig.get(i)!;
      }
      for (const i of next) {
        const m = ctx.meshes[i];
        if (m && !orig.has(i)) orig.set(i, m.material);
      }
      warn = next;
    },

    /** shared side: sounds / effects of the others (a local player's own feedback: its SeatView) */
    event(ctx, e) {
      const ev = e as SumoEvent;
      const local = ev.id !== undefined && ctx.isLocal(ev.id);
      if (ev.k === 'punch' && !local) {
        ctx.audio.play('diceThrow', { at: ctx.posOf(ev.id!), gain: 0.5, pitch: 1.3 });
      } else if (ev.k === 'hit') {
        const p = { x: ev.x!, y: ev.y!, z: ev.z! };
        if (!local) {
          ctx.audio.play('damage', { at: p, gain: 0.6, pitch: 1.1 });
          ctx.effects.impactBody({ x: p.x, y: p.y + 0.3, z: p.z }, { x: ev.dx!, y: 0.3, z: ev.dz! }, 0.6);
        }
        if (!local || ctx.locals().length > 1) ctx.figure(ev.id!)?.hit(1.6);
      } else if (ev.k === 'dash' && !local) {
        ctx.audio.play('hop', { at: ctx.posOf(ev.id!), gain: 0.35, pitch: 0.7 });
      } else if (ev.k === 'drop') {
        const o = ctx.arena.objects[ev.i!];
        ctx.audio.play('trapHit', { at: o, gain: 0.4, pitch: 0.55 + Math.random() * 0.2 });
      }
    },

    update(ctx, dt) {
      t += dt;
      // warned segments wobble and blink before they drop
      const off = ctx.meta().off;
      const blink = Math.sin(t * 18) > 0;
      for (const i of warn) {
        const m = ctx.meshes[i], o = ctx.arena.objects[i];
        if (!m || off.includes(i)) continue;
        m.unfreezeWorldMatrix();
        m.position.set(o.x + Math.sin(t * 61 + i) * 0.06, o.y + Math.sin(t * 43 + i) * 0.04, o.z + Math.cos(t * 53 + i) * 0.06);
        const want = blink ? warnMat : orig.get(i) ?? null;
        if (m.material !== want) m.material = want;
      }
    },

    /** one local wrestler: punch / dash clocks, cooldown ring, own hit feedback, HUD line */
    seat(): SeatView {
      /** local clock of my last punch / dash (playTime) */
      let punchAt = -9, dashAt = -9;
      let hitFlash = 0;
      return {
        event(sc, e) {
          const ev = e as SumoEvent;
          const me = ev.id === sc.myId;
          if (ev.k === 'hit') {
            if (me) {
              sc.audio.play('damage', { at: { x: ev.x!, y: ev.y!, z: ev.z! }, gain: 1, pitch: 0.9 });
              hitFlash = 1;
            }
            if (ev.by === sc.myId) sc.audio.play('hitMarker', { gain: 0.6 });
          } else if (ev.k === 'dash' && me) {
            sc.audio.play('hop', { gain: 0.6, pitch: 0.7 });
          } else if (ev.k === 'ko' && ev.by === sc.myId) {
            sc.audio.play('coin', { gain: 0.8 });
          }
        },

        action(sc, a) {
          const pt = sc.playTime();
          if (isOut(sc, sc.myId)) return;
          if (a === 'fire' && pt - punchAt >= SUMO.punch.cooldown) {
            punchAt = pt;
            sc.audio.play('diceThrow', { gain: 0.8, pitch: 1.2 });
          } else if (a === 'alt' && pt - dashAt >= SUMO.dash.cooldown) {
            dashAt = pt;
          }
        },

        update(sc, dt) {
          hitFlash = Math.max(0, hitFlash - dt * 1.2);
          if (!isOut(sc, sc.myId)) sc.cooldown(Math.max(0, 1 - (sc.playTime() - punchAt) / SUMO.punch.cooldown));
        },

        hud(sc) {
          const m = sc.meta();
          const alive = m.participants.length - m.out.length;
          if (isOut(sc, sc.myId)) return `Raus! Noch ${alive} im Ring`;
          const pt = sc.playTime();
          const pc = SUMO.punch.cooldown - (pt - punchAt), dc = SUMO.dash.cooldown - (pt - dashAt);
          const punch = pc > 0 ? `Schlag ${pc.toFixed(1)} s` : 'Schlag bereit';
          const dash = dc > 0 ? `Sprint ${dc.toFixed(1)} s` : 'Sprint bereit';
          return `${hitFlash > 0 ? 'Getroffen! · ' : ''}Noch ${alive} im Ring · ${punch} · ${dash}`;
        },
      };
    },

    dispose(ctx) {
      for (const [i, mat] of orig) { const m = ctx.meshes[i]; if (m) m.material = mat; }
      orig.clear();
      warnMat?.dispose();
    },
  };
}
