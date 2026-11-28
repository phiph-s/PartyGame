import { MEM, MEM_GO, memGoalZ, memStartZ } from '@party/shared/minigames/memory.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Merk-Pfad: the safe pad per row is chosen with ctx.rnd at start and only revealed (row by row)
 * through setState during the show phase. Fake pads drop when stepped on and stay gone, fallers
 * respawn at the start. Ranking: finish order, then furthest row reached.
 *
 * Public state: { p: 'show' | 'run', s?: [row, lane][] (only lit pads, only during the show),
 *                 f: finished ids in order, b: furthest row per player (1-based, 0 = none) }
 */
export function createMemory(): MinigameServer {
  let real: number[] = [];
  let padIdx: number[][] = [];
  let wall = -1;
  let running = false;
  const finished: number[] = [];
  const furthest = new Map<number, number>();
  let lastShown = '';

  const publish = (ctx: MinigameContext, shown?: [number, number][]) => {
    ctx.setState({
      p: running ? 'run' : 'show',
      ...(shown ? { s: shown } : {}),
      f: finished,
      b: Object.fromEntries(furthest),
    });
  };

  const top = ARENA_ORIGIN.y + 0.22;

  return {
    rankingMode: 'custom',

    start(ctx) {
      real = [];
      for (let r = 0; r < MEM.rows; r++) {
        let l = Math.floor(ctx.rnd() * MEM.lanes);
        // avoid three times the same lane in a row (too easy)
        if (r >= 2 && real[r - 1] === l && real[r - 2] === l) l = (l + 1 + Math.floor(ctx.rnd() * 2)) % MEM.lanes;
        real.push(l);
      }
      padIdx = [];
      ctx.arena.objects.forEach((o, i) => {
        const m = o.tag?.match(/^pad:(\d+):(\d+)$/);
        if (m) (padIdx[+m[1]] ??= [])[+m[2]] = i;
        if (o.tag === 'wall') wall = i;
      });
      for (const id of ctx.players) furthest.set(id, 0);
      ctx.setStatus('Merk dir den Weg!');
      publish(ctx, []);
    },

    tick(ctx) {
      if (!running) {
        // show phase: light up the safe pads row by row (each stays lit a little while)
        const shown: [number, number][] = [];
        for (let r = 0; r < MEM.rows; r++) {
          const t0 = MEM.showDelay + r * MEM.showStep;
          if (ctx.time >= t0 && ctx.time < t0 + MEM.showLinger) shown.push([r, real[r]]);
        }
        const key = shown.map((s) => s[0]).join(',');
        if (key !== lastShown) { lastShown = key; publish(ctx, shown); }
        if (ctx.time >= MEM_GO) {
          running = true;
          if (wall >= 0) ctx.setObject(wall, false);
          ctx.setStatus('Los! Lauf über die Brücke!');
          ctx.emit({ k: 'go' });
          publish(ctx);
        }
        return;
      }
      let changed = false;
      const gz0 = memGoalZ() - MEM.platHz;
      for (const id of ctx.alive()) {
        if (finished.includes(id)) continue;
        const c = ctx.char(id);
        if (!c) continue;
        // reached the goal platform
        if (c.pz > gz0 && c.py > top && Math.abs(c.px - ARENA_ORIGIN.x) < MEM.platHx + 0.5) {
          finished.push(id);
          furthest.set(id, MEM.rows + 1);
          ctx.setScore(id, MEM.rows + 1 + Math.max(0, ctx.players.length - finished.length));
          ctx.emit({ k: 'fin', id, place: finished.length });
          ctx.setStatus(finished.length === 1 ? 'Erste·r im Ziel – weiter so!' : `${finished.length} im Ziel`);
          changed = true;
          continue;
        }
        if (!c.grounded || c.py < top || c.py > top + 1.6) continue;
        for (let r = 0; r < MEM.rows; r++) {
          for (let l = 0; l < MEM.lanes; l++) {
            const i = padIdx[r]?.[l];
            if (i === undefined || !ctx.isObjectOn(i)) continue;
            const o = ctx.arena.objects[i];
            const isReal = real[r] === l;
            // fake pads also react when you balance on the seam next to them
            const m = isReal ? 0 : 0.2;
            if (Math.abs(c.px - o.x) > o.hx + m || Math.abs(c.pz - o.z) > o.hz + m) continue;
            if (isReal) {
              if ((furthest.get(id) ?? 0) < r + 1) {
                furthest.set(id, r + 1);
                if (ctx.score(id) < r + 1) ctx.setScore(id, r + 1);
                changed = true;
              }
            } else {
              ctx.setObject(i, false);
              ctx.emit({ k: 'drop', i, id });
              // no escaping by bunny hopping: kill the jump grace and pull the player down
              ctx.knockback(id, -c.vx * 0.85, -6, -c.vz * 0.85, 0.7);
              c.coyote = 0; c.jumpBuffer = 0;
            }
          }
        }
      }
      if (changed) publish(ctx);
    },

    fell(ctx, id) {
      const k = Math.max(0, ctx.players.indexOf(id));
      const s = ctx.arena.spawns[k % ctx.arena.spawns.length];
      ctx.emit({ k: 'respawn', id });
      // a finished player who somehow falls goes back onto the goal platform
      if (finished.includes(id)) return { x: s.x, y: s.y, z: memGoalZ() };
      return { x: s.x, y: s.y, z: memStartZ() };
    },

    done(ctx) {
      const alive = ctx.alive();
      return running && alive.length > 0 && alive.every((id) => finished.includes(id));
    },

    ranking(ctx) {
      const groups: number[][] = finished.filter((id) => ctx.players.includes(id)).map((id) => [id]);
      const rest = ctx.players.filter((id) => !finished.includes(id));
      const inGame = rest.filter((id) => !ctx.isOut(id));
      const byRow = new Map<number, number[]>();
      for (const id of inGame) {
        const b = furthest.get(id) ?? 0;
        (byRow.get(b) ?? byRow.set(b, []).get(b)!).push(id);
      }
      for (const b of [...byRow.keys()].sort((a, c) => c - a)) groups.push(byRow.get(b)!);
      // disconnected players last
      const gone = rest.filter((id) => ctx.isOut(id));
      if (gone.length) groups.push(gone);
      return groups;
    },
  };
}
