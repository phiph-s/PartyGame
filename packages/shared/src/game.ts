import type { ItemId, Vec3 } from './items.ts';
import type { MinigameMeta } from './minigames/types.ts';
import type { Station } from './radio.ts';

/*
 * Board game rules + the public game state the server syncs to clients.
 * The board state is tiny, so the server simply sends the whole view after
 * every change; that also makes rejoining trivial (one message = fully synced).
 * One-shot effects (dice result, coin pops, ...) go out separately as events.
 */

export const RULES = {
  startCoins: 10,
  trophyCost: 20,
  maxHp: 30,
  tileCoins: 3,
  tileBadCoins: 3,
  trapDamage: 10,
  heal: 10,
  deathCoinLoss: 5,
  /** taking damage drops 1 coin per this much damage (rounded up) onto the ground */
  dropPerDamage: 5,
  /** coins dropped by a player's attack: only the attacker may pick them up for this many rounds */
  dropLockRounds: 2,
  diceSides: 6,
  roundsOptions: [3, 5, 10, 15, 20],
  defaultRounds: 10,
  /** coins by minigame place; the last place always gets nothing */
  minigameRewards: [8, 4, 2, 0],
} as const;

/** Timeouts in seconds. Disconnected players act automatically after `afk`. */
export const TIMEOUTS = {
  roll: 25, // includes choosing/aiming an item before rolling
  choosePath: 10,
  shop: 15,
  itemShop: 20,
  afk: 1.5,
  /** minigame: intro card (name, goal, controls) and results screen */
  mgIntro: 6,
  mgResults: 5,
  /** temporary abort vote */
  vote: 20,
  /** choosing the next minigame: everyone votes between two / the Spielwahl holder picks one of three */
  mgVote: 10,
  mgChoice: 12,
  /** Kofferradio: turning the dial */
  radio: 15,
  /** time between the throw and the first hop: dice tumble, settle, result reveal */
  diceSettle: 2.7,
} as const;

export type GamePhase = 'lobby' | 'board' | 'minigame' | 'end';
export type TurnStep = 'none' | 'roll' | 'rolling' | 'moving' | 'choosePath' | 'shop' | 'itemShop' | 'landed' | 'radio';

export interface BoardPlayer {
  id: number;
  coins: number;
  trophies: number;
  hp: number;
  tile: number;
  items: ItemId[];
  /** Schutzschild active (until this player's next turn) */
  shield: boolean;
}

export interface CoinDrop { i: number; x: number; y: number; z: number; from: number; owner: number; free: number }

export interface GameView {
  phase: GamePhase;
  hostId: number;
  rounds: number;
  round: number;
  /** player ids in turn order (only players in the game) */
  order: number[];
  activeId: number;
  step: TurnStep;
  /** ms until the current step times out (relative to when the message was sent), 0 = none */
  timeLeftMs: number;
  dice: number;
  movesLeft: number;
  trophyTile: number;
  /** fork: candidate next tiles */
  choices: number[];
  players: BoardPlayer[];
  /** end screen: ids from first to last */
  ranking: number[];
  /** active player already used an item this turn */
  itemUsed: boolean;
  /** Streifzug: the active player walks freely (timeLeftMs = roam time left); one more item may be used */
  roaming: boolean;
  /** number of dice the active player throws this turn */
  diceCount: number;
  /** extra moves added to this turn's roll (Turbo-Schuhe) */
  bonusMoves: number;
  traps: { tile: number; owner: number }[];
  /** itemShop step: what's on offer */
  shopOffers: ItemId[];
  /** running minigame (phase 'minigame') */
  mg: MinigameMeta | null;
  /** temporary: vote to abort the current turn/minigame (for testing / when something is stuck) */
  vote: { by: number; yes: number[]; needed: number; timeLeftMs: number } | null;
  /** lobby test options: force a minigame ('' = random) and skip board turns */
  mgPick: string;
  mgOnly: boolean;
  /**
   * Before a minigame: the options (minigame ids) and who picked what (player id -> option index).
   * chooser >= 0: only that player picks (Spielwahl item), otherwise everyone votes.
   */
  mgVote: { options: string[]; votes: Record<number, number>; chooser: number } | null;
  /** player who used the Spielwahl item and picks the next minigame (-1 = none) */
  mgChooser: number;
  /** map of this room (see shared/src/maps); the host picks it in the lobby */
  mapId: string;
  /** map gates closed right now (drawbridge raised, walkway collapsed, ...) */
  blocked: string[];
  /**
   * Coins lying on the board (dropped when someone took damage). One entry = one coin.
   * `from` dropped them (can never pick them up); `owner` >= 0: only that player may pick them up
   * until round `free`.
   */
  drops: CoinDrop[];
  /** what the active player holds / aims with right now (spectator first-person view) */
  aim: { item: ItemId | null; ads: boolean } | null;
  /** step 'radio': the stations on the active player's Kofferradio and where the needle is */
  radio: { offers: Station[]; cursor: number } | null;
}

/** One traced shot ray, for visuals: from origin along d for len meters; hit = player id or -1. */
export interface ShotRay { d: Vec3; len: number; hit: number; /** head hit */ hs?: boolean }

/**
 * Initial conditions of a physical dice throw. Purely cosmetic: the server decides the
 * value; every client simulates this throw and relabels the die so `value` ends on top.
 */
export interface DiceThrow {
  ox: number; oy: number; oz: number; // origin
  vx: number; vy: number; vz: number; // linear velocity
  wx: number; wy: number; wz: number; // angular velocity
}

/** Throw in look direction from an eye position (used by the client and for AFK auto-rolls). */
export function makeThrow(eye: { x: number; y: number; z: number }, yaw: number, pitch: number, rnd: () => number): DiceThrow {
  const p = Math.max(-0.5, Math.min(0.35, pitch)); // never straight into the sky or ground
  const fx = Math.sin(yaw) * Math.cos(p), fy = -Math.sin(p), fz = Math.cos(yaw) * Math.cos(p);
  const speed = 5.5;
  const spin = () => (rnd() - 0.5) * 30;
  return {
    ox: eye.x + fx * 0.7, oy: eye.y - 0.15 + fy * 0.7, oz: eye.z + fz * 0.7,
    vx: fx * speed, vy: fy * speed + 3, vz: fz * speed,
    wx: spin(), wy: spin(), wz: spin(),
  };
}

export type GameEvent =
  | { k: 'roll'; id: number; values: number[]; thrs: DiceThrow[]; bonus?: number }
  | { k: 'item'; id: number; item: ItemId; from: 'tile' | 'shop' | 'minigame' | 'special' }
  | { k: 'itemLost'; id: number; item: ItemId }
  | { k: 'itemUse'; id: number; item: ItemId }
  | { k: 'shot'; id: number; item: ItemId; o: Vec3; rays: ShotRay[] }
  | { k: 'steal'; from: number; to: number; amount: number; item?: ItemId }
  | { k: 'trapSet'; tile: number; owner: number }
  | { k: 'trapHit'; tile: number; id: number; owner: number }
  | { k: 'kill'; id: number; by: number }
  | { k: 'coins'; id: number; delta: number }
  | { k: 'hp'; id: number; delta: number }
  | { k: 'trophy'; id: number }
  | { k: 'death'; id: number }
  | { k: 'trophyMoved'; tile: number }
  | { k: 'turn'; id: number }
  | { k: 'round'; round: number }
  | { k: 'minigame'; ranking: number[][] }
  | { k: 'aborted'; what: 'turn' | 'minigame' }
  /** minigame vote result: the chosen option index (with the minigame id) */
  | { k: 'mgChosen'; id: string; index: number; by: number }
  /** map specials: a gate opened/closed, wind gust, cannon shot (from -> to tile) */
  | { k: 'mapFx'; fx: 'gateOpen' | 'gateClosed' | 'wind' | 'cannon'; gate?: string; id?: number; from?: number; to?: number }
  // ---- item effects ----
  /** something thrown in an arc (grenade): flies from o to `to` in `dur` seconds (see throwArc) */
  | { k: 'throw'; id: number; item: ItemId; o: Vec3; to: Vec3; dur: number }
  /** explosion (grenade, meteor impact) at a point; hits = player ids that took damage */
  | { k: 'blast'; item: ItemId; at: Vec3; radius: number; hits: number[] }
  /** meteors start falling onto these tiles, landing after `dur` seconds; tiles[0] = center */
  | { k: 'meteor'; id: number; tiles: number[]; dur: number }
  /** boomerang flies out along d for len meters and back; hits = everyone it passes */
  | { k: 'boomerang'; id: number; o: Vec3; d: Vec3; len: number; hits: number[] }
  | { k: 'warp'; id: number; from: number; to: number }
  /** coins flew out of a player (o = where), landing as these drops */
  | { k: 'coinDrop'; id: number; o: Vec3; drops: CoinDrop[] }
  /** a dropped coin was picked up */
  | { k: 'coinPick'; id: number; i: number }
  /** Boostrakete: flies along these tiles (path[0] = start) in `dur` seconds */
  | { k: 'rocket'; id: number; path: number[]; dur: number }
  /** two players swapped board positions (a now stands on ta, b on tb) */
  | { k: 'swap'; a: number; b: number; ta: number; tb: number }
  | { k: 'itemSteal'; from: number; to: number; item: ItemId }
  | { k: 'tornado'; from: number; to: number }
  | { k: 'shield'; id: number; on: boolean }
  /** the shield absorbed something */
  | { k: 'blocked'; id: number }
  /** an item had no effect (no target, nothing to steal, ...) */
  | { k: 'fizzle'; id: number; item: ItemId }
  /** Streifzug started / ended (back on the tile) */
  | { k: 'roam'; id: number; on: boolean };

export type GameAction =
  | { a: 'start' }
  | { a: 'rounds'; rounds: number }
  | { a: 'roll'; thr?: DiceThrow[] }
  | { a: 'useItem'; slot: number; aim?: { o: Vec3; d: Vec3 }; tile?: number }
  /** Streifzug: back to the tile now */
  | { a: 'roamEnd' }
  | { a: 'shopBuy'; item: ItemId | null }
  | { a: 'choose'; tile: number }
  | { a: 'shop'; buy: boolean }
  | { a: 'toLobby' }
  | { a: 'vote' }
  /** Kofferradio: turn to offers[i] (the room hears it at once) / lock in */
  | { a: 'radioTune'; i: number }
  | { a: 'radioDone' }
  | { a: 'mgPick'; id: string }
  | { a: 'mgOnly'; on: boolean }
  | { a: 'mgVote'; choice: number }
  /** minigame view -> its server logic (MinigameServer.message) */
  | { a: 'mgMsg'; d: unknown }
  | { a: 'aim'; item: ItemId | null; ads: boolean }
  | { a: 'map'; id: string };
