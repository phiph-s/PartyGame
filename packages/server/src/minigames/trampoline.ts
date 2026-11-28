import type { MinigameServer } from './types.ts';

// PLACEHOLDER — to be implemented (see MINIGAMES.md).
export function createTrampoline(): MinigameServer {
  return {
    rankingMode: 'survival',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
