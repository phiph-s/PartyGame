import type { MinigameServer } from './types.ts';

/** Teamkampf: PLACEHOLDER (being built). */
export function createTdm(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
