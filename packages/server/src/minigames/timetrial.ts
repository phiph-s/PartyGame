import type { MinigameServer } from './types.ts';

/** Turbo-Zeitfahren: PLACEHOLDER (being built). */
export function createTimetrial(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
