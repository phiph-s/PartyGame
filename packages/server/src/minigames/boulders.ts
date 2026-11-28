import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { BOULDERS, boulderAt, boulderEnd, sideDir, type BoulderPose, type BoulderShot } from '@party/shared/minigames/boulders.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

type Pattern = 'scatter' | 'aimed' | 'wall' | 'cross' | 'bounce' | 'bigwall' | 'storm';

interface ShotOpts {
  big?: boolean; r?: number; wobble?: boolean; bounce?: boolean; v: number; t0: number;
  /** fixed lane (walls, salvos): drop the shot instead of shifting it away from the free spot */
  fixed?: boolean;
}

/**
 * Kugelhagel: waves of boulders, each one announced at least `warn` seconds before it fires.
 * Intensity p = 0 → 1 over `BOULDERS.ramp` s (then an overdrive q up to 1.45 for the last ~18 s):
 * boulders per wave 2 → 10 (+0.6 per alive player, max 14), break between waves 1.9 s → 0.2 s (→ 0.1 s),
 * speed 9 → 21 m/s (→ ~24), warning 1.15 s → 0.8 s (→ 0.73 s).
 * Patterns unlock with p: scatter → aimed lanes → walls of small boulders → crossfire → bouncers →
 * walls of big boulders → storms (everything mixed). Every wave keeps one free spot (`safe`), picked
 * where no pending lane is: no lane of that wave covers it.
 * Hits = distance boulder center ↔ player capsule segment → strong knockback in roll direction.
 * Every boulder that rolls past you closely without hitting you = +1 (tie-break among survivors).
 *
 * Public state: { w: wave, b: active shots } (published per wave; clients drop finished shots themselves)
 * Events: { k:'shot', b } · { k:'hit', id, x, y, z, dx, dz, r }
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
  let lastPattern: Pattern = 'scatter';
  let dirty = true;
  /** free spot of the current wave (relative to the arena center) */
  const safe = { x: 0, z: 0 };
  const pose: BoulderPose = { x: 0, y: 0, z: 0, along: 0, lat: 0, live: false };

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ w: wave, b: shots });
    dirty = false;
  };

  const r2 = (v: number) => Math.round(v * 100) / 100;
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  /** lateral coordinate of a point (relative x/z) as seen from side s */
  const latOf = (s: number, x: number, z: number) => { const d = sideDir(s); return x * -d.z + z * d.x; };
  const alongOf = (s: number, x: number, z: number) => { const d = sideDir(s); return x * d.x + z * d.z; };

  /** half width of the danger strip of a shot (boulder + wobble + player radius + reaction slack) */
  const strip = (r: number, a: number) => r + a + CAPSULE_RADIUS + 0.55;

  /** how much the pending shots threaten point (x, z) (0 = free) */
  const threat = (t: number, x: number, z: number) => {
    let n = 0;
    for (const b of shots) {
      const passT = b.t + (alongOf(b.s, x, z) + BOULDERS.muzzle) / b.v;
      if (passT < t) continue;
      if (Math.abs(latOf(b.s, x, z) - b.o) < strip(b.r, b.a) + 0.4) n += 1 + 1 / (1 + passT - t);
    }
    return n;
  };

  /** new free spot for a wave: a random point that no pending lane covers (best effort) */
  const pickSafe = (ctx: MinigameContext) => {
    let bx = 0, bz = 0, bt = Infinity;
    for (let k = 0; k < 28; k++) {
      const x = (ctx.rnd() * 2 - 1) * (H - 3), z = (ctx.rnd() * 2 - 1) * (H - 3);
      const th = threat(ctx.time, x, z) + Math.hypot(x, z) * 0.01;
      if (th < bt) { bt = th; bx = x; bz = z; }
      if (th < 0.2) break;
    }
    safe.x = bx; safe.z = bz;
  };

  /** add a shot unless it can't avoid the free spot; returns true if fired */
  const addShot = (ctx: MinigameContext, s: number, o: number, opt: ShotOpts): boolean => {
    const r = opt.r ?? (opt.big === false ? BOULDERS.smallR : BOULDERS.bigR);
    const lim = H - (r > 1 ? 1.2 : 0.8);
    const a = opt.wobble ? r2(1.0 + ctx.rnd() * 0.9) : 0;
    // keep the free spot of this wave free
    const sl = latOf(s, safe.x, safe.z), w = strip(r, a);
    if (Math.abs(o - sl) < w) {
      if (opt.fixed) return false;
      const up = sl + w + 0.05, dn = sl - w - 0.05;
      const canUp = up <= lim, canDn = dn >= -lim;
      if (!canUp && !canDn) return false;
      o = canUp && (!canDn || o >= sl) ? up : dn;
    }
    o = Math.max(-lim, Math.min(lim, o));
    if (Math.abs(o - sl) < w) return false;
    const shot: BoulderShot = { i: ++seq, t: r2(opt.t0), s, o: r2(o), r, v: r2(opt.v), a, f: opt.wobble ? r2(2.2 + ctx.rnd() * 1.4) : 0 };
    if (opt.bounce) {
      shot.h = r2(1.2 + ctx.rnd() * 1.0);
      shot.bf = r2((Math.PI * opt.v) / (4.5 + ctx.rnd() * 2));
    }
    shots.push(shot);
    rel.set(shot.i, new Float64Array(ids.length).fill(NaN));
    hitBy.set(shot.i, new Set());
    ctx.emit({ k: 'shot', b: shot });
    dirty = true;
    return true;
  };

  /** lateral coordinate (seen from side s) of an alive player, leading their motion a bit */
  const aimAt = (ctx: MinigameContext, s: number, id: number, lead: number): number | null => {
    const c = ctx.char(id);
    if (!c) return null;
    return latOf(s, c.px - ARENA_ORIGIN.x + c.vx * lead, c.pz - ARENA_ORIGIN.z + c.vz * lead);
  };
  const shuffled = <T>(ctx: MinigameContext, a: T[]) => {
    const r = [...a];
    for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(ctx.rnd() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
    return r;
  };
  /** n distinct lane offsets across the platform (spaced so lanes don't stack) */
  const lanes = (ctx: MinigameContext, n: number, r: number) => {
    const lim = H - (r > 1 ? 1.2 : 0.8), step = 2 * r + 0.9;
    const slots: number[] = [];
    for (let o = -lim; o <= lim + 1e-6; o += step) slots.push(o + (ctx.rnd() - 0.5) * 0.5);
    return shuffled(ctx, slots).slice(0, n);
  };

  const pickPattern = (ctx: MinigameContext, p: number, q: number): Pattern => {
    const pool: [Pattern, number][] = [['scatter', 1]];
    if (p > 0.12) pool.push(['aimed', 1]);
    if (p > 0.22) pool.push(['wall', 0.8]);
    if (p > 0.32) pool.push(['cross', 1.2]);
    if (p > 0.42) pool.push(['bounce', 0.9]);
    if (p > 0.55) pool.push(['bigwall', 0.8]);
    if (p > 0.7) pool.push(['storm', 1.6 + (q - p) * 6]);
    const opts = pool.filter(([k]) => k !== lastPattern || pool.length === 1);
    let sum = 0;
    for (const [, w] of opts) sum += w;
    let u = ctx.rnd() * sum;
    for (const [k, w] of opts) { u -= w; if (u <= 0) return k; }
    return opts[opts.length - 1][0];
  };

  const launchWave = (ctx: MinigameContext) => {
    wave++;
    const t = ctx.time;
    // p: 0 → 1 over the ramp; q keeps growing afterwards (overdrive for the last seconds)
    const q = Math.max(0, Math.min(1.45, (t - 1) / BOULDERS.ramp));
    const p = Math.min(1, q);
    const alive = ctx.alive();
    const nAlive = alive.length;
    const warn = lerp(BOULDERS.warn, BOULDERS.warnLate, p) - (q - p) * 0.15;
    const baseV = lerp(9, 21, q * 0.9 + p * 0.1);
    const count = Math.min(14, Math.round(2 + 8 * Math.pow(q, 1.1) + nAlive * 0.6 * p));
    const stag = Math.max(0.1, lerp(0.42, 0.14, q));
    const pat: Pattern = wave <= 2 ? 'scatter' : pickPattern(ctx, p, q);
    lastPattern = pat;
    pickSafe(ctx);
    const t0 = t + warn;
    let tEnd = t0;
    const vj = () => baseV * (0.92 + ctx.rnd() * 0.16);
    const fire = (s: number, o: number, opt: ShotOpts) => { if (addShot(ctx, s, o, opt)) tEnd = Math.max(tEnd, opt.t0); };
    const randSide = () => Math.floor(ctx.rnd() * 4);

    /** random volley: sides spread, some aimed, some small/wobbly */
    const scatter = (n: number, tStart: number) => {
      let tt = tStart;
      const sides = [0, 0, 0, 0];
      for (let j = 0; j < n; j++) {
        let s = randSide();
        if (sides[s] > j / 4) s = (s + 1 + Math.floor(ctx.rnd() * 3)) % 4;
        sides[s]++;
        const small = p > 0.08 && ctx.rnd() < 0.32;
        const wobble = !small && p > 0.25 && ctx.rnd() < 0.3;
        const target = nAlive && ctx.rnd() < 0.5 ? aimAt(ctx, s, alive[Math.floor(ctx.rnd() * nAlive)], 0.2) : null;
        const o = target !== null ? target + (ctx.rnd() - 0.5) * 1.4 : (ctx.rnd() * 2 - 1) * (H - 1.5);
        fire(s, o, { big: !small, wobble, v: vj() * (small ? 0.85 : 1), t0: tt });
        tt += stag * (0.7 + ctx.rnd() * 0.6);
      }
    };

    let label = '';
    switch (pat) {
      case 'scatter':
        scatter(count, t0);
        label = wave <= 2 ? 'Weich den Bahnen aus!' : 'Kugelhagel!';
        break;
      case 'aimed': {
        // one fast boulder at every player, then a few random ones
        let tt = t0;
        for (const id of shuffled(ctx, alive)) {
          const s = randSide();
          const o = aimAt(ctx, s, id, 0.35);
          if (o !== null) fire(s, o, { big: true, v: vj() * 1.1, t0: tt });
          tt += stag * 0.6;
        }
        scatter(Math.max(0, count - nAlive), tt + stag);
        label = 'Gezielt auf euch!';
        break;
      }
      case 'wall': {
        // a row of small boulders with a gap (and the gaps between them): jump or find the hole
        const s = randSide();
        const gapAt = (ctx.rnd() * 2 - 1) * (H - 3);
        const v = vj() * 0.82;
        for (let o = -(H - 0.8); o <= H - 0.8 + 1e-6; o += 1.9) if (Math.abs(o - gapAt) > 1.9) fire(s, o, { big: false, v, t0, fixed: true });
        if (p > 0.5) {
          // second wall from a perpendicular side right after
          const s2 = (s < 2 ? 2 : 0) + Math.floor(ctx.rnd() * 2);
          const g2 = (ctx.rnd() * 2 - 1) * (H - 3);
          for (let o = -(H - 0.8); o <= H - 0.8 + 1e-6; o += 1.9) if (Math.abs(o - g2) > 1.9) fire(s2, o, { big: false, v, t0: t0 + 0.55, fixed: true });
        }
        scatter(Math.max(0, Math.round(count * 0.3) - 1), t0 + 0.3);
        label = 'Mauer – springen oder Lücke finden!';
        break;
      }
      case 'cross': {
        // salvo from two sides (perpendicular) at the same moment
        const s1 = Math.floor(ctx.rnd() * 2), s2 = 2 + Math.floor(ctx.rnd() * 2);
        const n1 = Math.ceil(count / 2), n2 = count - n1;
        for (const o of lanes(ctx, n1, BOULDERS.bigR)) fire(s1, o, { big: ctx.rnd() > 0.2, v: vj(), t0, fixed: true });
        for (const o of lanes(ctx, n2, BOULDERS.bigR)) fire(s2, o, { big: ctx.rnd() > 0.2, v: vj(), t0: t0 + stag * 0.5, fixed: true });
        label = 'Kreuzfeuer!';
        break;
      }
      case 'bounce': {
        const n = Math.max(2, Math.round(count * 0.55));
        let tt = t0;
        for (let j = 0; j < n; j++) {
          const s = randSide();
          const target = nAlive ? aimAt(ctx, s, alive[j % nAlive], 0.3) : null;
          fire(s, target ?? (ctx.rnd() * 2 - 1) * (H - 2), { r: 0.85, bounce: true, v: vj() * 0.9, t0: tt });
          tt += stag;
        }
        scatter(count - n, tt);
        label = 'Springkugeln!';
        break;
      }
      case 'bigwall': {
        // big boulders shoulder to shoulder, one gap
        const s = randSide();
        const gapAt = (ctx.rnd() * 2 - 1) * (H - 3);
        const v = vj() * 0.85;
        for (let o = -(H - 1.2); o <= H - 1.2 + 1e-6; o += 2.7) if (Math.abs(o - gapAt) > 2.3) fire(s, o, { big: true, v, t0, fixed: true });
        // and something from the side while you look for the gap
        const s2 = (s < 2 ? 2 : 0) + Math.floor(ctx.rnd() * 2);
        for (const o of lanes(ctx, Math.max(1, Math.round(count * 0.3)), BOULDERS.smallR)) fire(s2, o, { big: false, v: vj(), t0: t0 + 0.4, fixed: true });
        label = 'Felswand – such die Lücke!';
        break;
      }
      case 'storm': {
        // crossfire + aimed + bouncers + wobblers, tightly staggered
        const s1 = randSide();
        const s2 = (s1 + 1 + Math.floor(ctx.rnd() * 3)) % 4;
        const n1 = Math.ceil(count * 0.35);
        for (const o of lanes(ctx, n1, BOULDERS.bigR)) fire(s1, o, { big: true, v: vj(), t0, fixed: true });
        for (const o of lanes(ctx, Math.ceil(count * 0.25), BOULDERS.bigR)) fire(s2, o, { big: ctx.rnd() < 0.6, wobble: ctx.rnd() < 0.4, v: vj(), t0: t0 + stag, fixed: true });
        let tt = t0 + stag * 2;
        for (const id of shuffled(ctx, alive)) {
          const s = randSide();
          const o = aimAt(ctx, s, id, 0.4);
          if (o !== null) fire(s, o, { r: ctx.rnd() < 0.5 ? 0.85 : BOULDERS.bigR, bounce: ctx.rnd() < 0.4, v: vj() * 1.05, t0: tt });
          tt += stag * 0.7;
        }
        label = 'Sturm!';
        break;
      }
    }
    nextWave = tEnd + Math.max(0.1, lerp(1.9, 0.2, q));
    ctx.setStatus(`Welle ${wave} · ${label}`);
    publish(ctx);
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      ids = [...ctx.players];
      shots = []; rel.clear(); hitBy.clear(); invuln.clear();
      wave = 0; nextWave = 1.0; lastPattern = 'scatter';
      ctx.setStatus('Achte auf die leuchtenden Bahnen!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      if (t >= nextWave) launchWave(ctx);
      for (let si = shots.length - 1; si >= 0; si--) {
        const b = shots[si];
        if (t > boulderEnd(b)) {
          shots.splice(si, 1); rel.delete(b.i); hitBy.delete(b.i);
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
