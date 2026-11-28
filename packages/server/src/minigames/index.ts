import type { MinigameServerFactory } from './types.ts';
import { createCrumble } from './crumble.ts';
import { createCoinrain } from './coinrain.ts';
import { createHotpotato } from './hotpotato.ts';
import { createSweeper } from './sweeper.ts';
import { createKingofhill } from './kingofhill.ts';
import { createGallery } from './gallery.ts';
import { createQuickdraw } from './quickdraw.ts';
import { createColorchaos } from './colorchaos.ts';
import { createMemory } from './memory.ts';
import { createParkour } from './parkour.ts';
import { createSumo } from './sumo.ts';

/** id -> factory for the server-side rules */
export const MINIGAME_SERVERS: Record<string, MinigameServerFactory> = {
  crumble: createCrumble,
  coinrain: createCoinrain,
  hotpotato: createHotpotato,
  sweeper: createSweeper,
  kingofhill: createKingofhill,
  gallery: createGallery,
  quickdraw: createQuickdraw,
  colorchaos: createColorchaos,
  memory: createMemory,
  parkour: createParkour,
  sumo: createSumo,
};
