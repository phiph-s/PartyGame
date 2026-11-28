import { BTN_FIRE } from '@party/shared/input.ts';
import { sliderAxis, sliderOffset, sliderSpeed, STACKER, type StackPlayer, type StackState } from '@party/shared/minigames/stacker.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Turmbauer: the server simulates every slider from (layer, t0) and cuts the block on click. */
export function createStacker(): MinigameServer {
  const S = STACKER;
  /** bias = per-player latency estimate (s), learned from the signed timing error of drops near the centre */
  interface Tower { layers: number[][]; n: number; pf: number; ms: number; streak: number; t0: number; v: number; bias: number }
  const towers = new Map<number, Tower>();
  const r2 = (v: number) => Math.round(v * 100) / 100;

  const publish = (ctx: MinigameContext) => {
    const p: Record<number, StackPlayer> = {};
    for (const [id, t] of towers) {
      const L: number[] = [];
      for (const l of t.layers.slice(-S.sendLayers)) L.push(r2(l[0]), r2(l[1]), r2(l[2]), r2(l[3]));
      p[id] = { n: t.n, pf: t.pf, ms: t.ms, v: t.v, t0: Math.round(t.t0 * 1000) / 1000, L };
    }
    const s: StackState = { p };
    ctx.setState(s);
  };

  const best = () => {
    let b = 0;
    for (const t of towers.values()) b = Math.max(b, t.n);
    return b;
  };

  const drop = (ctx: MinigameContext, id: number) => {
    const t = towers.get(id);
    if (!t || ctx.time < t.t0) return;
    const n = t.n + 1;
    const ax = sliderAxis(n);
    const below = t.layers[t.layers.length - 1];
    const te = Math.max(t.t0, ctx.time - t.bias);
    const off = sliderOffset(n, te, t.t0);
    // learn the player's constant delay: a press that lands past the centre was late
    if (Math.abs(off) < 0.8 && Math.abs(off) / sliderSpeed(n) < 0.08) {
      const vdir = Math.sign(sliderOffset(n, te + 0.002, t.t0) - off);
      const err = (off * vdir) / sliderSpeed(n);
      t.bias = Math.max(S.minBias, Math.min(S.maxBias, t.bias + err * 0.3));
    }
    t.v++;
    const size = below[2 + ax];
    const c = below[ax];
    const overlap = size - Math.abs(off);
    // the falling block as it was released (for the client's falling piece)
    const fallen = [below[0], below[1], below[2], below[3]];
    fallen[ax] = c + off;

    if (Math.abs(off) <= S.perfectTol) {
      const nl = [below[0], below[1], below[2], below[3]];
      t.streak++;
      let grew = false;
      if (t.streak >= S.regrowStreak) {
        for (const k of [2, 3]) {
          const g = Math.min(S.base, nl[k] + S.regrow);
          if (g > nl[k]) { nl[k] = g; grew = true; }
        }
      }
      t.layers.push(nl);
      t.n = n;
      t.pf++;
      t.t0 = ctx.time + S.pause;
      ctx.setScore(id, t.n + t.pf);
      ctx.emit({ k: 'perfect', id, n, st: t.streak, g: grew ? 1 : 0, nl: nl.map(r2) });
    } else if (overlap < S.minOverlap) {
      t.streak = 0;
      t.ms++;
      t.t0 = ctx.time + S.missPause;
      // the top block crumbles too (gets you out of a hopelessly small block)
      let lost: number[] | null = null;
      if (t.n > 0) {
        lost = t.layers.pop()!;
        t.n--;
        ctx.setScore(id, t.n + t.pf);
      }
      ctx.emit({ k: 'miss', id, n, b: fallen.map(r2), lt: lost ? lost.map(r2) : null });
    } else {
      t.streak = 0;
      const nl = [below[0], below[1], below[2], below[3]];
      nl[ax] = c + off / 2;
      nl[2 + ax] = overlap;
      // cut-off piece
      const piece = [below[0], below[1], below[2], below[3]];
      piece[ax] = c + Math.sign(off) * (size / 2 + Math.abs(off) / 2);
      piece[2 + ax] = Math.abs(off);
      t.layers.push(nl);
      t.n = n;
      t.t0 = ctx.time + S.pause;
      ctx.setScore(id, t.n + t.pf);
      ctx.emit({ k: 'cut', id, n, pc: piece.map(r2), nl: nl.map(r2) });
    }
    ctx.setStatus(`Höchster Turm: ${best()}`);
    publish(ctx);
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      for (const id of ctx.players) {
        towers.set(id, { layers: [[0, 0, S.base, S.base]], n: 0, pf: 0, ms: 0, streak: 0, t0: 0.6, v: 0, bias: S.lagComp });
        ctx.setScore(id, 0);
      }
      ctx.setStatus('Klick: Block fallen lassen!');
      publish(ctx);
    },

    tick() {},

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      drop(ctx, id);
    },
  };
}
