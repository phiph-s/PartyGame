import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import {
  CHECKPOINTS, K_BALL, K_BARREL, K_BOULDER, K_CAR, K_LOG, KINDS, RAIN, SEGMENTS, UH, UH_TOTAL, obstacleEnd, obstacleEndTime, obstaclePose, surfaceY,
  type Obstacle, type ObstaclePose,
} from '@party/shared/minigames/uphill.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

type Pattern = 'single' | 'logs' | 'cars' | 'zigzag' | 'boulders' | 'aimed' | 'mixed';

/**
 * Gipfelsturm: obstacles roll down the mountain road in waves.
 * Intensity p = 0 → 1 over UH.ramp seconds: wave break 1.5 s → 0.6 s, speed 8.5 → 14 m/s,
 * patterns unlock with p (single → logs → cars → zigzag → aimed → boulders → mixed). Car rows always
 * leave two neighbouring lanes free, log rows are low enough to jump.
 * On top of the waves from the summit gate, single objects rain from the sky onto the whole road
 * all game long (`rain`), a shadow on the ground shows where they land.
 * Hit = obstacle shape vs player capsule → knockback downhill (+ up, a bit sideways), 1 s stun,
 * short immunity. Falling off (below the road surface or killY) → respawn on the landing below.
 * Reaching the summit = finished (finish order); the rest are ranked by the best height reached.
 *
 * Public state: { o: active obstacles, f: finish order, h: { id: best height m } }
 * Events: { k:'o', o } spawn · { k:'hit', id, x,y,z, kk } · { k:'fall', id } · { k:'fin', id, n }
 */
export function createUphill(): MinigameServer {
  let obs: Obstacle[] = [];
  const hitBy = new Map<number, Set<number>>();
  const immune = new Map<number, number>();
  const best = new Map<number, number>();
  const finish: number[] = [];
  let seq = 0, nextWave = 1.0, wave = 0, nextRain = 0.3, lastPublish = -9;
  let lastPattern: Pattern = 'single';
  let dirty = true;
  let lastStatus = '';
  const pose: ObstaclePose = { x: 0, y: 0, z: 0, pitch: 0, along: 0, live: false, done: false };
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

  /** full state (for late joiners / reconnects; spawns go out as events) at most twice a second */
  const publish = (ctx: MinigameContext, force = false) => {
    if (!dirty || (!force && ctx.time - lastPublish < 0.5)) return;
    dirty = false;
    lastPublish = ctx.time;
    ctx.setState({ o: obs, f: finish, h: Object.fromEntries([...best].map(([id, h]) => [id, Math.round(h * 10) / 10])) });
  };

  const add = (ctx: MinigameContext, k: number, x: number, v: number, t0: number, extra: Partial<Obstacle> = {}) => {
    const o: Obstacle = { i: ++seq, t: r2(t0), k, x: r2(x), v: r2(v), c: Math.floor(ctx.rnd() * 5), e: r2(obstacleEnd(k, x, extra.z ?? UH.spawnZ)), ...extra };
    obs.push(o);
    hitBy.set(o.i, new Set());
    ctx.emit({ k: 'o', o });
    dirty = true;
  };

  const shuffled = <T>(ctx: MinigameContext, a: readonly T[]) => {
    const r = [...a];
    for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(ctx.rnd() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
    return r;
  };
  const lane = (ctx: MinigameContext) => UH.lanes[Math.floor(ctx.rnd() * UH.lanes.length)];
  /** main-road lane nearest to x */
  const laneOf = (x: number) => UH.lanes.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));

  /** the climber highest up who hasn't finished (rubber band: aimed waves go for them) */
  const leaders = (ctx: MinigameContext) => ctx.alive()
    .filter((id) => !finish.includes(id))
    .map((id) => ({ id, c: ctx.char(id) }))
    .filter((e) => e.c && Math.abs(e.c.px - ARENA_ORIGIN.x) < UH.mainW)
    .sort((a, b) => b.c!.pz - a.c!.pz);

  const pick = (ctx: MinigameContext, p: number): Pattern => {
    const pool: [Pattern, number][] = [['single', 1.2]];
    if (p > 0.08) pool.push(['logs', 1]);
    if (p > 0.18) pool.push(['cars', 1.2]);
    if (p > 0.3) pool.push(['zigzag', 0.8]);
    if (p > 0.35) pool.push(['aimed', 1]);
    if (p > 0.45) pool.push(['boulders', 1]);
    if (p > 0.65) pool.push(['mixed', 1.4]);
    const opts = pool.filter(([k]) => k !== lastPattern || pool.length === 1);
    let sum = 0;
    for (const [, w] of opts) sum += w;
    let u = ctx.rnd() * sum;
    for (const [k, w] of opts) { u -= w; if (u <= 0) return k; }
    return opts[opts.length - 1][0];
  };

  const launch = (ctx: MinigameContext) => {
    wave++;
    const t = ctx.time;
    const p = Math.min(1, t / UH.ramp);
    const v0 = lerp(8.5, 14, p);
    const vj = (m = 1) => v0 * m * (0.92 + ctx.rnd() * 0.16);
    const pat: Pattern = wave <= 1 ? 'single' : pick(ctx, p);
    lastPattern = pat;
    let tEnd = t;
    const at = (dt: number) => { tEnd = Math.max(tEnd, t + dt); return t + dt; };
    switch (pat) {
      case 'single': {
        const n = 1 + Math.floor(ctx.rnd() * (1 + p * 2.5));
        const lanes = shuffled(ctx, UH.lanes);
        for (let j = 0; j < n; j++) {
          const k = ctx.rnd() < 0.5 ? K_BALL : ctx.rnd() < 0.6 ? K_BARREL : K_BOULDER;
          add(ctx, k, lanes[j], vj(k === K_BOULDER ? 0.85 : 1), at(j * 0.35));
        }
        break;
      }
      case 'logs': {
        // a row of logs: full width (jump!) or with a gap in the middle/side
        const full = ctx.rnd() < 0.5;
        const v = vj(0.8);
        if (full) { add(ctx, K_LOG, -3.5, v, at(0)); add(ctx, K_LOG, 3.5, v, at(0)); }
        else { const s = ctx.rnd() < 0.5 ? -1 : 1; add(ctx, K_LOG, s * 3.5, v, at(0)); add(ctx, K_BALL, -s * 2, vj(), at(0.6)); }
        if (p > 0.5) { add(ctx, K_LOG, (ctx.rnd() < 0.5 ? -1 : 1) * 3.5, v, at(1.1)); }
        break;
      }
      case 'cars': {
        // a row of cars, two neighbouring lanes stay free
        const free = Math.floor(ctx.rnd() * (UH.lanes.length - 1));
        const nCars = Math.round(lerp(2, 5, p));
        const cand = UH.lanes.filter((_, i) => i !== free && i !== free + 1);
        const v = vj(1.15);
        for (const x of shuffled(ctx, cand).slice(0, nCars)) add(ctx, K_CAR, x, v, at(ctx.rnd() * 0.25));
        break;
      }
      case 'zigzag': {
        // a stream of barrels sweeping across the road
        const n = Math.round(lerp(4, 7, p));
        const dir = ctx.rnd() < 0.5 ? 1 : -1;
        for (let j = 0; j < n; j++) add(ctx, K_BARREL, UH.lanes[dir > 0 ? j % 7 : 6 - (j % 7)], vj(), at(j * 0.28));
        break;
      }
      case 'aimed': {
        // one fast thing straight down the lane of each of the top climbers
        const top = leaders(ctx).slice(0, 3);
        top.forEach((e, j) => add(ctx, ctx.rnd() < 0.5 ? K_CAR : K_BOULDER, laneOf(e.c!.px - ARENA_ORIGIN.x), vj(1.1), at(j * 0.3)));
        if (!top.length) add(ctx, K_CAR, lane(ctx), vj(1.1), at(0));
        break;
      }
      case 'boulders': {
        const n = 2 + Math.floor(ctx.rnd() * 2);
        const lanes = shuffled(ctx, [-5, -1.7, 1.7, 5]);
        for (let j = 0; j < n; j++) add(ctx, K_BOULDER, lanes[j], vj(0.85), at(j * 0.5), { b: r2(0.6 + ctx.rnd() * 0.9) });
        break;
      }
      case 'mixed': {
        const free = Math.floor(ctx.rnd() * (UH.lanes.length - 1));
        const cand = shuffled(ctx, UH.lanes.filter((_, i) => i !== free && i !== free + 1));
        add(ctx, K_CAR, cand[0], vj(1.2), at(0));
        add(ctx, K_CAR, cand[1], vj(1.2), at(0.1));
        add(ctx, K_BOULDER, cand[2], vj(0.9), at(0.6), { b: 0.8 });
        add(ctx, K_LOG, ctx.rnd() < 0.5 ? -3.5 : 3.5, vj(0.85), at(1.2));
        add(ctx, K_BALL, cand[3], vj(), at(1.4));
        break;
      }
    }
    // the side paths get the odd snowball later on
    if (p > 0.25 && ctx.rnd() < 0.25 + p * 0.3) add(ctx, K_BALL, UH.sideLanes[Math.floor(ctx.rnd() * 2)], vj(1.05), at(0.2 + ctx.rnd() * 0.6));
    nextWave = tEnd + lerp(1.5, 0.6, p) * (0.85 + ctx.rnd() * 0.3);
  };

  /**
   * Rain: single snowballs / barrels / boulders falling from the sky onto the whole road all game
   * long, mostly a little above the climbers (so there's always something coming), some anywhere.
   * Every ~0.45 s at the start, ~0.16 s at full intensity (a bit more with more climbers).
   */
  const rain = (ctx: MinigameContext) => {
    const t = ctx.time;
    const p = Math.min(1, t / UH.ramp);
    const zMin = SEGMENTS[1].z0 + 2, zMax = UH.spawnZ - 2;
    const climbers = leaders(ctx);
    let z: number;
    if (climbers.length && ctx.rnd() < 0.65) {
      const c = climbers[Math.floor(ctx.rnd() * climbers.length)].c!;
      z = c.pz + 5 + ctx.rnd() * 24;
    } else z = zMin + ctx.rnd() * (zMax - zMin);
    z = Math.max(zMin, Math.min(zMax, z));
    const x = (ctx.rnd() * 2 - 1) * (UH.halfW - 0.8);
    const r = ctx.rnd();
    const k = r < 0.5 ? K_BALL : r < 0.85 ? K_BARREL : K_BOULDER;
    const v = lerp(7, 12, p) * (0.85 + ctx.rnd() * 0.3) * (k === K_BOULDER ? 0.85 : 1);
    add(ctx, k, x, v, t, { z: r2(z), dh: RAIN.dropH, dd: RAIN.drop, ...(k === K_BOULDER ? { b: r2(0.5 + ctx.rnd() * 0.7) } : {}) });
    const crowd = 0.8 + 0.1 * Math.min(6, ctx.alive().length);
    nextRain = t + lerp(0.45, 0.16, p) / crowd * (0.7 + ctx.rnd() * 0.6);
  };

  /** landing below z (respawn point after a fall) */
  const respawnPoint = (ctx: MinigameContext, z: number) => {
    let cp = CHECKPOINTS[0];
    for (const c of CHECKPOINTS) if (c.z < z - 3) cp = c;
    return { x: ARENA_ORIGIN.x + (ctx.rnd() - 0.5) * 6, y: cp.y + 1.0, z: cp.z };
  };

  const hitTest = (o: Obstacle, px: number, py: number, pz: number): boolean => {
    const K = KINDS[o.k];
    const R = CAPSULE_RADIUS - 0.08;
    if (o.k === K_CAR) {
      return Math.abs(px - pose.x) < K.lat + R && Math.abs(pz - pose.z) < K.len + R &&
        py - CAPSULE_HALF_HEIGHT - CAPSULE_RADIUS < pose.y + K.r && py + CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS > pose.y - K.r;
    }
    const cy = Math.max(py - CAPSULE_HALF_HEIGHT, Math.min(py + CAPSULE_HALF_HEIGHT, pose.y));
    if (o.k === K_BARREL || o.k === K_LOG) {
      if (Math.abs(px - pose.x) > K.lat + R) return false;
      return Math.hypot(cy - pose.y, pz - pose.z) < K.r + R;
    }
    return Math.hypot(px - pose.x, cy - pose.y, pz - pose.z) < K.r + R;
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      obs = []; hitBy.clear(); immune.clear(); best.clear(); finish.length = 0;
      seq = 0; wave = 0; nextWave = 1.0; nextRain = 0.3; lastPublish = -9; lastPattern = 'single'; lastStatus = '';
      for (const id of ctx.players) { best.set(id, 0); ctx.setScore(id, 0); }
      ctx.setStatus('Auf zum Gipfel!');
      dirty = true;
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      if (t >= nextWave) launch(ctx);
      if (t >= nextRain) rain(ctx);
      // drop finished obstacles
      for (let i = obs.length - 1; i >= 0; i--) {
        if (t > obstacleEndTime(obs[i]) + 0.3) { hitBy.delete(obs[i].i); obs.splice(i, 1); dirty = true; }
      }
      const ids = ctx.alive();
      // players: progress, falls, finish
      for (const id of ids) {
        const c = ctx.char(id);
        if (!c || finish.includes(id)) continue;
        const lx = c.px - ARENA_ORIGIN.x;
        const surf = surfaceY(c.pz);
        if (c.py < surf - 4.5) {
          ctx.teleport(id, respawnPoint(ctx, c.pz), 0);
          immune.set(id, t + 1.2);
          ctx.emit({ k: 'fall', id });
          continue;
        }
        if (Math.abs(lx) < UH.halfW + 0.5 && c.py > surf - 1) {
          const h = Math.max(0, Math.min(UH_TOTAL, surf - UH.y0));
          if (h > (best.get(id) ?? 0) + 0.05) { best.set(id, h); ctx.setScore(id, Math.round(h)); dirty = true; }
        }
        if (c.pz > UH.finishZ && c.py > surfaceY(UH.finishZ) - 1) {
          finish.push(id);
          best.set(id, UH_TOTAL);
          ctx.setScore(id, Math.round(UH_TOTAL) + (ctx.players.length - finish.length + 1) * 10);
          ctx.emit({ k: 'fin', id, n: finish.length });
          dirty = true;
          publish(ctx, true);
        }
      }
      // obstacles vs players
      for (const o of obs) {
        if (t < o.t + (o.dd ?? UH.drop)) continue;
        obstaclePose(o, t, pose);
        if (!pose.live) continue;
        const hits = hitBy.get(o.i)!;
        for (const id of ids) {
          if (finish.includes(id) || hits.has(id) || (immune.get(id) ?? -1) > t) continue;
          const c = ctx.char(id);
          if (!c || Math.abs(c.pz - pose.z) > 4 || Math.abs(c.px - pose.x) > 4.5) continue;
          if (!hitTest(o, c.px, c.py, c.pz)) continue;
          hits.add(id);
          immune.set(id, t + 0.8);
          const K = KINDS[o.k];
          const side = Math.sign(c.px - pose.x) || (ctx.rnd() < 0.5 ? -1 : 1);
          const power = K.power + o.v * 0.4;
          c.vz = Math.min(c.vz, 0);
          c.vx *= 0.3;
          ctx.knockback(id, side * 3.2, 8 + (o.k === K_CAR ? 2.5 : 0), -power, o.k === K_BALL ? 0.8 : 1.15);
          ctx.emit({ k: 'hit', id, x: r2(c.px), y: r2(c.py), z: r2(c.pz), kk: o.k });
        }
      }
      // status
      const p = Math.min(1, t / UH.ramp);
      let s: string;
      if (finish.length) s = `${finish.length} oben · Endspurt!`;
      else if (p >= 1) s = 'Lawine! Alles rollt!';
      else if (p > 0.6) s = 'Es wird voll auf der Straße!';
      else if (p > 0.25) s = 'Achtung, Autos!';
      else s = 'Auf zum Gipfel!';
      if (s !== lastStatus) { lastStatus = s; ctx.setStatus(s); }
      publish(ctx);
    },

    fell(ctx, id) {
      const c = ctx.char(id);
      immune.set(id, ctx.time + 1.2);
      ctx.emit({ k: 'fall', id });
      return respawnPoint(ctx, c ? c.pz : -999);
    },

    done(ctx) {
      const alive = ctx.alive();
      return alive.length > 0 && alive.every((id) => finish.includes(id));
    },

    ranking(ctx) {
      const out: number[][] = finish.filter((id) => ctx.players.includes(id)).map((id) => [id]);
      const rest = ctx.players.filter((id) => !finish.includes(id));
      const key = (id: number) => (ctx.isOut(id) ? -1 : Math.round((best.get(id) ?? 0) * 2));
      rest.sort((a, b) => key(b) - key(a));
      for (const id of rest) {
        const last = out[out.length - 1];
        if (last && !finish.includes(last[0]) && key(last[0]) === key(id)) last.push(id); else out.push([id]);
      }
      return out;
    },
  };
}
