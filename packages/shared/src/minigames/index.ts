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
import { lava } from './lava.ts';
import { doors } from './doors.ts';
import { stacker } from './stacker.ts';
import { simon } from './simon.ts';
import { snowball } from './snowball.ts';
import { pairs } from './pairs.ts';
import { paint } from './paint.ts';
import { boulders } from './boulders.ts';
import { soccer } from './soccer.ts';
import { trampoline } from './trampoline.ts';

/** All minigames. Order = order in the lobby picker. */
export const MINIGAMES: MinigameDef[] = [crumble, coinrain, hotpotato, sweeper, kingofhill, gallery, quickdraw, colorchaos, memory, parkour, sumo,
  lava, doors, stacker, simon, snowball, pairs, paint, boulders, soccer, trampoline,
];

export function getMinigame(id: string): MinigameDef | undefined {
  return MINIGAMES.find((m) => m.info.id === id);
}
