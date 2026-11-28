import type { MinigameView } from './types.ts';

/** Bröckelboden: tiles that were stepped on wobble before they drop (the host animates the drop). */
export function createCrumbleView(): MinigameView {
  let shaking = new Set<number>();
  let t = 0;
  return {
    state(_ctx, s) {
      shaking = new Set((s as { shaking: number[] }).shaking);
    },
    event(ctx, e) {
      const ev = e as { k: string; i: number };
      if (ev.k === 'fall') {
        const o = ctx.arena.objects[ev.i];
        ctx.audio.play('trapHit', { at: o, gain: 0.35, pitch: 0.6 + Math.random() * 0.2 });
      }
    },
    update(ctx, dt) {
      t += dt;
      for (const i of shaking) {
        const m = ctx.meshes[i], o = ctx.arena.objects[i];
        if (!m || !ctx.meta().off.every((x) => x !== i)) continue;
        m.unfreezeWorldMatrix();
        m.position.set(o.x + Math.sin(t * 61 + i) * 0.05, o.y + Math.sin(t * 47 + i) * 0.03, o.z + Math.cos(t * 53 + i) * 0.05);
      }
    },
    hud(ctx) {
      const alive = ctx.meta().participants.length - ctx.meta().out.length;
      return `Noch ${alive} im Spiel`;
    },
  };
}
