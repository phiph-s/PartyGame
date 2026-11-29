import type { MinigameServer } from './types.ts';

/** Verräter: PLACEHOLDER (being built). */
export function createTtt(): MinigameServer {
  return { rankingMode: 'score', start(ctx) { ctx.setStatus('Platzhalter'); }, tick() {} };
}
