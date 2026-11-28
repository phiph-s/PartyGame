import { PAIRS, PAIRS_N, pairTileAt } from '@party/shared/minigames/pairs.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Paare finden. The symbol layout is shuffled with ctx.rnd at start and only revealed tile by tile.
 *
 * Tile states: 0 hidden, 1 open (a player's first tile), 2 shown (second tile of a wrong pair,
 * or the first one of it), 3 matched.
 * Public state: { s: symbol per tile (-1 = hidden), f: state per tile, w: owner per tile (-1 none),
 *                 n: pairs left }
 * Events: { k: 'flip', i, s, id } · { k: 'match', a, b, id, s } · { k: 'miss', a, b, id } · { k: 'back', t: [..] }
 */
interface Player { open: number; last: number; busyUntil: number; openedAt: number }

export function createPairs(): MinigameServer {
  let sol: number[] = [];
  const st: number[] = new Array(PAIRS_N).fill(0);
  const owner: number[] = new Array(PAIRS_N).fill(-1);
  const ps = new Map<number, Player>();
  /** wrong pairs waiting to turn back: [time, a, b, playerId] */
  const wrong: [number, number, number, number][] = [];
  let left = PAIRS_N / 2;
  let dirty = true;
  let rot = 0;
  let lastStatus = '';

  const publish = (ctx: MinigameContext) => {
    if (!dirty) return;
    dirty = false;
    ctx.setState({
      s: st.map((v, i) => (v === 0 ? -1 : sol[i])),
      f: st,
      w: owner,
      n: left,
    });
  };

  const status = (ctx: MinigameContext) => {
    const s = left === 0 ? 'Alle Paare gefunden!' : left === 1 ? 'Noch 1 Paar!' : `Noch ${left} Paare`;
    if (s !== lastStatus) { lastStatus = s; ctx.setStatus(s); }
  };

  const hide = (i: number) => { st[i] = 0; owner[i] = -1; };

  /** returns false if the tile could not be flipped right now (taken / showing) */
  const step = (ctx: MinigameContext, id: number, p: Player, i: number): boolean => {
    if (st[i] === 3) return true; // matched: nothing to do
    if (st[i] !== 0) return false; // somebody else's / still showing: first come
    if (p.open < 0) {
      st[i] = 1; owner[i] = id;
      p.open = i; p.openedAt = ctx.time;
      ctx.emit({ k: 'flip', i, s: sol[i], id, first: 1 });
      dirty = true;
      return true;
    }
    const a = p.open;
    ctx.emit({ k: 'flip', i, s: sol[i], id });
    p.open = -1;
    dirty = true;
    if (sol[a] === sol[i]) {
      st[a] = st[i] = 3; owner[a] = owner[i] = id;
      left--;
      ctx.addScore(id, PAIRS.points);
      ctx.emit({ k: 'match', a, b: i, id, s: sol[i] });
      status(ctx);
    } else {
      st[a] = st[i] = 2; owner[a] = owner[i] = id;
      wrong.push([ctx.time + PAIRS.showWrong, a, i, id]);
      p.busyUntil = ctx.time + PAIRS.showWrong;
      ctx.emit({ k: 'miss', a, b: i, id });
    }
    return true;
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      sol = [];
      for (let k = 0; k < PAIRS_N / 2; k++) sol.push(k, k);
      for (let i = sol.length - 1; i > 0; i--) {
        const j = Math.floor(ctx.rnd() * (i + 1));
        [sol[i], sol[j]] = [sol[j], sol[i]];
      }
      for (const id of ctx.players) {
        ctx.setScore(id, 0);
        ps.set(id, { open: -1, last: -1, busyUntil: 0, openedAt: 0 });
      }
      status(ctx);
      dirty = true;
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      // wrong pairs turn back
      for (let k = wrong.length - 1; k >= 0; k--) {
        const [at, a, b] = wrong[k];
        if (t < at) continue;
        hide(a); hide(b);
        wrong.splice(k, 1);
        ctx.emit({ k: 'back', t: [a, b] });
        dirty = true;
      }
      // forgotten open tiles close by themselves
      for (const [id, p] of ps) {
        if (p.open >= 0 && (t - p.openedAt > PAIRS.openTimeout || ctx.isOut(id))) {
          const i = p.open;
          hide(i);
          p.open = -1;
          ctx.emit({ k: 'back', t: [i], id });
          dirty = true;
        }
      }
      // steps (rotating start so simultaneous arrivals are not always won by the same slot)
      const alive = ctx.alive();
      rot = (rot + 1) % Math.max(1, alive.length);
      for (let n = 0; n < alive.length; n++) {
        const id = alive[(n + rot) % alive.length];
        const p = ps.get(id);
        const c = ctx.char(id);
        if (!p || !c) continue;
        if (!c.grounded || c.py > PAIRS.tileTop + 1.4 || c.py < PAIRS.tileTop) {
          // airborne / on the walkway below tile level: off the tiles
          if (c.grounded) p.last = -1;
          continue;
        }
        const i = pairTileAt(c.px, c.pz);
        if (i < 0) {
          // on a seam keep the last tile; really off the grid resets it
          if (pairTileAt(c.px, c.pz, -0.3) < 0) p.last = -1;
          continue;
        }
        if (i === p.last) continue;
        if (t < p.busyUntil) continue; // still looking at the wrong pair (step again after it flips back)
        // own open tile: nothing happens; blocked tiles are retried while you stand on them
        if (i === p.open) { p.last = i; continue; }
        p.last = step(ctx, id, p, i) ? i : -2;
      }
      publish(ctx);
    },

    done() {
      return left === 0;
    },
  };
}
