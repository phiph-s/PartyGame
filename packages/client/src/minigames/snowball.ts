import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3 } from '@babylonjs/core';
import { rayCapsule, type Vec3 } from '@party/shared/items.ts';
import { CAPSULE_RADIUS } from '@party/shared/movement.ts';
import { SNOW, snowPiles, snowPos, snowVelocity, type SnowThrow } from '@party/shared/minigames/snowball.ts';
import type { MgViewContext, MinigameView } from './types.ts';

/*
 * Schneeballschlacht view: pooled snowballs flying the same arc as on the server (from the throw
 * event), own throws predicted instantly and blended onto the server arc, snow puffs, a frosty
 * screen splat when you get hit, ammo + hits in the HUD.
 */

interface Ball {
  active: boolean;
  /** server ball id, 0 while only predicted */
  b: number;
  id: number;
  th: SnowThrow;
  mesh: Mesh;
  /** visual offset that decays to 0 (prediction -> server arc) */
  off: Vector3;
  prev: Vector3;
  /** locally hit something (hidden), still waiting for the server impact */
  done: boolean;
  doneAt: Vector3;
  /** play time when the record can be recycled */
  expire: number;
  spin: number;
}
interface Puff { mesh: Mesh; active: boolean; p: Vector3; v: Vector3; life: number; max: number; size: number }
interface Ev { k: string; b: number; id: number; o?: [number, number, number]; v?: [number, number, number]; t?: number; p?: [number, number, number]; h?: number; f?: number }

const BALLS = 48;
const PUFFS = 160;

export function createSnowballView(): MinigameView {
  const balls: Ball[] = [];
  const puffs: Puff[] = [];
  const mats: StandardMaterial[] = [];
  const statics: Mesh[] = [];
  /** my predicted balls waiting for their server id (oldest first) */
  const pending: Ball[] = [];
  let serverAmmo: Record<string, number> = {};
  /** visible snowballs per pile (index = pile) */
  const heaps: Mesh[][] = [];
  let localAmmo = SNOW.maxAmmo;
  let localUntil = -9;
  let lastFire = -9;
  let now = 0;
  let splatEl: HTMLDivElement | null = null;
  let splat = 0;
  const tmp = { x: 0, y: 0, z: 0 };
  const dirV = { x: 0, y: 0, z: 0 };

  const ammoOf = (ctx: MgViewContext) => {
    const s = serverAmmo[String(ctx.myId)] ?? SNOW.maxAmmo;
    return now < localUntil ? Math.min(s, localAmmo) : s;
  };

  const puff = (p: Vec3, n: number, strength = 1) => {
    for (let i = 0; i < n; i++) {
      const pf = puffs.find((x) => !x.active);
      if (!pf) return;
      pf.active = true;
      pf.p.set(p.x, p.y, p.z);
      const a = Math.random() * Math.PI * 2, s = (1.2 + Math.random() * 2.6) * strength;
      pf.v.set(Math.cos(a) * s, 1 + Math.random() * 2.8 * strength, Math.sin(a) * s);
      pf.life = pf.max = 0.45 + Math.random() * 0.45;
      pf.size = (0.08 + Math.random() * 0.12) * (0.8 + strength * 0.3);
      pf.mesh.position.copyFrom(pf.p);
      pf.mesh.scaling.setAll(pf.size);
      pf.mesh.setEnabled(true);
    }
  };

  const spawnBall = (b: number, id: number, th: SnowThrow): Ball | null => {
    const ball = balls.find((x) => !x.active) ?? null;
    if (!ball) return null;
    ball.active = true; ball.b = b; ball.id = id; ball.th = th;
    ball.off.set(0, 0, 0);
    ball.done = false;
    ball.expire = th.t + SNOW.life + 0.5;
    ball.spin = (Math.random() - 0.5) * 20;
    snowPos(th, Math.max(0, now - th.t), tmp);
    ball.prev.set(tmp.x, tmp.y, tmp.z);
    ball.mesh.position.copyFrom(ball.prev);
    ball.mesh.setEnabled(true);
    return ball;
  };

  const release = (ball: Ball) => {
    ball.active = false;
    ball.mesh.setEnabled(false);
    const i = pending.indexOf(ball);
    if (i >= 0) pending.splice(i, 1);
  };

  const hitFx = (ctx: MgViewContext, victim: number, by: number, p: Vec3, noPoint: boolean) => {
    if (victim === ctx.myId) {
      splat = 1;
      ctx.audio.play('damage', { gain: 0.5, pitch: 1.5 });
    } else {
      ctx.figure(victim)?.hit(0.8);
    }
    ctx.audio.play('land', { at: p, gain: 0.8, pitch: 1.4 });
    if (by === ctx.myId && !noPoint) {
      ctx.audio.play('hitMarker', { gain: 0.9 });
      ctx.hitmarker();
      ctx.audio.play('coin', { gain: 0.45, pitch: 1.2 });
    }
  };

  return {
    mount(ctx) {
      const s = ctx.scene;
      const snowMat = new StandardMaterial('snowBall', s);
      snowMat.diffuseColor = new Color3(0.97, 0.99, 1);
      snowMat.emissiveColor = new Color3(0.35, 0.4, 0.48);
      snowMat.specularColor = new Color3(0.25, 0.25, 0.3);
      const puffMat = new StandardMaterial('snowPuff', s);
      puffMat.diffuseColor = new Color3(1, 1, 1);
      puffMat.emissiveColor = new Color3(0.55, 0.62, 0.7);
      puffMat.specularColor = Color3.Black();
      mats.push(snowMat, puffMat);
      const master = MeshBuilder.CreateIcoSphere('snowBallM', { radius: SNOW.ballRadius * 1.4, subdivisions: 1, flat: true }, s);
      master.material = snowMat;
      master.isPickable = false;
      master.setEnabled(false);
      statics.push(master);
      for (let i = 0; i < BALLS; i++) {
        const mesh = master.clone('snowBall' + i)!;
        mesh.setEnabled(false);
        ctx.shadow.addShadowCaster(mesh, false);
        balls.push({ active: false, b: 0, id: -1, th: { o: [0, 0, 0], v: [0, 0, 0], t: 0 }, mesh, off: new Vector3(), prev: new Vector3(), done: false, doneAt: new Vector3(), expire: 0, spin: 0 });
      }
      const pm = MeshBuilder.CreateIcoSphere('snowPuffM', { radius: 1, subdivisions: 1, flat: true }, s);
      pm.material = puffMat;
      pm.isPickable = false;
      pm.setEnabled(false);
      statics.push(pm);
      for (let i = 0; i < PUFFS; i++) {
        const mesh = pm.clone('snowPuff' + i)!;
        mesh.setEnabled(false);
        puffs.push({ mesh, active: false, p: new Vector3(), v: new Vector3(), life: 0, max: 1, size: 0.1 });
      }
      // heaps of ready snowballs on every pile
      for (const p of snowPiles(ctx.arena)) {
        const heap: [number, number, number][] = [[0, 0, 0], [0.34, 0, 0.1], [-0.3, 0, 0.18], [0.05, 0, -0.33], [0.12, 0.26, 0.05], [-0.14, 0.24, -0.1]];
        const balls: Mesh[] = [];
        for (const [dx, dy, dz] of heap) {
          const m = master.clone('snowHeap')!;
          m.setEnabled(true);
          m.scaling.setAll(1.25);
          m.position.set(p.x + dx, SNOW.floorTop + 0.62 + dy, p.z + dz);
          m.freezeWorldMatrix();
          statics.push(m);
          balls.push(m);
        }
        heaps.push(balls);
      }
      // frosty screen splat when you get hit
      if (typeof document !== 'undefined') {
        splatEl = document.createElement('div');
        splatEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:5;opacity:0;transition:none;' +
          'background:radial-gradient(circle at 38% 46%, rgba(255,255,255,0.95) 0 9%, rgba(240,248,255,0.75) 14%, transparent 26%),' +
          'radial-gradient(circle at 60% 58%, rgba(255,255,255,0.9) 0 6%, transparent 15%),' +
          'radial-gradient(circle at 52% 36%, rgba(255,255,255,0.85) 0 4%, transparent 10%),' +
          'radial-gradient(ellipse at center, transparent 45%, rgba(200,230,255,0.55) 100%);';
        document.body.appendChild(splatEl);
      }
    },

    state(_ctx, st) {
      const s = st as { a: Record<string, number>; p?: number[] };
      serverAmmo = s.a ?? {};
      // pile heaps show how much snow is left (one visible ball per unit)
      s.p?.forEach((left, i) => heaps[i]?.forEach((m, k) => m.setEnabled(k < left)));
    },

    event(ctx, e) {
      const ev = e as Ev;
      if (ev.k === 't' && ev.o && ev.v && typeof ev.t === 'number') {
        const th: SnowThrow = { o: ev.o, v: ev.v, t: ev.t };
        if (ev.id === ctx.myId) {
          // match with the oldest predicted throw: switch to the server arc, blend the difference away
          while (pending.length && (!pending[0].active || now - pending[0].th.t > 1.2)) pending.shift();
          const pb = pending.shift();
          if (pb) {
            const pred = snowPos(pb.th, Math.max(0, now - pb.th.t), { x: 0, y: 0, z: 0 });
            const srv = snowPos(th, Math.max(0, now - th.t), tmp);
            pb.b = ev.b;
            pb.th = th;
            pb.expire = th.t + SNOW.life + 0.5;
            if (!pb.done) pb.off.set(pred.x - srv.x, pred.y - srv.y, pred.z - srv.z);
            return;
          }
        } else {
          ctx.audio.play('diceThrow', { at: { x: ev.o[0], y: ev.o[1], z: ev.o[2] }, gain: 0.5, pitch: 1.3 });
        }
        spawnBall(ev.b, ev.id, th);
      } else if (ev.k === 'i' && ev.p) {
        const p = { x: ev.p[0], y: ev.p[1], z: ev.p[2] };
        const ball = balls.find((x) => x.active && x.b === ev.b);
        const victim = ev.h ?? -1;
        const expired = ev.f === 2;
        if (ball) {
          if (!ball.done) { if (!expired) puff(p, victim >= 0 ? 14 : 9, victim >= 0 ? 1.3 : 1); }
          else if (!expired && Vector3.Distance(ball.doneAt, new Vector3(p.x, p.y, p.z)) > 1.2) puff(p, 9);
          release(ball);
        } else if (!expired) puff(p, 9);
        if (victim >= 0) hitFx(ctx, victim, ev.id, p, ev.f === 1);
        else if (!expired) ctx.audio.play('stepSand', { at: p, gain: 0.7, pitch: 1.3 });
      } else if (ev.k === 'respawn' && ev.id === ctx.myId) {
        ctx.audio.play('death', { gain: 0.4, pitch: 1.4 });
      }
    },

    update(ctx, dt) {
      now = ctx.playTime();
      const ids = ctx.meta().participants;
      const out = ctx.meta().out;
      const decay = Math.exp(-dt * 9);
      for (const ball of balls) {
        if (!ball.active) continue;
        if (now > ball.expire) { release(ball); continue; }
        if (ball.done) continue;
        const age = Math.max(0, now - ball.th.t);
        snowPos(ball.th, Math.min(age, SNOW.life), tmp);
        ball.off.scaleInPlace(decay);
        const x = tmp.x + ball.off.x, y = tmp.y + ball.off.y, z = tmp.z + ball.off.z;
        // local collision (prediction only, the server decides): world, then players
        dirV.x = x - ball.prev.x; dirV.y = y - ball.prev.y; dirV.z = z - ball.prev.z;
        const len = Math.hypot(dirV.x, dirV.y, dirV.z);
        if (len > 1e-5) {
          dirV.x /= len; dirV.y /= len; dirV.z /= len;
          const o = { x: ball.prev.x, y: ball.prev.y, z: ball.prev.z };
          const hit = ctx.effects.rayHit(o, dirV, len + SNOW.ballRadius);
          let best = hit ? Math.hypot(hit.point.x - o.x, hit.point.y - o.y, hit.point.z - o.z) : Infinity;
          let body = false;
          for (const pid of ids) {
            if (pid === ball.id || out.includes(pid)) continue;
            const pp = ctx.posOf(pid);
            if (!pp) continue;
            const s = rayCapsule(o, dirV, pp, CAPSULE_RADIUS + SNOW.ballRadius);
            if (s >= 0 && s <= len && s < best) { best = s; body = true; }
          }
          if (best <= len + SNOW.ballRadius && (body || hit)) {
            const hp = { x: o.x + dirV.x * best, y: o.y + dirV.y * best, z: o.z + dirV.z * best };
            ball.done = true;
            ball.doneAt.set(hp.x, hp.y, hp.z);
            ball.mesh.setEnabled(false);
            ball.expire = Math.min(ball.expire, now + 1);
            puff(hp, body ? 12 : 8, body ? 1.2 : 1);
            continue;
          }
        }
        ball.prev.set(x, y, z);
        ball.mesh.position.set(x, y, z);
        ball.mesh.rotation.x += ball.spin * dt;
        ball.mesh.rotation.z += ball.spin * 0.7 * dt;
      }
      for (const pf of puffs) {
        if (!pf.active) continue;
        pf.life -= dt;
        if (pf.life <= 0) { pf.active = false; pf.mesh.setEnabled(false); continue; }
        pf.v.y -= 7 * dt;
        pf.v.scaleInPlace(Math.exp(-dt * 2.2));
        pf.p.addInPlace(pf.v.scale(dt));
        if (pf.p.y < SNOW.floorTop + 0.03) { pf.p.y = SNOW.floorTop + 0.03; pf.v.y = 0; pf.v.x *= 0.8; pf.v.z *= 0.8; }
        pf.mesh.position.copyFrom(pf.p);
        const k = pf.life / pf.max;
        pf.mesh.scaling.setAll(pf.size * (0.4 + k * 0.8));
      }
      if (splatEl) {
        splat = Math.max(0, splat - dt * 0.9);
        splatEl.style.opacity = String(Math.min(1, splat * 1.4));
      }
    },

    action(ctx, a) {
      if (a !== 'fire') return;
      const t = ctx.playTime();
      if (t < 0 || ctx.meta().out.includes(ctx.myId)) return;
      if (t - lastFire < SNOW.cooldown) return;
      const am = ammoOf(ctx);
      if (am <= 0) { ctx.audio.play('click', { gain: 0.5, pitch: 0.7 }); return; }
      lastFire = t;
      localAmmo = am - 1;
      localUntil = t + 0.6;
      const { pos, dir } = ctx.eye();
      const yaw = Math.atan2(dir.x, dir.z), pitch = -Math.asin(Math.max(-1, Math.min(1, dir.y)));
      const v = snowVelocity(yaw, pitch);
      // start slightly right/below the eye, like a throwing hand
      const rx = dir.z, rz = -dir.x, rl = Math.hypot(rx, rz) || 1;
      const o: [number, number, number] = [pos.x + rx / rl * 0.22 + dir.x * 0.35, pos.y - 0.18 + dir.y * 0.35, pos.z + rz / rl * 0.22 + dir.z * 0.35];
      now = t;
      const ball = spawnBall(0, ctx.myId, { o, v, t });
      if (ball) pending.push(ball);
      ctx.audio.play('diceThrow', { gain: 0.8, pitch: 1.2 + Math.random() * 0.15 });
    },

    hud(ctx) {
      if (ctx.meta().out.includes(ctx.myId)) return 'Du schaust zu';
      const am = ammoOf(ctx);
      const balls = '❄️'.repeat(am) + '▫️'.repeat(Math.max(0, SNOW.maxAmmo - am));
      const sc = ctx.meta().scores;
      const mine = sc[ctx.myId] ?? 0;
      const ids = ctx.meta().participants;
      const rank = 1 + ids.filter((id) => (sc[id] ?? 0) > mine).length;
      const empty = am === 0 ? ' · Hol Schnee am Haufen!' : '';
      return `${balls} · ${mine} Treffer${ids.length > 1 ? ` · Platz ${rank}/${ids.length}` : ''}${empty}`;
    },

    dispose(ctx) {
      for (const b of balls) { ctx.shadow.removeShadowCaster(b.mesh, false); b.mesh.dispose(); }
      for (const p of puffs) p.mesh.dispose();
      for (const m of statics) m.dispose();
      for (const m of mats) m.dispose();
      splatEl?.remove();
      splatEl = null;
      balls.length = 0; puffs.length = 0; statics.length = 0; mats.length = 0; pending.length = 0;
    },
  };
}
