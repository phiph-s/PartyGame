import type { MinigameServer } from './types.ts';

/** Panzerduell: PLACEHOLDER (being built). */
export function createTanks(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
