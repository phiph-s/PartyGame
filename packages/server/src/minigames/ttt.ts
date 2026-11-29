import type { Vec3 } from '@party/shared/items.ts';
import { stdWeapon, W_RIFLE, W_SHOTGUN } from '@party/shared/minigames/guns.ts';
import { TTT, ttt, tttTraitors, type TttRole } from '@party/shared/minigames/ttt.ts';
import { Guns } from './guns.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Verräter (TTT) on top of the shared gun rules (./guns.ts, secret mode: nobody learns who shot whom).
 * - prep phase (TTT.prep s): no shooting; then secret roles: tttTraitors(n) traitors, the rest innocent,
 *   from TTT.detectiveFrom players one innocent is the public detective (more HP)
 * - roles go ONLY through ctx.emitTo(id, { k:'role', r, m:[fellow traitors] }) (re-sent on the view's
 *   { role: 1 } request, e.g. after a reload). Public state/events never carry a hidden role.
 * - no respawn, friendly fire: a killed player is eliminated (spectator) and leaves a body at the death
 *   spot; a living player within TTT.findDist identifies it -> its role becomes public
 * - innocents win when all traitors are dead or the time runs out; traitors win when all others are dead
 * - ranking: winning side first (alive before dead), then the losing side (alive before dead)
 *
 * Public state: { ...Guns.state (hp, w, d, p), ph: prep end, det: detective id | -1, n: alive,
 *                 b: {id:[x,y,z]} bodies, rv: {id:role} found bodies (all roles after the end), win?: 'T'|'I' }
 * Events: guns.ts events (secret mode) + { k:'det', id } · { k:'found', id, r, by } · { k:'end', win, roles }
 * Private: { k:'role', r, m }
 */
export function createTtt(): MinigameServer {
  let guns: Guns | null = null;
  const role = new Map<number, TttRole>();
  const dead = new Set<number>();
  const diedAt = new Map<number, number>();
  const bodies = new Map<number, Vec3>();
  const revealed = new Map<number, TttRole>();
  let rolesOut = false;
  let over = false;
  let win: 'T' | 'I' | '' = '';
  let det = -1;
  let nT = 0, nN = 0;
  let dirty = true;
  let lastStatus = '';
  const r2 = (v: number) => Math.round(v * 100) / 100;

  const aliveIds = (ctx: MinigameContext) => ctx.players.filter((id) => !dead.has(id) && !ctx.isOut(id));

  const status = (ctx: MinigameContext) => {
    const s = over ? (win === 'T' ? 'Die Verräter gewinnen!' : 'Die Unschuldigen gewinnen!')
      : !rolesOut ? `Vorbereitung · ${Math.max(1, Math.ceil(TTT.prep - ctx.time))}`
      : `Noch ${aliveIds(ctx).length} am Leben`;
    if (s !== lastStatus) { lastStatus = s; ctx.setStatus(s); }
  };

  const publish = (ctx: MinigameContext) => {
    if (!dirty && !guns?.dirty) return;
    dirty = false;
    if (guns) guns.dirty = false;
    const b: Record<number, number[]> = {};
    for (const [id, p] of bodies) b[id] = [r2(p.x), r2(p.y), r2(p.z)];
    const rv: Record<number, TttRole> = {};
    for (const [id, r] of revealed) rv[id] = r;
    ctx.setState({
      ...(guns?.state(ctx) ?? {}), ph: TTT.prep, det, n: aliveIds(ctx).length, b, rv, ...(over ? { win } : {}),
    });
  };

  const sendRole = (ctx: MinigameContext, id: number) => {
    const r = role.get(id);
    if (!r) return;
    const m = r === 'T' ? ctx.players.filter((o) => o !== id && role.get(o) === 'T') : [];
    ctx.emitTo(id, { k: 'role', r, m });
  };

  const assignRoles = (ctx: MinigameContext) => {
    rolesOut = true;
    const ids = [...ctx.players];
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(ctx.rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    nT = tttTraitors(ids.length);
    nN = ids.length - nT;
    ids.forEach((id, i) => role.set(id, i < nT ? 'T' : 'I'));
    if (ids.length >= TTT.detectiveFrom) {
      det = ids[nT];
      role.set(det, 'D');
      const s = guns?.ps.get(det);
      if (s) { s.max = TTT.detectiveHp; s.hp = TTT.detectiveHp; }
      ctx.emit({ k: 'det', id: det });
    }
    for (const id of ctx.players) sendRole(ctx, id);
    dirty = true;
  };

  const finish = (ctx: MinigameContext, w: 'T' | 'I') => {
    if (over) return;
    over = true;
    win = w;
    const roles: Record<number, TttRole> = {};
    for (const [id, r] of role) { roles[id] = r; revealed.set(id, r); }
    ctx.emit({ k: 'end', win: w, roles });
    guns?.unfreezeAll(ctx);
    dirty = true;
    status(ctx);
  };

  const checkWin = (ctx: MinigameContext) => {
    if (!rolesOut || over || !nT || !nN) return;
    const alive = aliveIds(ctx);
    const aliveT = alive.filter((id) => role.get(id) === 'T').length;
    if (aliveT === 0) finish(ctx, 'I');
    else if (aliveT === alive.length) finish(ctx, 'T');
  };

  const markDead = (ctx: MinigameContext, id: number) => {
    if (dead.has(id)) return;
    dead.add(id);
    diedAt.set(id, ctx.time);
    const s = guns?.ps.get(id);
    if (s) { s.gone = true; s.hp = 0; guns!.dirty = true; }
    dirty = true;
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      role.clear(); dead.clear(); diedAt.clear(); bodies.clear(); revealed.clear();
      rolesOut = false; over = false; win = ''; det = -1; nT = nN = 0; dirty = true; lastStatus = '';
      guns = new Guns({
        weapon: stdWeapon,
        loadout: [W_RIFLE, W_SHOTGUN],
        respawn: null,
        protect: 0,
        duration: ttt.info.duration,
        secret: true,
        canFire: () => rolesOut && !over,
        onKill: (c, victim, _by, _head, _w, at) => {
          markDead(c, victim);
          bodies.set(victim, at);
          c.eliminate(victim);
          status(c);
          checkWin(c);
        },
      });
      guns.start(ctx, () => TTT.hp);
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      guns?.tick(ctx);
      if (!rolesOut && t >= TTT.prep) assignRoles(ctx);
      // disconnected / otherwise out players count as dead (no body)
      for (const id of ctx.players) if (ctx.isOut(id) && !dead.has(id)) { markDead(ctx, id); checkWin(ctx); }
      // bodies get identified by living players walking up to them
      if (rolesOut && !over) {
        for (const [id, p] of bodies) {
          if (revealed.has(id) || t - (diedAt.get(id) ?? 0) < 1) continue;
          for (const o of aliveIds(ctx)) {
            const c = ctx.char(o);
            if (!c || Math.hypot(c.px - p.x, c.pz - p.z) > TTT.findDist || Math.abs(c.py - p.y) > 1.6) continue;
            const r = role.get(id) ?? 'I';
            revealed.set(id, r);
            ctx.emit({ k: 'found', id, r, by: o });
            dirty = true;
            break;
          }
        }
      }
      if (!over && t >= ttt.info.duration - 0.05) finish(ctx, 'I');
      status(ctx);
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      guns?.input(ctx, id, f, prev);
    },

    message(ctx, id, d) {
      if (d && typeof d === 'object' && (d as { role?: unknown }).role === 1) { sendRole(ctx, id); return; }
      guns?.message(ctx, id, d);
    },

    fell(ctx, id) {
      // shouldn't happen (fence): falling off = dead, but no body
      markDead(ctx, id);
      checkWin(ctx);
      return null;
    },

    done() {
      return over;
    },

    ranking(ctx) {
      if (!rolesOut || !win) return [[...ctx.players]];
      const winners = (id: number) => (win === 'T') === (role.get(id) === 'T');
      const alive = (id: number) => !dead.has(id) && !ctx.isOut(id);
      const groups = [
        ctx.players.filter((id) => winners(id) && alive(id)),
        ctx.players.filter((id) => winners(id) && !alive(id)),
        ctx.players.filter((id) => !winners(id) && alive(id)),
        ctx.players.filter((id) => !winners(id) && !alive(id)),
      ];
      return groups.filter((g) => g.length);
    },
  };
}
