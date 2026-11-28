import { BTN_FIRE } from '@party/shared/input.ts';
import { QUICKDRAW, type QdPhase, type QdState } from '@party/shared/minigames/quickdraw.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Reaktionsduell: click first after the tower turns green; early clicks are false starts. */
export function createQuickdraw(): MinigameServer {
  const Q = QUICKDRAW;
  let round = 0;
  let phase: QdPhase = 'pause';
  /** when the current phase ends (pause/res) or the signal comes (wait) */
  let until = 0;
  let goAt = 0;
  let fakeAt = -1;
  let fakeColor: 'y' | 'r' = 'y';
  let fakeOn: '' | 'y' | 'r' = '';
  let falseStarts: number[] = [];
  let clicks: [number, number, number][] = [];
  let finished = false;

  const publish = (ctx: MinigameContext) => {
    const s: QdState = { r: round, n: Q.rounds, ph: phase, fk: fakeOn, fs: falseStarts, cl: clicks };
    ctx.setState(s);
  };
  /** players who can still score this round */
  const eligible = (ctx: MinigameContext) => ctx.alive().filter((id) => !falseStarts.includes(id) && !clicks.some((c) => c[0] === id));

  const startRound = (ctx: MinigameContext) => {
    round++;
    falseStarts = [];
    clicks = [];
    phase = 'wait';
    const wait = Q.waitMin + ctx.rnd() * (Q.waitMax - Q.waitMin);
    goAt = ctx.time + wait;
    fakeAt = -1;
    fakeOn = '';
    // fake-outs from round 2 on, more likely later
    if (round >= 2 && wait > 2.4 && ctx.rnd() < 0.35 + round * 0.06) {
      fakeAt = ctx.time + 1.0 + ctx.rnd() * (wait - 1.0 - Q.fakeTime - 0.7);
      fakeColor = ctx.rnd() < 0.5 ? 'y' : 'r';
    }
    ctx.setStatus(`Runde ${round}/${Q.rounds} · Warten …`);
    ctx.emit({ k: 'round', r: round });
    publish(ctx);
  };

  const endRound = (ctx: MinigameContext) => {
    phase = 'res';
    fakeOn = '';
    until = ctx.time + Q.resultTime;
    if (clicks.length) {
      ctx.setStatus(`Runde ${round}/${Q.rounds} · Schnellste Zeit: ${clicks[0][1]} ms`);
    } else {
      ctx.setStatus(`Runde ${round}/${Q.rounds} · ${falseStarts.length ? 'Fehlstart!' : 'Niemand hat geklickt'}`);
    }
    ctx.emit({ k: 'res', r: round, cl: clicks, fs: falseStarts });
    publish(ctx);
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      for (const id of ctx.players) ctx.setScore(id, 0);
      phase = 'pause';
      until = ctx.time + 1.2;
      ctx.setStatus('Achtung … gleich geht es los!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      if (phase === 'pause') {
        if (t >= until) startRound(ctx);
      } else if (phase === 'wait') {
        if (fakeAt >= 0 && !fakeOn && t >= fakeAt && t < fakeAt + Q.fakeTime) {
          fakeOn = fakeColor;
          ctx.emit({ k: 'fake', c: fakeColor });
          publish(ctx);
        } else if (fakeOn && t >= fakeAt + Q.fakeTime) {
          fakeOn = '';
          fakeAt = -1;
          ctx.emit({ k: 'unfake' });
          publish(ctx);
        }
        if (eligible(ctx).length === 0) {
          // everybody jumped the gun: no signal this round
          endRound(ctx);
        } else if (t >= goAt) {
          phase = 'go';
          fakeOn = '';
          ctx.setStatus(`Runde ${round}/${Q.rounds} · JETZT!`);
          ctx.emit({ k: 'go', r: round });
          publish(ctx);
        }
      } else if (phase === 'go') {
        if (t >= goAt + Q.goWindow || eligible(ctx).length === 0) endRound(ctx);
      } else if (phase === 'res') {
        if (t >= until) {
          if (round >= Q.rounds) { finished = true; return; }
          phase = 'pause';
          until = t + Q.pauseTime;
          ctx.setStatus(`Runde ${round + 1}/${Q.rounds} · Bereit machen …`);
          publish(ctx);
        }
      }
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      if (falseStarts.includes(id) || clicks.some((c) => c[0] === id)) return;
      if (phase === 'wait') {
        falseStarts.push(id);
        ctx.addScore(id, Q.falseStart);
        ctx.emit({ k: 'fs', id, fake: fakeOn !== '' });
        publish(ctx);
      } else if (phase === 'go') {
        const ms = Math.max(0, Math.round((ctx.time - goAt) * 1000));
        const place = clicks.length + 1;
        const pts = Q.points[place - 1] ?? 0;
        clicks.push([id, ms, place]);
        if (pts) ctx.addScore(id, pts);
        ctx.emit({ k: 'click', id, ms, pl: place, pts });
        publish(ctx);
      }
    },

    done() {
      return finished;
    },
  };
}
