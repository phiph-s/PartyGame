/*
 * Session tokens, so a player can come back to their slot:
 *  - tokens persist in localStorage (survive closing the tab / browser)
 *  - sessionStorage remembers which token *this* tab uses (fast path on reload)
 *  - open tabs answer "who holds which token?" over a BroadcastChannel, so a second
 *    tab never steals the first tab's slot and becomes its own player instead.
 */

const LIST_KEY = (room: string) => `party.sessions.${room}`;
const TAB_KEY = (room: string) => `party.tab.${room}`;
const MAX_TOKENS = 8;
const ASK_TIMEOUT_MS = 150;

type ChanMsg = { q: 'who'; room: string } | { a: 'mine'; room: string; token: string };

function readList(room: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LIST_KEY(room)) ?? '[]');
    return Array.isArray(v) ? v.filter((t) => typeof t === 'string') : [];
  } catch { return []; }
}
function writeList(room: string, list: string[]) {
  try { localStorage.setItem(LIST_KEY(room), JSON.stringify(list.slice(0, MAX_TOKENS))); } catch { /* storage blocked */ }
}

export class SessionStore {
  private room: string;
  private chan: BroadcastChannel | null = null;
  /** Token this tab is currently using (undefined until the server confirmed one). */
  token: string | undefined;

  constructor(room: string) {
    this.room = room;
    try {
      this.chan = new BroadcastChannel('party.sessions');
      this.chan.onmessage = (e: MessageEvent<ChanMsg>) => {
        const m = e.data;
        if ('q' in m && m.room === this.room && this.token) this.chan!.postMessage({ a: 'mine', room: this.room, token: this.token } satisfies ChanMsg);
      };
    } catch { /* no BroadcastChannel: every tab just uses the newest token */ }
  }

  /** Pick a token to rejoin with, or undefined to join as a new player. */
  async acquire(): Promise<string | undefined> {
    try {
      const own = sessionStorage.getItem(TAB_KEY(this.room));
      if (own) return own; // reload of this tab
    } catch { /* ignore */ }

    const list = readList(this.room);
    if (list.length === 0) return undefined;
    const claimed = new Set<string>();
    if (this.chan) {
      const chan = this.chan;
      const listener = (e: MessageEvent<ChanMsg>) => {
        if ('a' in e.data && e.data.room === this.room) claimed.add(e.data.token);
      };
      chan.addEventListener('message', listener);
      chan.postMessage({ q: 'who', room: this.room } satisfies ChanMsg);
      await new Promise((r) => setTimeout(r, ASK_TIMEOUT_MS));
      chan.removeEventListener('message', listener);
    }
    return list.find((t) => !claimed.has(t));
  }

  /** Server confirmed `token` for this tab (may differ from what we sent if the old one expired). */
  confirm(sent: string | undefined, token: string) {
    this.token = token;
    try { sessionStorage.setItem(TAB_KEY(this.room), token); } catch { /* ignore */ }
    let list = readList(this.room);
    if (sent && sent !== token) list = list.filter((t) => t !== sent); // expired on the server
    list = [token, ...list.filter((t) => t !== token)];
    writeList(this.room, list);
  }
}
