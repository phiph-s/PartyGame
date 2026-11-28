import type { MinigameServer } from './types.ts';

// PLACEHOLDER — to be implemented (see MINIGAMES.md).
export function createSumo(): MinigameServer {
  return {
    rankingMode: 'survival',
    start(ctx) { ctx.setStatus('Platzhalter'); },
    tick() {},
  };
}
