import { CC, CC_COLORS, CC_NAMES, ccShuffle } from '@party/shared/minigames/colorchaos.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Farbchaos: announce a color, count down, drop every tile of another color, bring the tiles
 * back reshuffled. Survival ranking; every survived round is worth a point (tie-break / display).
 *
 * Public state: { c: color index per tile, a: announced color (-1 = none), e: play time when the
 * countdown ends, d: countdown length, r: round, p: phase }
 */
export function createColorchaos(): MinigameServer {
  type Phase = 'cd' | 'drop' | 'pause';
  let tiles: number[] = [];
  let colors: number[] = [];
  let phase: Phase = 'pause';
  let phaseEnd = 0;
  let target = -1, lastTarget = -1;
  let round = 0;
  let cd = 0;

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ c: colors, a: target, e: phaseEnd, d: cd, r: round, p: phase });
  };

  const announce = (ctx: MinigameContext) => {
    round++;
    // pick a color that differs from the last one
    let t = Math.floor(ctx.rnd() * CC_COLORS.length);
    if (t === lastTarget) t = (t + 1 + Math.floor(ctx.rnd() * (CC_COLORS.length - 1))) % CC_COLORS.length;
    target = lastTarget = t;
    cd = Math.max(CC.cdMin, CC.cdStart - (round - 1) * CC.cdStep);
    phase = 'cd';
    phaseEnd = ctx.time + cd;
    ctx.setStatus(`Runde ${round} · ${CC_NAMES[target]}!`);
    ctx.emit({ k: 'color', c: target, r: round });
    publish(ctx);
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      tiles = ctx.arena.objects.map((o, i) => (o.tag === 'tile' ? i : -1)).filter((i) => i >= 0);
      // initial coloring = the arena's colors
      colors = tiles.map((i) => Math.max(0, CC_COLORS.indexOf(ctx.arena.objects[i].color as typeof CC_COLORS[number])));
      phase = 'pause';
      phaseEnd = 1.2;
      target = -1;
      ctx.setStatus('Gleich geht es los…');
      publish(ctx);
    },

    tick(ctx) {
      if (ctx.time < phaseEnd) return;
      if (phase === 'pause') {
        announce(ctx);
      } else if (phase === 'cd') {
        for (let k = 0; k < tiles.length; k++) if (colors[k] !== target) ctx.setObject(tiles[k], false);
        phase = 'drop';
        phaseEnd = ctx.time + CC.dropTime;
        ctx.emit({ k: 'drop', c: target });
        publish(ctx);
      } else {
        // everyone still standing survived the round
        for (const id of ctx.alive()) ctx.addScore(id, 1);
        colors = ccShuffle(ctx.rnd);
        for (const i of tiles) ctx.setObject(i, true);
        phase = 'pause';
        phaseEnd = ctx.time + CC.pauseTime;
        target = -1;
        ctx.setStatus('Neue Farben…');
        ctx.emit({ k: 'reset', c: colors });
        publish(ctx);
      }
    },
  };
}
