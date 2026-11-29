import type { MinigameServer } from './types.ts';

/** Deathmatch: PLACEHOLDER (being built). */
export function createDm(): MinigameServer {
  return { rankingMode: 'score', start(ctx) { ctx.setStatus('Platzhalter'); }, tick() {} };
}
