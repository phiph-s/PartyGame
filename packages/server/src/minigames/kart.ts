import type { MinigameServer } from './types.ts';

/** Kart-Chaos: PLACEHOLDER (being built). */
export function createKart(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
