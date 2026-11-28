import type { MinigameServer } from './types.ts';

/** Gipfelsturm: PLACEHOLDER (being built). */
export function createUphill(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
