import { HOTPOTATO, HOTPOTATO_MAILBOXES, hotpotato } from '@party/shared/minigames/hotpotato.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Bombenpost: pass the ticking bomb by touching someone; the holder at the bang is out.
 * Solo (1 participant): deliver the bomb to the glowing mailbox before it goes off.
 */
export function createHotpotato(): MinigameServer {
  let holder = -1, prevHolder = -1, lastPass = -99;
  let fuseEnd = 0, nextBomb = 1.5, round = 0;
  let solo = false, mailbox = -1, delivered = 0;
  let lastState = '';

  /** coarse urgency (0 calm … 3 about to blow): clients tick faster, but never see the exact time */
  const urgency = (t: number) => {
    if (holder < 0) return 0;
    const left = fuseEnd - t;
    return left > 4.5 ? 0 : left > 2.5 ? 1 : left > 1.1 ? 2 : 3;
  };

  const publish = (ctx: MinigameContext) => {
    const s: { h: number; u: number; r: number; m?: [number, number] } = { h: holder, u: urgency(ctx.time), r: round };
    if (solo && mailbox >= 0) {
      const [mx, mz] = HOTPOTATO_MAILBOXES[mailbox];
      s.m = [ARENA_ORIGIN.x + mx, ARENA_ORIGIN.z + mz];
    }
    const key = JSON.stringify(s);
    if (key !== lastState) { lastState = key; ctx.setState(s); }
  };

  const pickMailbox = (ctx: MinigameContext) => {
    const c = holder >= 0 ? ctx.char(holder) : undefined;
    // a mailbox some distance away from the player
    const far = HOTPOTATO_MAILBOXES.map((_, i) => i).filter((i) => {
      if (i === mailbox) return false;
      if (!c) return true;
      const [mx, mz] = HOTPOTATO_MAILBOXES[i];
      return Math.hypot(c.px - ARENA_ORIGIN.x - mx, c.pz - ARENA_ORIGIN.z - mz) > 7;
    });
    const list = far.length ? far : HOTPOTATO_MAILBOXES.map((_, i) => i).filter((i) => i !== mailbox);
    mailbox = list[Math.floor(ctx.rnd() * list.length)];
  };

  const giveBomb = (ctx: MinigameContext) => {
    const alive = ctx.alive();
    if (alive.length < (solo ? 1 : 2)) { holder = -1; return; }
    holder = alive[Math.floor(ctx.rnd() * alive.length)];
    prevHolder = -1;
    lastPass = ctx.time;
    round++;
    const fuse = solo
      ? Math.max(5, 11 - delivered * 0.8) + ctx.rnd() * 2
      : HOTPOTATO.fuseMin + ctx.rnd() * (HOTPOTATO.fuseMax - HOTPOTATO.fuseMin);
    // the very last bomb goes off when time is up at the latest
    fuseEnd = Math.min(ctx.time + fuse, hotpotato.info.duration - 0.1);
    if (solo) pickMailbox(ctx);
    ctx.emit({ k: 'new', id: holder });
    ctx.setStatus(solo ? 'Bring die Bombe zum Briefkasten!' : 'Gib die Bombe weiter!');
  };

  const explode = (ctx: MinigameContext) => {
    const c = ctx.char(holder);
    const id = holder;
    holder = -1;
    if (c) {
      for (const other of ctx.alive()) {
        if (other === id) continue;
        const o = ctx.char(other);
        if (!o) continue;
        const dx = o.px - c.px, dz = o.pz - c.pz, d = Math.hypot(dx, dz);
        if (d > HOTPOTATO.blastRadius || Math.abs(o.py - c.py) > 2.5) continue;
        const k = 1 - (d / HOTPOTATO.blastRadius) * 0.6;
        const nx = d > 0.05 ? dx / d : 1, nz = d > 0.05 ? dz / d : 0;
        ctx.knockback(other, nx * 12 * k, 7 * k, nz * 12 * k, 0.5);
      }
      ctx.knockback(id, 0, 8, 0, 0.3);
    }
    ctx.emit({ k: 'boom', id, x: c ? +c.px.toFixed(2) : 0, y: c ? +c.py.toFixed(2) : 0, z: c ? +c.pz.toFixed(2) : 0 });
    // every other survivor earns a point for surviving this bomb (tie-break among survivors)
    for (const other of ctx.alive()) if (other !== id) ctx.addScore(other, 1);
    ctx.eliminate(id);
    nextBomb = ctx.time + HOTPOTATO.pause;
    mailbox = -1;
    ctx.setStatus('BUMM!');
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      solo = ctx.players.length === 1;
      ctx.setStatus('Gleich kommt die Bombe …');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      // holder gone (disconnected / fell): bomb vanishes, a new one follows
      if (holder >= 0 && ctx.isOut(holder)) { holder = -1; nextBomb = t + 1.5; mailbox = -1; }
      if (holder < 0) {
        if (t >= nextBomb && t < hotpotato.info.duration - 4) giveBomb(ctx);
      } else if (t >= fuseEnd) {
        explode(ctx);
      } else {
        const hc = ctx.char(holder);
        if (hc && solo && mailbox >= 0) {
          const [mx, mz] = HOTPOTATO_MAILBOXES[mailbox];
          const x = ARENA_ORIGIN.x + mx, z = ARENA_ORIGIN.z + mz;
          if (Math.hypot(hc.px - x, hc.pz - z) < 1.3) {
            delivered++;
            ctx.addScore(holder, 1);
            ctx.emit({ k: 'mail', id: holder, x, z });
            holder = -1;
            nextBomb = t + 1.2;
            mailbox = -1;
            ctx.setStatus(`Zugestellt! ${delivered}× geschafft`);
          }
        } else if (hc && t - lastPass > 0.25) {
          let best = -1, bestD: number = HOTPOTATO.passDist;
          for (const id of ctx.alive()) {
            if (id === holder) continue;
            if (id === prevHolder && t - lastPass < HOTPOTATO.noPassBack) continue;
            const c = ctx.char(id);
            if (!c || Math.abs(c.py - hc.py) > 1.6) continue;
            const d = Math.hypot(c.px - hc.px, c.pz - hc.pz);
            if (d < bestD) { bestD = d; best = id; }
          }
          if (best >= 0) {
            ctx.emit({ k: 'pass', from: holder, to: best });
            prevHolder = holder;
            holder = best;
            lastPass = t;
          }
        }
      }
      publish(ctx);
    },

    done(ctx) {
      const alive = ctx.alive().length;
      return solo ? alive === 0 : alive <= 1;
    },
  };
}
