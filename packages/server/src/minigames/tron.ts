import type { MinigameServer } from './types.ts';

/** Lichtrenner: PLACEHOLDER (being built). */
export function createTron(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
