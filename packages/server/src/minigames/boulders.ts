import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { BOULDERS, boulderAt, boulderEnd, sideDir, type BoulderPose, type BoulderShot } from '@party/shared/minigames/boulders.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Kugelhagel: waves of boulders, each one announced `BOULDERS.warn` seconds before it fires.
 * Hits = distance boulder center ↔ player capsule segment → strong knockback in roll direction.
 * Every boulder that rolls past you closely without hitting you = +1 (tie-break among survivors).
 *
 * Public state: { w: wave, b: active shots }   Events: { k:'shot', b } · { k:'hit', id, x, y, z, dx, dz, r }
 */
export function createBoulders(): MinigameServer {
  const H = BOULDERS.half;
  const MARGIN = 0.12;
  let shots: BoulderShot[] = [];
  /** shot id -> per participant: previous relative along (player − boulder), NaN = unknown */
  const rel = new Map<number, Float64Array>();
  /** shot id -> participants already hit by it */
  const hitBy = new Map<number, Set<number>>();
  const invuln = new Map<number, number>();
  let ids: number[] = [];
  let wave = 0, nextWave = 1, seq = 0;
  let dirty = true;
  const pose: BoulderPose = { x: 0, y: 0, z: 0, along: 0, lat: 0, live: false };

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ w: wave, b: shots });
    dirty = false;
  };

  const r2 = (v: number) => Math.round(v * 100) / 100;

  const addShot = (ctx: MinigameContext, s: number, o: number, big: boolean, v: number, t0: number, wobble: boolean) => {
    const r = big ? BOULDERS.bigR : BOULDERS.smallR;
    const lim = H - (big ? 1.2 : 0.8);
    const shot: BoulderShot = {
      i: ++seq, t: r2(t0), s, o: r2(Math.max(-lim, Math.min(lim, o))), r, v: r2(v),
      a: wobble ? r2(1.3 + ctx.rnd() * 0.8) : 0, f: wobble ? r2(2.2 + ctx.rnd() * 1.1) : 0,
    };
    shots.push(shot);
    rel.set(shot.i, new Float64Array(ids.length).fill(NaN));
    hitBy.set(shot.i, new Set());
    ctx.emit({ k: 'shot', b: shot });
    dirty = true;
  };

  /** lateral coordinate of a random alive player as seen from side s (aimed shots) */
  const aimAt = (ctx: MinigameContext, s: number): number | null => {
    const alive = ctx.alive();
    if (!alive.length) return null;
    const c = ctx.char(alive[Math.floor(ctx.rnd() * alive.length)]);
    if (!c) return null;
    const d = sideDir(s);
    return (c.px - ARENA_ORIGIN.x) * -d.z + (c.pz - ARENA_ORIGIN.z) * d.x;
  };

  const launchWave = (ctx: MinigameContext) => {
    wave++;
    const k = wave;
    const t = ctx.time;
    let count = Math.min(4, 1 + Math.floor((k - 1) / 2));
    if (ids.length >= 5 && k >= 3) count++;
    const baseV = Math.min(16, 8 + 0.6 * (k - 1));
    const usedSides = [0, 0, 0, 0];
    let t0 = t + BOULDERS.warn;
    for (let j = 0; j < count; j++) {
      let s = Math.floor(ctx.rnd() * 4);
      if (usedSides[s] >= 1) s = (s + 1 + Math.floor(ctx.rnd() * 3)) % 4;
      usedSides[s]++;
      const small = k >= 3 && ctx.rnd() < 0.35;
      const pair = !small && k >= 4 && ctx.rnd() < 0.3;
      const wobble = !small && !pair && k >= 5 && ctx.rnd() < 0.4;
      const aimed = ctx.rnd() < 0.55 ? aimAt(ctx, s) : null;
      const o = aimed !== null ? aimed + (ctx.rnd() - 0.5) * 1.6 : (ctx.rnd() * 2 - 1) * (H - 1.5);
      const v = baseV * (small ? 0.85 : 1) * (0.92 + ctx.rnd() * 0.16);
      addShot(ctx, s, o, !small, v, t0, wobble);
      if (pair) {
        const o2 = Math.abs(o) > 3.5 ? o - Math.sign(o) * 5.2 : o + (ctx.rnd() < 0.5 ? -5.2 : 5.2);
        addShot(ctx, s, o2, true, v, t0, false);
      }
      t0 += 0.45 + ctx.rnd() * 0.35;
    }
    nextWave = t + Math.max(2.4, 4.6 - 0.2 * (k - 1)) + (t0 - t - BOULDERS.warn) * 0.5;
    const tempo = (baseV / 8).toFixed(1).replace('.', ',');
    const extra = k === 3 ? 'Kleine überspringen!' : k === 4 ? 'Doppelschuss!' : k === 5 ? 'Schlingerkugeln!' : `Tempo ×${tempo}`;
    ctx.setStatus(k <= 2 ? `Welle ${wave} · Weich den Bahnen aus!` : `Welle ${wave} · ${extra}`);
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      ids = [...ctx.players];
      shots = []; rel.clear(); hitBy.clear(); invuln.clear();
      wave = 0; nextWave = 1.0;
      ctx.setStatus('Achte auf die leuchtenden Bahnen!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      if (t >= nextWave) launchWave(ctx);
      for (let si = shots.length - 1; si >= 0; si--) {
        const b = shots[si];
        if (t > boulderEnd(b)) {
          shots.splice(si, 1); rel.delete(b.i); hitBy.delete(b.i); dirty = true;
          continue;
        }
        if (t < b.t) continue;
        boulderAt(b, t, pose);
        if (!pose.live) continue;
        const d = sideDir(b.s);
        const prevRel = rel.get(b.i)!, hits = hitBy.get(b.i)!;
        for (let k = 0; k < ids.length; k++) {
          const id = ids[k];
          if (ctx.isOut(id)) continue;
          const c = ctx.char(id);
          if (!c) continue;
          // closest point of the capsule segment to the boulder center
          const cy = Math.max(c.py - CAPSULE_HALF_HEIGHT, Math.min(c.py + CAPSULE_HALF_HEIGHT, pose.y));
          const dx = c.px - pose.x, dy = cy - pose.y, dz = c.pz - pose.z;
          const dist = Math.hypot(dx, dy, dz);
          const pAlong = (c.px - ARENA_ORIGIN.x) * d.x + (c.pz - ARENA_ORIGIN.z) * d.z;
          const r = pAlong - pose.along;
          if (dist < b.r + CAPSULE_RADIUS - MARGIN && !hits.has(id) && (invuln.get(id) ?? -1) < t) {
            hits.add(id);
            invuln.set(id, t + 1.2);
            // fling along the roll direction, a bit away from the lane center
            const pLat = (c.px - ARENA_ORIGIN.x) * -d.z + (c.pz - ARENA_ORIGIN.z) * d.x;
            const side = Math.sign(pLat - pose.lat) || 1;
            const power = 15 + b.v * 0.7 + (b.r > 1 ? 3 : 0);
            const kx = d.x * power + -d.z * side * 3.5, kz = d.z * power + d.x * side * 3.5;
            ctx.knockback(id, kx, 7.5, kz, 1.4);
            const kl = Math.hypot(kx, kz) || 1;
            ctx.emit({ k: 'hit', id, x: r2(c.px), y: r2(c.py), z: r2(c.pz), dx: r2(kx / kl), dz: r2(kz / kl), r: b.r });
          } else if (!hits.has(id) && prevRel[k] > 0 && r <= 0 && c.py > BOULDERS.floorY - 1) {
            // boulder rolled past this player: close call → +1
            const pLat = (c.px - ARENA_ORIGIN.x) * -d.z + (c.pz - ARENA_ORIGIN.z) * d.x;
            if (Math.abs(pLat - pose.lat) < b.r + 3.2) ctx.addScore(id, 1);
          }
          prevRel[k] = r;
        }
      }
      if (dirty) publish(ctx);
    },
  };
}
