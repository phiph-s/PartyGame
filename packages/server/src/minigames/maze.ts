import type { MinigameServer } from './types.ts';

/** Labyrinth: PLACEHOLDER (being built). */
export function createMaze(): MinigameServer {
  return {
    rankingMode: 'score',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
