import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { PAINT, paintCellAt, paintCellX, paintCellZ, paintLayoutFromArena, paint as paintDef } from '@party/shared/minigames/paint.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Farbspur: the server owns the grid. Grounded players paint the cell under them, paint buckets
 * splash a blob, jump pads launch players. Score = cells in your color (setScore, throttled).
 *
 * Public state: { g: grid string (see shared/paint.ts), p: participant ids (index = grid char),
 *                 b: buckets [[id, x, z], …] }
 * Events: { k:'splash', x, z, o } bucket picked up · { k:'pad', id, x, z } jump pad used
 */
export function createPaint(): MinigameServer {
  const N = PAINT.n * PAINT.n;
  const FOOT = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS;
  /** owner per cell: 255 = none, 254 = blocked, else participant index */
  const grid = new Uint8Array(N);
  const counts: number[] = [];
  let ids: number[] = [];
  let pads: { x: number; z: number }[] = [];
  let buckets: { id: number; x: number; z: number }[] = [];
  let nextBucket = 0, bucketSeq = 0;
  let dirty = true, lastPublish = -1, lastScore = -1;
  const padCool = new Map<number, number>();
  let lastStatus = '';

  const setCell = (c: number, o: number) => {
    const cur = grid[c];
    if (cur === o || cur === 254) return;
    if (cur < 254) counts[cur]--;
    grid[c] = o;
    counts[o]++;
    dirty = true;
  };

  const gridString = () => {
    let s = '';
    for (let i = 0; i < N; i++) { const v = grid[i]; s += v === 255 ? '.' : v === 254 ? '#' : String.fromCharCode(48 + v); }
    return s;
  };

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ g: gridString(), p: ids, b: buckets.map((b) => [b.id, Math.round(b.x * 100) / 100, Math.round(b.z * 100) / 100]) });
    dirty = false;
  };

  const spawnBucket = (ctx: MinigameContext) => {
    // random free cell, not too close to the field edge, not right under a player
    for (let tries = 0; tries < 30; tries++) {
      const gx = 1 + Math.floor(ctx.rnd() * (PAINT.n - 2)), gz = 1 + Math.floor(ctx.rnd() * (PAINT.n - 2));
      const c = gz * PAINT.n + gx;
      if (grid[c] === 254) continue;
      const x = paintCellX(gx), z = paintCellZ(gz);
      let near = false;
      for (const id of ids) { const ch = ctx.char(id); if (ch && Math.hypot(ch.px - x, ch.pz - z) < 2.5) near = true; }
      for (const b of buckets) if (Math.hypot(b.x - x, b.z - z) < 4) near = true;
      if (near) continue;
      buckets.push({ id: ++bucketSeq, x, z });
      dirty = true;
      return;
    }
  };

  const splash = (ctx: MinigameContext, x: number, z: number, o: number) => {
    const r = PAINT.splash, rc = Math.ceil(r / PAINT.cell);
    const c0 = paintCellAt(x, z);
    if (c0 < 0) return;
    const gx0 = c0 % PAINT.n, gz0 = Math.floor(c0 / PAINT.n);
    for (let dz = -rc; dz <= rc; dz++) for (let dx = -rc; dx <= rc; dx++) {
      const gx = gx0 + dx, gz = gz0 + dz;
      if (gx < 0 || gz < 0 || gx >= PAINT.n || gz >= PAINT.n) continue;
      if (Math.hypot(paintCellX(gx) - x, paintCellZ(gz) - z) > r) continue;
      setCell(gz * PAINT.n + gx, o);
    }
    ctx.emit({ k: 'splash', x, z, o });
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      ids = [...ctx.players];
      grid.fill(255);
      const lay = paintLayoutFromArena(ctx.arena);
      for (let i = 0; i < N; i++) if (lay.blocked[i]) grid[i] = 254;
      pads = lay.pads.map((p) => ({ x: p.x, z: p.z }));
      counts.length = 0;
      for (let i = 0; i < ids.length; i++) counts.push(0);
      buckets = [];
      nextBucket = 3;
      for (const id of ids) ctx.setScore(id, 0);
      ctx.setStatus('Lauf los und mal alles an!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      const fy = PAINT.floorY;
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        if (ctx.isOut(id)) continue;
        const c = ctx.char(id);
        if (!c) continue;
        const feet = c.py - FOOT;
        const onFloor = feet < fy + 0.25 && feet > fy - 0.4;
        if (c.grounded && onFloor) {
          const cell = paintCellAt(c.px, c.pz);
          if (cell >= 0) setCell(cell, k);
          // jump pads
          if ((padCool.get(id) ?? -1) < t) {
            for (const p of pads) {
              if (Math.hypot(c.px - p.x, c.pz - p.z) > PAINT.padR + 0.15) continue;
              padCool.set(id, t + 0.6);
              // push along the current run direction (or toward the center when standing still)
              let dx = c.vx, dz = c.vz, l = Math.hypot(dx, dz);
              if (l < 1) { dx = ARENA_ORIGIN.x - c.px; dz = ARENA_ORIGIN.z - c.pz; l = Math.hypot(dx, dz) || 1; }
              ctx.knockback(id, (dx / l) * PAINT.padPush, PAINT.padVy, (dz / l) * PAINT.padPush, 0.25);
              ctx.emit({ k: 'pad', id, x: p.x, z: p.z });
              break;
            }
          }
        }
        // buckets: touch to splash
        for (let b = buckets.length - 1; b >= 0; b--) {
          const bk = buckets[b];
          if (Math.hypot(c.px - bk.x, c.pz - bk.z) > PAINT.bucketR || feet > fy + 1.6) continue;
          buckets.splice(b, 1);
          dirty = true;
          splash(ctx, bk.x, bk.z, k);
        }
      }
      // buckets: more of them in the final sprint
      const sprint = t > paintDef.info.duration - 10;
      const maxB = Math.min(5, (sprint ? 3 : 2) + Math.floor(ids.length / 4));
      if (t >= nextBucket) {
        if (buckets.length < maxB) spawnBucket(ctx);
        nextBucket = t + (sprint ? 1.6 : 3.2);
      }
      // scores 4× per second, state at most 10× per second
      if (t - lastScore >= 0.25) {
        lastScore = t;
        for (let k = 0; k < ids.length; k++) ctx.setScore(ids[k], counts[k]);
        const status = sprint ? 'Endspurt! Mehr Farbeimer!' : 'Mal die Felder in deiner Farbe an!';
        if (status !== lastStatus) { lastStatus = status; ctx.setStatus(status); }
      }
      if (dirty && t - lastPublish >= 0.1) { lastPublish = t; publish(ctx); }
    },

    // falling over the rim: back onto the field, at the spawn spot (no elimination in a score game)
    fell(ctx, id) {
      const k = Math.max(0, ids.indexOf(id));
      const s = ctx.arena.spawns[k % ctx.arena.spawns.length];
      return { x: s.x, y: s.y + 0.5, z: s.z };
    },
  };
}

