import type { Level } from '../level.ts';

/*
 * A map = deterministic level geometry + board graph (`build`), the look of the world (`env`)
 * and optional specials. Shared by server and client; the client-side animated extras live in
 * packages/client/src/world/maps/<id>.ts, the server applies `onRound` results (gates, wind).
 */

export type MapSize = 'Klein' | 'Mittel' | 'Groß';

export interface MapEnv {
  skyTop: string;
  skyHorizon: string;
  /** below the horizon / fog color */
  fog: string;
  fogStart: number;
  fogEnd: number;
  /** direction the sunlight travels (pointing down) */
  sunDir: [number, number, number];
  sunColor: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  /** water plane at y = 0 (null = none) */
  water: { shallow: string; deep: string } | null;
  /** ring of clouds high up around the map */
  clouds: boolean;
  /** post processing */
  exposure: number;
  contrast: number;
  vignette: string;
  bloomWeight?: number;
  /** terrain palette overrides */
  grass?: string;
  grassDark?: string;
  sand?: string;
  rock?: string;
}

/** What the map does at the start of a round (server side). */
export interface MapRoundFx {
  /** gate ids that are closed this round */
  blocked: string[];
  /** wind gust: everyone is pushed one tile forward */
  wind?: boolean;
}

export interface MapDef {
  id: string;
  name: string;
  /** one short German sentence */
  description: string;
  size: MapSize;
  /** recommended number of players, e.g. '2–4' */
  players: string;
  env: MapEnv;
  build(): Level;
  /** optional terrain color override (visual only): hex color or undefined for the default palette */
  paint?(x: number, z: number, h: number, ny: number): string | undefined;
  /** server hook, called at the start of every round (`prev` = gates closed last round) */
  onRound?(round: number, prev: readonly string[], rnd: () => number): MapRoundFx;
}
