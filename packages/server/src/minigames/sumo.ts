import { BTN_ALT, BTN_FIRE } from '@party/shared/input.ts';
import { SUMO } from '@party/shared/minigames/sumo.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/** Sumo-Ring: punch (cone) and dash others off a shrinking ring. Last one standing wins. */
export function createSumo(): MinigameServer {
  /** planned drops: segment index -> drop time */
  const drops: { i: number; at: number }[] = [];
  const warned = new Set<number>();
  const lastPunch = new Map<number, number>();
  const lastDash = new Map<number, number>();
  /** dash active until (time) */
  const dashing = new Map<number, number>();
  /** victim -> { by, at } for credit when they fall */
  const lastHitBy = new Map<number, { by: number; at: number }>();
  let nextDrop = 0;

  const publish = (ctx: MinigameContext) => {
    // the client wobbles the visible twin (id + 1)
    ctx.setState({ warn: [...warned].filter((i) => ctx.isObjectOn(i)).map((i) => i + 1) });
  };

  const hit = (ctx: MinigameContext, by: number, id: number, dx: number, dz: number, push: number, up: number, stun: number, kind: string) => {
    const c = ctx.char(id);
    if (!c) return;
    const l = Math.hypot(dx, dz) || 1;
    ctx.knockback(id, (dx / l) * push, up, (dz / l) * push, stun);
    lastHitBy.set(id, { by, at: ctx.time });
    ctx.addScore(by, 1);
    ctx.emit({ k: 'hit', id, by, kind, x: c.px, y: c.py, z: c.pz, dx: dx / l, dz: dz / l });
  };

  return {
    rankingMode: 'survival',

    start(ctx) {
      // drop plan: every ring in a random (seeded) order, spread over its window
      for (let r = SUMO.radii.length - 1; r >= 1; r--) {
        const segs = ctx.arena.objects.map((o, i) => (o.tag === 'seg:' + r ? i : -1)).filter((i) => i >= 0);
        for (let k = segs.length - 1; k > 0; k--) {
          const j = Math.floor(ctx.rnd() * (k + 1));
          [segs[k], segs[j]] = [segs[j], segs[k]];
        }
        const from = SUMO.dropFrom[r], to = SUMO.dropTo[r];
        segs.forEach((i, k) => drops.push({ i, at: from + ((to - from) * k) / Math.max(1, segs.length - 1) }));
      }
      drops.sort((a, b) => a.at - b.at);
      ctx.setStatus('Schubs sie raus!');
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      let changed = false;
      while (nextDrop < drops.length && drops[nextDrop].at - SUMO.warn <= t) {
        const d = drops[nextDrop];
        if (!warned.has(d.i)) { warned.add(d.i); changed = true; }
        if (d.at > t) break;
        ctx.setObject(d.i, false);
        ctx.setObject(d.i + 1, false);
        ctx.emit({ k: 'drop', i: d.i + 1 });
        nextDrop++;
        changed = true;
      }
      // the next warnings (all segments whose warning window started)
      for (let k = nextDrop; k < drops.length && drops[k].at - SUMO.warn <= t; k++) {
        if (!warned.has(drops[k].i)) { warned.add(drops[k].i); changed = true; }
      }
      if (changed) publish(ctx);

      const r3 = SUMO.dropFrom[3], r2 = SUMO.dropFrom[2], r1 = SUMO.dropFrom[1];
      if (t >= SUMO.dropTo[1]) ctx.setStatus('Nur noch die Mitte!');
      else if (t >= r1) ctx.setStatus('Der innere Ring fällt!');
      else if (t >= r2) ctx.setStatus('Der Ring wird kleiner!');
      else if (t >= r3) ctx.setStatus('Der Rand bröckelt!');

      // dash body checks
      for (const [id, until] of dashing) {
        if (t > until || ctx.isOut(id)) { dashing.delete(id); continue; }
        const c = ctx.char(id);
        if (!c) continue;
        for (const o of ctx.alive()) {
          if (o === id) continue;
          const v = ctx.char(o);
          if (!v || Math.abs(v.py - c.py) > 1.4) continue;
          const dx = v.px - c.px, dz = v.pz - c.pz;
          if (dx * dx + dz * dz > 1.1 * 1.1) continue;
          const sp = Math.hypot(c.vx, c.vz) || 1;
          hit(ctx, id, o, dx + (c.vx / sp) * 0.8, dz + (c.vz / sp) * 0.8, SUMO.dash.push, SUMO.dash.up, 0.45, 'dash');
          dashing.delete(id);
          break;
        }
      }
    },

    input(ctx, id, f, prev) {
      const c = ctx.char(id);
      if (!c) return;
      const t = ctx.time;
      const edge = (b: number) => (f.buttons & b) !== 0 && (!prev || (prev.buttons & b) === 0);
      const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
      if (edge(BTN_FIRE) && t - (lastPunch.get(id) ?? -9) >= SUMO.punch.cooldown) {
        lastPunch.set(id, t);
        ctx.emit({ k: 'punch', id });
        const P = SUMO.punch;
        for (const o of ctx.alive()) {
          if (o === id) continue;
          const v = ctx.char(o);
          if (!v || Math.abs(v.py - c.py) > 1.5) continue;
          const dx = v.px - c.px, dz = v.pz - c.pz;
          const d = Math.hypot(dx, dz);
          if (d > P.range) continue;
          // very close counts regardless of angle (they're inside you)
          if (d > 0.5 && (dx * fx + dz * fz) / d < P.cosHalf) continue;
          // push mostly away from the puncher, a bit along the look direction
          hit(ctx, id, o, dx / (d || 1) + fx * 0.6, dz / (d || 1) + fz * 0.6, P.push, P.up, P.stun, 'punch');
        }
      }
      if (edge(BTN_ALT) && t - (lastDash.get(id) ?? -9) >= SUMO.dash.cooldown && c.kb <= 0) {
        lastDash.set(id, t);
        dashing.set(id, t + SUMO.dash.time);
        // knockback on yourself: forward burst, little control for a moment
        const D = SUMO.dash;
        ctx.knockback(id, fx * D.speed - c.vx, 1.5, fz * D.speed - c.vz, 0.22);
        ctx.emit({ k: 'dash', id });
      }
    },

    fell(ctx, id) {
      // credit the last hitter for a knock-out
      const h = lastHitBy.get(id);
      if (h && ctx.time - h.at < 4 && !ctx.isOut(h.by)) {
        ctx.addScore(h.by, 3);
        ctx.emit({ k: 'ko', id, by: h.by });
      }
      return null;
    },
  };
}
