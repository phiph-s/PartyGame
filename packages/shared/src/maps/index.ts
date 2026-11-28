import { ATOLL_MAP } from './atoll.ts';
import { BURG_MAP } from './burg.ts';
import { INSEL } from './insel.ts';
import type { MapDef } from './types.ts';
import { WOLKEN_MAP } from './wolken.ts';

export type { MapDef, MapEnv, MapRoundFx, MapSize } from './types.ts';

/** All maps, in the order the lobby cycles through them. The first one is the default. */
export const MAPS: MapDef[] = [INSEL, BURG_MAP, WOLKEN_MAP, ATOLL_MAP];
export const DEFAULT_MAP = MAPS[0].id;

export function getMap(id: string): MapDef {
  return MAPS.find((m) => m.id === id) ?? MAPS[0];
}
export function isMapId(id: unknown): id is string {
  return typeof id === 'string' && MAPS.some((m) => m.id === id);
}
