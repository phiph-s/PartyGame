import type { MinigameViewFactory } from './types.ts';
import { createCrumbleView } from './crumble.ts';
import { createCoinrainView } from './coinrain.ts';
import { createHotpotatoView } from './hotpotato.ts';
import { createSweeperView } from './sweeper.ts';
import { createKingofhillView } from './kingofhill.ts';
import { createGalleryView } from './gallery.ts';
import { createQuickdrawView } from './quickdraw.ts';
import { createColorchaosView } from './colorchaos.ts';
import { createMemoryView } from './memory.ts';
import { createParkourView } from './parkour.ts';
import { createSumoView } from './sumo.ts';
import { createLavaView } from './lava.ts';
import { createDoorsView } from './doors.ts';
import { createStackerView } from './stacker.ts';
import { createSimonView } from './simon.ts';
import { createSnowballView } from './snowball.ts';
import { createPairsView } from './pairs.ts';
import { createPaintView } from './paint.ts';
import { createBouldersView } from './boulders.ts';
import { createSoccerView } from './soccer.ts';
import { createTrampolineView } from './trampoline.ts';

/** id -> client view factory (optional visuals/sounds/HUD on top of the arena) */
export const MINIGAME_VIEWS: Record<string, MinigameViewFactory> = {
  crumble: createCrumbleView,
  coinrain: createCoinrainView,
  hotpotato: createHotpotatoView,
  sweeper: createSweeperView,
  kingofhill: createKingofhillView,
  gallery: createGalleryView,
  quickdraw: createQuickdrawView,
  colorchaos: createColorchaosView,
  memory: createMemoryView,
  parkour: createParkourView,
  sumo: createSumoView,
  lava: createLavaView,
  doors: createDoorsView,
  stacker: createStackerView,
  simon: createSimonView,
  snowball: createSnowballView,
  pairs: createPairsView,
  paint: createPaintView,
  boulders: createBouldersView,
  soccer: createSoccerView,
  trampoline: createTrampolineView,
};
