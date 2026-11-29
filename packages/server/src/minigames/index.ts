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
import { createLava } from './lava.ts';
import { createDoors } from './doors.ts';
import { createStacker } from './stacker.ts';
import { createSimon } from './simon.ts';
import { createSnowball } from './snowball.ts';
import { createPairs } from './pairs.ts';
import { createPaint } from './paint.ts';
import { createBoulders } from './boulders.ts';
import { createSoccer } from './soccer.ts';
import { createTrampoline } from './trampoline.ts';
import { createTimetrial } from './timetrial.ts';
import { createKart } from './kart.ts';
import { createTanks } from './tanks.ts';
import { createTdm } from './tdm.ts';
import { createMaze } from './maze.ts';
import { createUphill } from './uphill.ts';
import { createTron } from './tron.ts';
import { createDm } from './dm.ts';
import { createTtt } from './ttt.ts';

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
  lava: createLava,
  doors: createDoors,
  stacker: createStacker,
  simon: createSimon,
  snowball: createSnowball,
  pairs: createPairs,
  paint: createPaint,
  boulders: createBoulders,
  soccer: createSoccer,
  trampoline: createTrampoline,
  timetrial: createTimetrial,
  kart: createKart,
  tanks: createTanks,
  tdm: createTdm,
  maze: createMaze,
  uphill: createUphill,
  tron: createTron,
  dm: createDm,
  ttt: createTtt,
};
