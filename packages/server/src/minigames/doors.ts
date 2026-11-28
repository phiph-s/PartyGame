import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { DOORS, depthZ, doorDepth, doorSlots, pickTime } from '@party/shared/minigames/doors.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const { x: OX, y: OY } = ARENA_ORIGIN;

type Phase = 'pick' | 'reveal' | 'drop';

/**
 * Türchen-Glück. Each round: pick phase (walk through an open door; once inside you can't go back),
 * reveal (drumroll, all doors shut), drop (floors behind the trap doors vanish), then the survivors
 * are put back on the start platform. Never drops every door that has someone behind it.
 * Custom ranking: survivors tie (score = rounds survived), the eliminated are grouped by round.
 *
 * Public state: { p: phase, e: phase end (play time), r: round, a: active slots,
 *                 c: {playerId: slot}, tr: trap slots (drop phase only) }
 */
export function createDoors(): MinigameServer {
  let phase: Phase = 'pick';
  let phaseEnd = 0;
  let round = 0;
  let active: number[] = [];
  let traps: number[] = [];
  const choice = new Map<number, number>();
  /** round in which a player went out */
  const outRound = new Map<number, number>();
  let floors: number[] = [], panels: number[] = [];

  const publish = (ctx: MinigameContext) => {
    ctx.setState({
      p: phase, e: Math.round(phaseEnd * 100) / 100, r: round, a: active,
      c: Object.fromEntries(choice), tr: phase === 'drop' ? traps : [],
    });
  };

  const out = (ctx: MinigameContext, id: number) => {
    if (ctx.isOut(id)) return;
    ctx.eliminate(id);
    outRound.set(id, round);
  };

  const startRound = (ctx: MinigameContext) => {
    round++;
    const alive = ctx.alive();
    const n = Math.max(3, Math.min(5, alive.length + 1));
    active = doorSlots(n);
    traps = [];
    choice.clear();
    for (const i of floors) ctx.setObject(i, true);
    panels.forEach((i, k) => ctx.setObject(i, !active.includes(k)));
    // survivors back onto the start platform (not on the first round: they stand on their spawns)
    if (round > 1) {
      alive.forEach((id, k) => {
        const s = ctx.arena.spawns[k % ctx.arena.spawns.length];
        ctx.teleport(id, s, Math.PI);
      });
    }
    phase = 'pick';
    phaseEnd = ctx.time + pickTime(round);
    ctx.setStatus(`Runde ${round} · ${active.length} Türen`);
    ctx.emit({ k: 'round', r: round, a: active });
    publish(ctx);
  };

  /** slot of the corridor a position is in, or -1 */
  const corridorAt = (px: number, pz: number) => {
    const d = doorDepth(pz);
    if (d < DOORS.commitZ || d > DOORS.corridorEnd + 0.5) return -1;
    for (let k = 0; k < DOORS.slots.length; k++) if (Math.abs(px - (OX + DOORS.slots[k])) < 1.9) return k;
    return -1;
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      floors = DOORS.slots.map((_, k) => ctx.arena.objects.findIndex((o) => o.tag === 'floor:' + k));
      panels = DOORS.slots.map((_, k) => ctx.arena.objects.findIndex((o) => o.tag === 'panel:' + k));
      for (const id of ctx.players) ctx.setScore(id, 0);
      startRound(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      for (const id of ctx.players) if (ctx.isOut(id) && !outRound.has(id)) outRound.set(id, round);

      if (phase === 'pick') {
        let changed = false;
        for (const id of ctx.alive()) {
          const c = ctx.char(id);
          if (!c) continue;
          const had = choice.get(id);
          if (had === undefined) {
            const k = corridorAt(c.px, c.pz);
            if (k >= 0 && active.includes(k) && c.py > OY - 0.5) {
              choice.set(id, k);
              changed = true;
              ctx.emit({ k: 'pick', id, s: k });
            }
          } else if (doorDepth(c.pz) < DOORS.commitZ - 0.15) {
            // no way back: the doorway is one-way once you're through
            ctx.teleport(id, { x: c.px, y: c.py, z: depthZ(DOORS.commitZ + 0.1) }, c.yaw);
          }
        }
        if (changed) publish(ctx);
        if (t < phaseEnd) return;
        // time's up: whoever is still outside is out
        for (const id of ctx.alive()) {
          if (!choice.has(id)) { ctx.emit({ k: 'late', id }); out(ctx, id); }
        }
        for (const i of panels) ctx.setObject(i, true);
        // choose the trap doors
        const pool = [...active];
        for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(ctx.rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
        const nTraps = active.length >= 4 ? 2 : 1;
        traps = pool.slice(0, nTraps);
        const alive = ctx.alive();
        const occupied = new Set(alive.map((id) => choice.get(id)!));
        if (alive.length > 0 && [...occupied].every((k) => traps.includes(k))) {
          // everybody would fall: spare one occupied door, move the trap elsewhere if possible
          const occ = [...occupied];
          const spare = occ[Math.floor(ctx.rnd() * occ.length)];
          traps = traps.filter((k) => k !== spare);
          const free = active.filter((k) => !occupied.has(k) && !traps.includes(k));
          if (free.length) traps.push(free[Math.floor(ctx.rnd() * free.length)]);
        }
        phase = 'reveal';
        phaseEnd = t + DOORS.reveal;
        ctx.setStatus('Trommelwirbel…');
        ctx.emit({ k: 'reveal' });
        publish(ctx);
      } else if (phase === 'reveal') {
        if (t < phaseEnd) return;
        for (const k of traps) ctx.setObject(floors[k], false);
        phase = 'drop';
        phaseEnd = t + DOORS.drop;
        const safe = active.filter((k) => !traps.includes(k));
        ctx.setStatus(traps.length > 1 ? 'Zwei Falltüren!' : 'Falltür!');
        ctx.emit({ k: 'drop', tr: traps, safe });
        publish(ctx);
      } else {
        if (t < phaseEnd) return;
        // anyone still standing behind a trap door (shouldn't happen) is out; the rest scores
        for (const id of ctx.alive()) {
          const k = choice.get(id);
          if (k === undefined || traps.includes(k)) out(ctx, id);
          else ctx.addScore(id, 1);
        }
        if (ctx.alive().length > 0) startRound(ctx);
      }
    },

    done(ctx) {
      return ctx.alive().length <= (ctx.players.length > 1 ? 1 : 0);
    },

    /** survivors share first place; the eliminated by the round they went out (same round = tie) */
    ranking(ctx) {
      const res: number[][] = [];
      const alive = ctx.alive();
      if (alive.length) res.push(alive);
      const outs = ctx.players.filter((id) => ctx.isOut(id));
      const rounds = [...new Set(outs.map((id) => outRound.get(id) ?? 0))].sort((a, b) => b - a);
      for (const r of rounds) res.push(outs.filter((id) => (outRound.get(id) ?? 0) === r));
      return res;
    },
  };
}
