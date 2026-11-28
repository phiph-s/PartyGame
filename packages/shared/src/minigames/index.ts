import type { MinigameDef } from './types.ts';
import { crumble } from './crumble.ts';
import { coinrain } from './coinrain.ts';
import { hotpotato } from './hotpotato.ts';
import { sweeper } from './sweeper.ts';
import { kingofhill } from './kingofhill.ts';
import { gallery } from './gallery.ts';
import { quickdraw } from './quickdraw.ts';
import { colorchaos } from './colorchaos.ts';
import { memory } from './memory.ts';
import { parkour } from './parkour.ts';
import { sumo } from './sumo.ts';

/** All minigames. Order = order in the lobby picker. */
export const MINIGAMES: MinigameDef[] = [crumble, coinrain, hotpotato, sweeper, kingofhill, gallery, quickdraw, colorchaos, memory, parkour, sumo];

export function getMinigame(id: string): MinigameDef | undefined {
  return MINIGAMES.find((m) => m.info.id === id);
}
