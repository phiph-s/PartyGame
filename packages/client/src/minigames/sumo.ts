import { Color3, StandardMaterial, type Material } from '@babylonjs/core';
import { SUMO } from '@party/shared/minigames/sumo.ts';
import type { MgViewContext, MinigameView } from './types.ts';

interface SumoEvent { k: string; id?: number; by?: number; i?: number; x?: number; y?: number; z?: number; dx?: number; dz?: number }

/** Sumo-Ring: punch/dash feedback, hit flashes, wobbling segments before they drop. */
export function createSumoView(): MinigameView {
  let warnMat: StandardMaterial | null = null;
  const orig = new Map<number, Material | null>();
  let warn = new Set<number>();
  let t = 0;
  /** local clock of my last punch / dash (playTime) */
  let punchAt = -9, dashAt = -9;
  let hitFlash = 0;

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

    event(ctx, e) {
      const ev = e as SumoEvent;
      const me = ev.id === ctx.myId;
      if (ev.k === 'punch' && !me) {
        ctx.audio.play('diceThrow', { at: ctx.posOf(ev.id!), gain: 0.5, pitch: 1.3 });
      } else if (ev.k === 'hit') {
        const p = { x: ev.x!, y: ev.y!, z: ev.z! };
        ctx.audio.play('damage', { at: p, gain: me ? 1 : 0.6, pitch: ev.k === 'hit' && me ? 0.9 : 1.1 });
        if (ev.by === ctx.myId) ctx.audio.play('hitMarker', { gain: 0.6 });
        ctx.figure(ev.id!)?.hit(1.6);
        if (!me) ctx.effects.impactBody({ x: p.x, y: p.y + 0.3, z: p.z }, { x: ev.dx!, y: 0.3, z: ev.dz! }, 0.6);
        if (me) hitFlash = 1;
      } else if (ev.k === 'dash') {
        ctx.audio.play('hop', { at: me ? undefined : ctx.posOf(ev.id!), gain: me ? 0.6 : 0.35, pitch: 0.7 });
      } else if (ev.k === 'drop') {
        const o = ctx.arena.objects[ev.i!];
        ctx.audio.play('trapHit', { at: o, gain: 0.4, pitch: 0.55 + Math.random() * 0.2 });
      } else if (ev.k === 'ko' && ev.by === ctx.myId) {
        ctx.audio.play('coin', { gain: 0.8 });
      }
    },

    action(ctx, a) {
      const pt = ctx.playTime();
      if (isOut(ctx, ctx.myId)) return;
      if (a === 'fire' && pt - punchAt >= SUMO.punch.cooldown) {
        punchAt = pt;
        ctx.audio.play('diceThrow', { gain: 0.8, pitch: 1.2 });
      } else if (a === 'alt' && pt - dashAt >= SUMO.dash.cooldown) {
        dashAt = pt;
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
      hitFlash = Math.max(0, hitFlash - dt * 1.2);
      if (!isOut(ctx, ctx.myId)) ctx.cooldown(Math.max(0, 1 - (ctx.playTime() - punchAt) / SUMO.punch.cooldown));
    },

    hud(ctx) {
      const m = ctx.meta();
      const alive = m.participants.length - m.out.length;
      if (isOut(ctx, ctx.myId)) return `Raus! Noch ${alive} im Ring`;
      const pt = ctx.playTime();
      const pc = SUMO.punch.cooldown - (pt - punchAt), dc = SUMO.dash.cooldown - (pt - dashAt);
      const punch = pc > 0 ? `Schlag ${pc.toFixed(1)} s` : 'Schlag bereit';
      const dash = dc > 0 ? `Sprint ${dc.toFixed(1)} s` : 'Sprint bereit';
      return `${hitFlash > 0 ? 'Getroffen! · ' : ''}Noch ${alive} im Ring · ${punch} · ${dash}`;
    },

    dispose(ctx) {
      for (const [i, mat] of orig) { const m = ctx.meshes[i]; if (m) m.material = mat; }
      orig.clear();
      warnMat?.dispose();
    },
  };
}
