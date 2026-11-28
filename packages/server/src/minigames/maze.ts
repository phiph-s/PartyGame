import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { MAZE, cLv, floorY, mazeCellAt, mazeOf, mazePadStep, type MazeLayout, type PadFlight } from '@party/shared/minigames/maze.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const FOOT = 0.9;

/**
 * Labyrinth: race through the 3-storey maze to the golden beam in the middle of the top floor.
 * Jump pads / speed pads run after each movement step (shared mazePadStep, same as the simulation).
 * Arriving = standing within MAZE.goalR of the goal centre on the top floor: finish order counts,
 * the player is moved to the winners' balcony. Everybody else is ranked by the remaining path
 * distance to the goal (BFS on the maze graph).
 * Score = progress in % (100 = arrived).
 *
 * Public state: { f: finished ids in order }
 * Events: { k:'jump'|'push'|'dash', id, x, y, z } · { k:'finish', id, place, x, y, z }
 */
export function createMaze(): MinigameServer {
  let L: MazeLayout | null = null;
  let finished: number[] = [];
  const finishTick = new Map<number, number>();
  const pads = new Map<number, { cur: PadFlight | null; dashCd: number }>();
  /** last known maze cell per player (mid-air / unknown positions keep the previous one) */
  const lastCell = new Map<number, number>();
  let d0 = 1;
  let lastStatus = '';

  const isFinished = (id: number) => finished.includes(id);
  const runners = (ctx: MinigameContext) => ctx.alive().filter((id) => !isFinished(id));
  const distOf = (id: number) => {
    const c = lastCell.get(id);
    return c === undefined || c < 0 || !L ? 9999 : L.dist[c];
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      L = mazeOf(ctx.arena);
      finished = [];
      finishTick.clear(); pads.clear(); lastCell.clear();
      d0 = Math.max(1, L.dist[L.starts[0]]);
      for (const id of ctx.players) { ctx.setScore(id, 0); pads.set(id, { cur: null, dashCd: 0 }); }
      lastStatus = '';
      ctx.setStatus('Finde den Weg nach oben zum Lichtstrahl!');
      ctx.setState({ f: finished });
    },

    input(ctx, id) {
      if (!L || isFinished(id)) return;
      const c = ctx.char(id);
      const fl = pads.get(id);
      if (!c || !fl) return;
      const r = mazePadStep(L, c, fl, 1 / 60);
      if (r) ctx.emit({ k: r, id, x: c.px, y: c.py, z: c.pz });
    },

    tick(ctx) {
      if (!L) return;
      let changed = false;
      for (const id of runners(ctx)) {
        const c = ctx.char(id);
        if (!c) continue;
        const cell = mazeCellAt(L, c.px, c.py, c.pz);
        if (cell >= 0) lastCell.set(id, cell);
        // --- goal ---
        const feet = c.py - FOOT;
        if (cell >= 0 && cLv(cell) === MAZE.levels - 1 && feet > floorY(MAZE.levels - 1) - 0.3
          && Math.hypot(c.px - ARENA_ORIGIN.x, c.pz - ARENA_ORIGIN.z) < MAZE.goalR) {
          finished.push(id);
          finishTick.set(id, Math.round(ctx.time * 60));
          ctx.setScore(id, 100);
          ctx.emit({ k: 'finish', id, place: finished.length, x: c.px, y: c.py, z: c.pz });
          const B = MAZE.balcony, slot = finished.length - 1;
          ctx.teleport(id, { x: ARENA_ORIGIN.x + B.x - 4.5 + (slot % 4) * 3, y: ARENA_ORIGIN.y + B.y + 1.2, z: ARENA_ORIGIN.z + B.z + (slot >= 4 ? 1.2 : -0.6) }, Math.atan2(-B.x, -B.z));
          changed = true;
          continue;
        }
        const d = distOf(id);
        if (d < 9999) ctx.setScore(id, Math.max(0, Math.min(99, Math.round((1 - d / d0) * 100))));
      }
      const head = finished.length ? `🏁 ${finished.length} im Ziel · ` : '';
      const status = `${head}Ziel: der goldene Lichtstrahl ganz oben`;
      if (status !== lastStatus) { lastStatus = status; ctx.setStatus(status); }
      if (changed) ctx.setState({ f: finished });
    },

    /** nobody should ever fall out, but just in case: back to the own start room */
    fell(ctx, id) {
      const i = ctx.players.indexOf(id);
      return ctx.arena.spawns[Math.max(0, i) % ctx.arena.spawns.length];
    },

    /** over when every place is decided (1 runner left of several, or the solo player arrived) */
    done(ctx) {
      return runners(ctx).length <= (ctx.players.length > 1 ? 1 : 0);
    },

    /** finish order (same tick = shared place), then remaining path distance, then the disconnected */
    ranking(ctx) {
      const key = (id: number) => {
        const f = finishTick.get(id);
        if (f !== undefined) return -1e9 + f;
        if (ctx.isOut(id)) return 1e9;
        return distOf(id);
      };
      const sorted = [...ctx.players].sort((a, b) => key(a) - key(b));
      const res: number[][] = [];
      for (const id of sorted) {
        const last = res[res.length - 1];
        if (last && key(last[0]) === key(id)) last.push(id); else res.push([id]);
      }
      return res;
    },
  };
}
