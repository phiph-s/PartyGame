/** Fixed simulation rate. Client and server step the same code at this rate. */
export const TICK_RATE = 60;
export const TICK_DT = 1 / TICK_RATE;
/** The server sends a snapshot every N ticks (60/2 = 30 Hz). */
export const SNAPSHOT_EVERY = 2;
/** Remote players are rendered this many ticks in the past (interpolation buffer). */
export const INTERP_DELAY_TICKS = 6;

export const MAX_PLAYERS = 8;
/** How long a disconnected player keeps their slot (ms). */
export const REJOIN_GRACE_MS = 120_000;
/** Lobby / spectators: drop quickly, just long enough for a page reload to rejoin. */
export const LOBBY_GRACE_MS = 5_000;

export const SERVER_PORT = 3001;

/** Player colors by slot. Saturated so they stay readable in a low-poly scene. */
export const PLAYER_COLORS = [
  '#ff5a5f', '#3fa7ff', '#ffc531', '#4fd67a',
  '#b06bff', '#ff8a3d', '#35e0d0', '#ff6fc4',
] as const;
