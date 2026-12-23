import { BTN_FIRE } from '@party/shared/input.ts';
import { eyeHeight } from '@party/shared/movement.ts';
import { gallery, GALLERY, KIND_GOLD, KIND_NORMAL, KIND_RED, targetRadius, targetX, targetY, targetZ, type TargetWire } from '@party/shared/minigames/gallery.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Schießbude: pop-up targets, first hit takes the points. */
export function createGallery(): MinigameServer {
  const active: TargetWire[] = [];
  const lastShot = new Map<number, number>();
  let nextId = 1;
  let nextSpawn = 0.4;
  let endspurt = false;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;

  const publish = (ctx: MinigameContext) => ctx.setState({ tg: active });

  const spawn = (ctx: MinigameContext) => {
    const t = ctx.time;
    const late = t > gallery.info.duration - 10;
    const k = ctx.rnd();
    const kind = k < (late ? 0.2 : 0.12) ? KIND_GOLD : k < (late ? 0.4 : 0.32) ? KIND_RED : KIND_NORMAL;
    const slideChance = kind === KIND_GOLD ? 0.55 : kind === KIND_RED ? 0.25 : 0.3;
    let amp = 0, freq = 0, phase = 0;
    if (ctx.rnd() < slideChance) {
      amp = 1.2 + ctx.rnd() * (kind === KIND_GOLD ? 1.8 : 1.3);
      freq = (kind === KIND_GOLD ? 1.3 : 0.8) + ctx.rnd() * 0.7;
      phase = ctx.rnd() * Math.PI * 2;
    }
    const life = kind === KIND_GOLD ? 1.6 + ctx.rnd() * 0.5 : 2.2 + ctx.rnd() * 0.9;
    // find a free spot: random row + x that does not overlap targets in the same row
    for (let tries = 0; tries < 10; tries++) {
      const row = Math.floor(ctx.rnd() * GALLERY.rowZ.length);
      const lim = GALLERY.halfField - amp - 0.8;
      const x0 = (ctx.rnd() * 2 - 1) * lim;
      const clash = active.some((o) => o[2] === row && Math.abs(o[3] - x0) < amp + o[4] + 2.4);
      if (clash) continue;
      active.push([nextId++, kind, row, r3(x0), r3(amp), r3(freq), r3(phase), r3(t), r3(t + life)]);
      ctx.emit({ k: 'up', w: active[active.length - 1] });
      return true;
    }
    return false;
  };

  /** ray vs. the target's disc (it faces the stand, i.e. the plane z = const) */
  const hitDist = (w: TargetWire, o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, t: number): number => {
    if (d.z <= 1e-4) return -1;
    const z = targetZ(w[2]);
    const s = (z - o.z) / d.z;
    if (s <= 0) return -1;
    const hx = o.x + d.x * s, hy = o.y + d.y * s;
    const ty = targetY(w[2]);
    const rr = targetRadius(w[1], w[2]) * 1.12; // a little generous
    // accept the current position and where clients most likely saw it (~100 ms ago)
    for (const back of [0, 0.1, 0.2]) {
      const tx = targetX(w, t - back);
      if ((hx - tx) ** 2 + (hy - ty) ** 2 <= rr * rr) return s;
    }
    return -1;
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      ctx.setStatus('Triff die Scheiben!');
      for (const id of ctx.players) ctx.setScore(id, 0);
      publish(ctx);
    },

    tick(ctx) {
      let changed = false;
      for (let i = active.length - 1; i >= 0; i--) {
        if (ctx.time >= active[i][8]) { active.splice(i, 1); changed = true; }
      }
      const n = Math.max(1, ctx.players.length);
      const late = ctx.time > gallery.info.duration - 10;
      if (late && !endspurt) { endspurt = true; ctx.setStatus('Endspurt! Mehr Gold!'); }
      const maxActive = Math.min(11, 4 + n) + (late ? 2 : 0);
      if (ctx.time >= nextSpawn) {
        if (active.length < maxActive && spawn(ctx)) changed = true;
        nextSpawn = ctx.time + Math.max(0.22, (0.62 - n * 0.035) * (late ? 0.7 : 1)) * (0.7 + ctx.rnd() * 0.6);
      }
      if (changed) publish(ctx);
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      const t = ctx.time;
      if (t - (lastShot.get(id) ?? -9) < GALLERY.fireCooldown - 0.02) return;
      lastShot.set(id, t);
      const c = ctx.char(id);
      if (!c) return;
      const cp = Math.cos(f.pitch);
      const d = { x: Math.sin(f.yaw) * cp, y: -Math.sin(f.pitch), z: Math.cos(f.yaw) * cp };
      const o = { x: c.px, y: c.py + eyeHeight(c), z: c.pz };
      let best = -1, bestS = Infinity;
      for (let i = 0; i < active.length; i++) {
        const w = active[i];
        if (t < w[7] + GALLERY.riseTime) continue;
        const s = hitDist(w, o, d, t);
        if (s >= 0 && s < bestS) { bestS = s; best = i; }
      }
      const len = best >= 0 ? bestS : 45;
      ctx.emit({ k: 's', id, o: [r3(o.x), r3(o.y), r3(o.z)], d: [r3(d.x), r3(d.y), r3(d.z)], l: Math.round(len * 10) / 10 });
      if (best < 0) return;
      const w = active[best];
      active.splice(best, 1);
      const pts = GALLERY.points[w[1]];
      ctx.addScore(id, pts);
      ctx.emit({ k: 'hit', tid: w[0], by: id, pts, x: r3(targetX(w, t)), y: r3(targetY(w[2])), z: r3(targetZ(w[2])) });
      publish(ctx);
    },
  };
}
