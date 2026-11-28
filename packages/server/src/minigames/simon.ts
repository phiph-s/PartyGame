import type { InputFrame } from '@party/shared/input.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { FAKE_PREFIX, SIMON, simonText, zoneCenter, type SimonCmd, type SimonState } from '@party/shared/minigames/simon.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Simon sagt: obey only "Simon sagt:" commands; failing drops you through a trapdoor. */
export function createSimon(): MinigameServer {
  const M = SIMON;
  /** base window per command (s), before the speed-up */
  const WINDOW: Record<SimonCmd, number> = { jump: 2.3, stand: 2.6, run: 2.8, zone: 3.3, up: 2.3, down: 2.3, turn: 2.5 };
  const MIN_WINDOW: Record<SimonCmd, number> = { jump: 1.5, stand: 2.0, run: 2.2, zone: 2.5, up: 1.6, down: 1.6, turn: 1.7 };
  const CMDS: SimonCmd[] = ['jump', 'stand', 'run', 'zone', 'up', 'down', 'turn', 'zone', 'jump'];

  let st: SimonState = { ph: 'wait', i: 0, c: 'jump', a: 0, p: '', s: true, t0: 0, t1: 0, f: [], m: false };
  let next = M.firstAt;
  let lastCmd: SimonCmd | '' = '';
  let lastArg = -1;
  /** commands since the last trick */
  let sinceTrick = 0;
  /** per player tracking during the window */
  interface Track { jumped: boolean; maxSpeed: number; runTime: number; runSum: number; runDt: number }
  const track = new Map<number, Track>();
  const frames = new Map<number, InputFrame>();
  /** command index a player failed at (for the ranking) */
  const failedAt = new Map<number, number>();
  /** players falling through their trapdoor: id -> time */
  const falling = new Map<number, number>();

  const publish = (ctx: MinigameContext) => ctx.setState(st);

  const startCommand = (ctx: MinigameContext) => {
    const i = st.i + 1;
    let c: SimonCmd;
    do c = CMDS[Math.floor(ctx.rnd() * CMDS.length)]; while (c === lastCmd && c !== 'zone');
    let a = 0;
    if (c === 'zone') { do a = Math.floor(ctx.rnd() * 4); while (a === lastArg); }
    // first two commands are always real; afterwards ~30-40 % tricks (at least every 4th), never two in a row,
    // "stand still" is always real (not standing still is the default anyway)
    const trickChance = Math.min(0.42, 0.28 + i * 0.008);
    const trick = i > 2 && c !== 'stand' && sinceTrick >= 1 && (sinceTrick >= 3 || ctx.rnd() < trickChance);
    sinceTrick = trick ? 0 : sinceTrick + 1;
    const p = trick ? FAKE_PREFIX[Math.floor(ctx.rnd() * FAKE_PREFIX.length)] : 'Simon sagt:';
    const speed = Math.max(0.68, 1 - (i - 1) * 0.03);
    let win = Math.max(MIN_WINDOW[c], WINDOW[c] * speed);
    const remaining = M.duration - 0.05 - ctx.time;
    if (win > remaining) {
      // last command must fit into the time left: a quick one
      c = lastCmd === 'up' ? 'jump' : 'up';
      win = remaining;
    }
    st = { ph: 'cmd', i, c, a, p, s: !trick, t0: ctx.time, t1: ctx.time + win, f: [], m: false };
    lastCmd = c; lastArg = c === 'zone' ? a : -1;
    track.clear();
    for (const id of ctx.alive()) track.set(id, { jumped: false, maxSpeed: 0, runTime: 0, runSum: 0, runDt: 0 });
    ctx.setStatus(`${p ? p + ' ' : ''}${simonText(c, a)}`);
    ctx.emit({ k: 'cmd', i, c, a, p, s: !trick, t0: st.t0, t1: st.t1 });
    publish(ctx);
  };

  /** does the player do what the command says (at the end of the window)? */
  const obeys = (ctx: MinigameContext, id: number): boolean => {
    const c = ctx.char(id);
    const tr = track.get(id);
    if (!c || !tr) return false;
    const f = frames.get(id);
    const pitch = f ? f.pitch : c.pitch;
    const yaw = f ? f.yaw : c.yaw;
    switch (st.c) {
      case 'jump': return tr.jumped;
      case 'stand': return tr.maxSpeed <= M.standSpeed;
      case 'run': return st.s ? tr.runDt > 0 && tr.runSum / tr.runDt >= M.runSpeed : tr.runTime >= 0.35;
      case 'up': return pitch < -M.lookPitch;
      case 'down': return pitch > M.lookPitch;
      case 'zone': {
        const z = zoneCenter(st.a);
        return Math.hypot(c.px - z.x, c.pz - z.z) <= M.zoneR + 0.15;
      }
      case 'turn': {
        const bx = ARENA_ORIGIN.x - c.px, bz = ARENA_ORIGIN.z + M.boardZ - c.pz;
        const l = Math.hypot(bx, bz) || 1;
        return (Math.sin(yaw) * bx + Math.cos(yaw) * bz) / l < M.turnDot;
      }
    }
  };

  const endCommand = (ctx: MinigameContext) => {
    const alive = ctx.alive().filter((id) => !falling.has(id));
    const fails = alive.filter((id) => obeys(ctx, id) !== st.s);
    const mercy = fails.length > 0 && fails.length === alive.length && alive.length >= 2;
    st = { ...st, ph: 'res', f: fails, m: mercy };
    if (!mercy) {
      for (const id of fails) {
        const c = ctx.char(id);
        failedAt.set(id, st.i);
        falling.set(id, ctx.time);
        if (c) {
          ctx.emit({ k: 'fail', id, x: c.px, y: ARENA_ORIGIN.y, z: c.pz });
          // trapdoor: drop below the floor and fall into the void
          ctx.teleport(id, { x: c.px, y: ARENA_ORIGIN.y - 2.8, z: c.pz });
          ctx.knockback(id, 0, -6, 0, 3);
        } else ctx.eliminate(id);
      }
    }
    for (const id of alive) if (!fails.includes(id) || mercy) ctx.addScore(id, 1);
    const left = alive.length - (mercy ? 0 : fails.length);
    if (mercy) ctx.setStatus('Alle falsch – Gnade! Niemand fliegt raus.');
    else if (fails.length) ctx.setStatus(`${fails.length === 1 ? ctx.players.length > 1 ? '1 Spieler' : 'Du' : fails.length + ' Spieler'} raus! · noch ${left}`);
    else ctx.setStatus(`Alle richtig! · noch ${left}`);
    ctx.emit({ k: 'res', i: st.i, f: fails, m: mercy, s: st.s });
    const pause = M.pauseStart + (M.pauseEnd - M.pauseStart) * Math.min(1, st.i / 14);
    next = ctx.time + M.resultTime + pause;
    publish(ctx);
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      for (const id of ctx.players) ctx.setScore(id, 0);
      st = { ph: 'wait', i: 0, c: 'jump', a: 0, p: '', s: true, t0: 0, t1: 0, f: [], m: false };
      next = M.firstAt;
      ctx.setStatus('Achtung … hört auf Simon!');
      publish(ctx);
    },

    tick(ctx, dt) {
      const t = ctx.time;
      // safety: trapdoor fallers that somehow did not reach the void
      for (const [id, ft] of falling) {
        if (ctx.isOut(id)) { falling.delete(id); continue; }
        if (t - ft > 2) { ctx.eliminate(id); falling.delete(id); }
      }
      if (st.ph === 'cmd') {
        const graceT = st.t0 + M.grace;
        for (const [id, tr] of track) {
          const c = ctx.char(id);
          if (!c || ctx.isOut(id)) continue;
          const sp = Math.hypot(c.vx, c.vz);
          // a jump counts from the start for real commands; tricks give a short reaction grace
          if (c.vy > M.jumpVy && !c.grounded && (st.s || t >= st.t0 + 0.3)) tr.jumped = true;
          if (t >= graceT) {
            tr.maxSpeed = Math.max(tr.maxSpeed, sp);
            if (sp > M.runSpeed) tr.runTime += dt;
          }
          if (t >= st.t1 - 1.0) { tr.runSum += sp * dt; tr.runDt += dt; }
        }
        if (t >= st.t1) endCommand(ctx);
      } else if (t >= next) {
        const alive = ctx.alive().filter((id) => !falling.has(id));
        // no new command that could not finish before the time runs out
        if (ctx.time + 1.6 > M.duration) {
          if (st.ph !== 'wait' && alive.length) ctx.setStatus(`Geschafft! ${alive.length} ${alive.length === 1 ? 'Überlebender' : 'Überlebende'}`);
        } else if (alive.length > 0) startCommand(ctx);
      }
    },

    input(_ctx, id, f) {
      frames.set(id, f);
    },

    fell(_ctx, id) {
      if (!failedAt.has(id)) failedAt.set(id, st.ph === 'cmd' ? st.i - 0.5 : st.i + 0.25);
      falling.delete(id);
      return null;
    },

    done(ctx) {
      const alive = ctx.alive().length;
      return alive <= (ctx.players.length > 1 ? 1 : 0);
    },

    ranking(ctx) {
      const groups: number[][] = [];
      const alive = ctx.alive().filter((id) => !falling.has(id));
      if (alive.length) {
        const byScore = new Map<number, number[]>();
        for (const id of alive) { const s = ctx.score(id); (byScore.get(s) ?? byScore.set(s, []).get(s)!).push(id); }
        for (const k of [...byScore.keys()].sort((a, b) => b - a)) groups.push(byScore.get(k)!);
      }
      const out = ctx.players.filter((id) => ctx.isOut(id) || falling.has(id));
      const key = (id: number) => failedAt.get(id) ?? -1;
      const keys = [...new Set(out.map(key))].sort((a, b) => b - a);
      for (const k of keys) groups.push(out.filter((id) => key(id) === k));
      return groups;
    },
  };
}
