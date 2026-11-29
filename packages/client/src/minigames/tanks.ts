import { Color3, Mesh, MeshBuilder, StandardMaterial, type Scene } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { castWalls, newTravel, TANKS, tankWalls, travel, travelFrom, type TankBullet, type TankWall, type WallHit } from '@party/shared/minigames/tanks.ts';
import { settings } from '../input.ts';
import { Boom } from './coinrain.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

interface TState { b: number[][]; m: number[][]; l: Record<number, number>; sp: Record<number, number> }
interface BSlot { b: TankBullet | null; body: Mesh; ring: Mesh; trail: Mesh; dead: boolean }
interface MSlot { i: number; o: number; t: number; base: Mesh; lamp: Mesh; ring: Mesh }
interface Puff { mesh: Mesh; mat: StandardMaterial; t: number; size: number }

const BULLET_Y = TANKS.floorY + 0.72;
/** world units the cursor moves per radian of look input (mouse 0.003 rad/px -> ~0.024 u/px, about a desktop cursor) */
const CURSOR_GAIN = 8;
/** closer than this to the tank the cursor gives no reliable direction: keep the last aim */
const CURSOR_DEAD = 0.9;

/**
 * Panzerduell view: fixed top-down room camera, pooled bullets (flown locally with the shared
 * `travel`, re-synced from every state/bounce), short glowing trails, an aim line with the first
 * bounce for your own tank, mines with blinking lamps, shield rings for spawn protection.
 * Split-screen ready: bullets / mines / puffs / shields are shared; every local player (SeatView) has
 * its own virtual cursor (aimYaw), room camera drifting towards its tank, aim line + reticle (only in
 * its own view), HUD line and hit feedback.
 */
export function createTanksView(): MinigameView {
  const mats: StandardMaterial[] = [];
  const meshes: Mesh[] = [];
  const bslots: BSlot[] = [];
  const mslots: MSlot[] = [];
  const puffs: Puff[] = [];
  const shields: Mesh[] = [];
  const trailMats = new Map<number, StandardMaterial>();
  const lampMats = new Map<number, StandardMaterial>();
  let walls: TankWall[] = [];
  let corks = new Set<number>();
  let off = new Set<number>();
  let boom: Boom | null = null;
  /** debug (?free, no pointer lock in headless tests): fake mouse pixels for a seat's cursor */
  const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('free');
  const nudges = new Map<number, (x: number, y: number) => void>();
  const cursors = new Map<number, () => { x: number; z: number; yaw: number }>();
  if (debug) Object.assign(window, { tkNudge: (x: number, y: number, seat = 0) => nudges.get(seat)?.(x, y), tkCursor: (seat = 0) => cursors.get(seat)?.() });
  let st: TState = { b: [], m: [], l: {}, sp: {} };
  let puffNext = 0, clock = 0;
  /** popped since the last state (a late event must not bring them back) */
  const popped = new Set<number>();
  const tr = newTravel();
  const hit: WallHit = { t: 0, nx: 0, nz: 0, wall: -1 };
  const isOff = (i: number) => off.has(i);
  const corkOf = (i: number) => corks.has(i);

  const unlit = (scene: Scene, c: Color3, alpha = 1) => {
    const m = new StandardMaterial('tkMat', scene);
    m.diffuseColor = Color3.Black();
    m.specularColor = Color3.Black();
    m.emissiveColor = c;
    m.disableLighting = true;
    m.alpha = alpha;
    mats.push(m);
    return m;
  };
  const colorMat = (map: Map<number, StandardMaterial>, ctx: MgViewContext, id: number, k: number, alpha: number) => {
    let m = map.get(id);
    if (!m) {
      const c = Color3.FromHexString(ctx.color(id));
      m = unlit(ctx.scene, Color3.Lerp(c, Color3.White(), k), alpha);
      map.set(id, m);
    }
    return m;
  };

  const puff = (x: number, z: number, size: number, c: Color3) => {
    const p = puffs[puffNext];
    puffNext = (puffNext + 1) % puffs.length;
    p.t = 0; p.size = size;
    p.mat.emissiveColor.copyFrom(c);
    p.mesh.position.set(x, BULLET_Y, z);
    p.mesh.setEnabled(true);
  };

  const upsert = (ctx: MgViewContext, w: number[]) => {
    let s = bslots.find((q) => q.b && q.b.i === w[0]);
    if (s) { if (w[7] >= s.b!.t) { set(s.b!, w); s.dead = false; } return; }
    if (popped.has(w[0])) return;
    s = bslots.find((q) => !q.b);
    if (!s) return;
    s.b = { i: 0, o: 0, x: 0, z: 0, dx: 0, dz: 1, n: 0, t: 0 };
    set(s.b, w);
    s.dead = false;
    s.ring.material = colorMat(lampMats, ctx, s.b.o, 0.1, 1);
    s.trail.material = colorMat(trailMats, ctx, s.b.o, 0, 0.8);
    s.body.setEnabled(true); s.trail.setEnabled(true);
  };

  const applyState = (ctx: MgViewContext) => {
    // bullets: the state is the full list -> free the ones it doesn't have, add/re-sync the rest
    const ids = new Set(st.b.map((w) => w[0]));
    for (const s of bslots) if (s.b && !ids.has(s.b.i)) free(s);
    for (const w of st.b) upsert(ctx, w);
    popped.clear();
    // mines
    const ms = new Map<number, number[]>();
    for (const w of st.m) ms.set(w[0], w);
    for (const m of mslots) {
      if (m.i && !ms.has(m.i)) { m.i = 0; m.base.setEnabled(false); m.ring.setEnabled(false); }
      else if (m.i) ms.delete(m.i);
    }
    for (const w of ms.values()) {
      const m = mslots.find((q) => !q.i);
      if (!m) break;
      m.i = w[0]; m.o = w[1]; m.t = w[4];
      m.base.position.set(w[2], TANKS.floorY + 0.06, w[3]);
      m.lamp.material = colorMat(lampMats, ctx, m.o, 0.55, 1);
      m.ring.position.set(w[2], TANKS.floorY + 0.03, w[3]);
      m.base.setEnabled(true);
    }
  };
  const clampX = (x: number) => Math.max(ARENA_ORIGIN.x - TANKS.hx + 0.3, Math.min(ARENA_ORIGIN.x + TANKS.hx - 0.3, x));
  const clampZ = (z: number) => Math.max(ARENA_ORIGIN.z - TANKS.hz + 0.3, Math.min(ARENA_ORIGIN.z + TANKS.hz - 0.3, z));
  const set = (b: TankBullet, w: number[]) => {
    b.i = w[0]; b.o = w[1]; b.x = w[2]; b.z = w[3]; b.dx = w[4]; b.dz = w[5]; b.n = w[6]; b.t = w[7];
  };
  const free = (s: BSlot) => { s.b = null; s.body.setEnabled(false); s.trail.setEnabled(false); };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      walls = tankWalls(ctx.arena);
      corks = new Set(walls.filter((w) => w.cork).map((w) => w.i));
      boom = new Boom(scene);
      // bullets: dark ball with a ring in the shooter's color + a glowing trail (reads on the light floor)
      const shell = new StandardMaterial('tkShell', scene);
      shell.diffuseColor = Color3.FromHexString('#262833'); shell.specularColor = new Color3(0.5, 0.5, 0.5);
      shell.emissiveColor = new Color3(0.05, 0.05, 0.07);
      mats.push(shell);
      for (let i = 0; i < 32; i++) {
        const body = MeshBuilder.CreateIcoSphere('tkBullet', { radius: 0.22, subdivisions: 1, flat: true }, scene);
        body.material = shell;
        const ring = MeshBuilder.CreateTorus('tkBulletRing', { diameter: 0.5, thickness: 0.09, tessellation: 10 }, scene);
        ring.parent = body;
        const trail = MeshBuilder.CreateBox('tkTrail', { width: 0.3, height: 0.05, depth: 1 }, scene);
        for (const m of [body, ring, trail]) { m.isPickable = false; meshes.push(m); }
        body.setEnabled(false); trail.setEnabled(false);
        ctx.shadow.addShadowCaster(body, false);
        bslots.push({ b: null, body, ring, trail, dead: false });
      }
      const dark = new StandardMaterial('tkMine', scene);
      dark.diffuseColor = Color3.FromHexString('#2c2f3a'); dark.specularColor = new Color3(0.2, 0.2, 0.2);
      mats.push(dark);
      const ringMat = unlit(scene, Color3.FromHexString('#ff4d3a'), 0.25);
      ringMat.zOffset = -2;
      for (let i = 0; i < 24; i++) {
        const base = MeshBuilder.CreateCylinder('tkMineBase', { diameter: 0.55, height: 0.12, tessellation: 8 }, scene);
        base.material = dark;
        const lamp = MeshBuilder.CreateCylinder('tkMineLamp', { diameter: 0.22, height: 0.1, tessellation: 6 }, scene);
        lamp.parent = base; lamp.position.y = 0.09;
        const ring = MeshBuilder.CreateCylinder('tkMineRing', { diameter: TANKS.mineRadius * 2, height: 0.02, tessellation: 24 }, scene);
        ring.material = ringMat;
        for (const m of [base, lamp, ring]) { m.isPickable = false; meshes.push(m); }
        base.setEnabled(false); ring.setEnabled(false);
        mslots.push({ i: 0, o: 0, t: 0, base, lamp, ring });
      }
      for (let i = 0; i < 20; i++) {
        const mat = unlit(scene, Color3.White(), 0);
        const mesh = MeshBuilder.CreateIcoSphere('tkPuff', { radius: 1, subdivisions: 1, flat: true }, scene);
        mesh.material = mat; mesh.isPickable = false; mesh.setEnabled(false);
        meshes.push(mesh);
        puffs.push({ mesh, mat, t: 9, size: 1 });
      }
      for (let i = 0; i < 8; i++) {
        const sh = MeshBuilder.CreateTorus('tkShield', { diameter: 2, thickness: 0.1, tessellation: 20 }, scene);
        sh.material = unlit(scene, Color3.FromHexString('#7fd1ff'), 0.8);
        sh.isPickable = false; sh.setEnabled(false);
        meshes.push(sh); shields.push(sh);
      }
    },

    state(ctx, s) {
      st = s as TState;
      off = new Set(ctx.meta().off);
      applyState(ctx);
    },

    /** shared side: bullets, puffs, booms, sounds of remote tanks (a local player's own feedback: SeatView) */
    event(ctx, e) {
      const ev = e as { k: string; i?: number; o?: number; id?: number; by?: number; x: number; z: number; lives?: number; why?: string; b?: number[] };
      if (ev.b) upsert(ctx, ev.b);
      const at = { x: ev.x, y: BULLET_Y, z: ev.z };
      if (ev.k === 'shot') {
        if (ev.o === undefined || !ctx.isLocal(ev.o)) ctx.audio.play('shotgun', { at, gain: 0.35, pitch: 1.7 });
        puff(ev.x, ev.z, 0.45, Color3.FromHexString('#fff1b8'));
      } else if (ev.k === 'bounce') {
        ctx.audio.play('diceHit', { at, gain: 0.55, pitch: 1.6 });
        puff(ev.x, ev.z, 0.3, Color3.White());
      } else if (ev.k === 'pop') {
        if (ev.i) { popped.add(ev.i); const sl = bslots.find((q) => q.b && q.b.i === ev.i); if (sl) free(sl); }
        if (ev.o === -2) return; // second half of a clash
        ctx.audio.play('hitMarker', { at, gain: 0.35, pitch: ev.why === 'clash' ? 1.4 : 0.8 });
        puff(ev.x, ev.z, ev.why === 'clash' ? 0.8 : 0.5, ev.why === 'clash' ? Color3.FromHexString('#ffd36e') : Color3.FromHexString('#d8d0c0'));
      } else if (ev.k === 'hit') {
        boom?.fire(at, 1.3);
        const local = ev.id !== undefined && ctx.isLocal(ev.id);
        ctx.audio.play('trapHit', { at, gain: local ? 1 : 0.8, pitch: 0.7 });
        if (ev.id !== undefined) ctx.figure(ev.id)?.hit(1.4);
      } else if (ev.k === 'boom') {
        boom?.fire({ x: ev.x, y: TANKS.floorY + 0.5, z: ev.z }, 2.2);
        ctx.audio.play('trapHit', { at, gain: 1, pitch: 0.45 });
        ctx.audio.play('diceHit', { at, gain: 0.9, pitch: 0.3 });
      } else if (ev.k === 'mine') {
        ctx.audio.play('trapSet', { at, gain: ev.o !== undefined && ctx.isLocal(ev.o) ? 0.8 : 0.4 });
      }
    },

    update(ctx, dt) {
      clock += dt;
      const now = ctx.playTime();
      boom?.update(dt);
      off = new Set(ctx.meta().off);
      // bullets: fly from their last synced leg
      for (const s of bslots) {
        const b = s.b;
        if (!b) continue;
        travelFrom(b, tr);
        travel(walls, isOff, tr, Math.max(0, now - b.t) * TANKS.bulletSpeed, corkOf);
        if (tr.dead) {
          // predicted pop: hide until the server confirms (state drops it)
          s.body.setEnabled(false); s.trail.setEnabled(false);
          if (!s.dead && now - b.t > 0.05) { s.dead = true; puff(tr.x, tr.z, 0.4, Color3.White()); }
          continue;
        }
        s.body.setEnabled(true); s.trail.setEnabled(true);
        s.body.position.set(tr.x, BULLET_Y, tr.z);
        const len = Math.min(1.6, tr.since + (tr.bounced ? 0 : 0.2));
        s.trail.scaling.z = Math.max(0.05, len);
        s.trail.position.set(tr.x - tr.dx * len / 2, BULLET_Y, tr.z - tr.dz * len / 2);
        s.trail.rotation.y = Math.atan2(tr.dx, tr.dz);
      }
      // mines: blink faster towards the fuse end, ring while armed
      for (const m of mslots) {
        if (!m.i) continue;
        const age = now - m.t;
        const rate = age < TANKS.mineArm ? 2 : 2 + (age / TANKS.mineFuse) * 10;
        m.lamp.setEnabled(Math.sin(clock * rate * Math.PI * 2) > -0.2);
        m.ring.setEnabled(age > TANKS.mineFuse - 1.5 && Math.sin(clock * 30) > 0);
      }
      // puffs
      for (const p of puffs) {
        if (p.t > 0.35) continue;
        p.t += dt;
        const k = p.t / 0.35;
        p.mesh.scaling.setAll(p.size * (0.4 + k));
        p.mat.alpha = Math.max(0, 0.9 * (1 - k));
        if (p.t > 0.35) p.mesh.setEnabled(false);
      }
      // shields (spawn protection)
      let si = 0;
      for (const k in st.sp) {
        const id = Number(k);
        if (st.sp[id] <= now || ctx.meta().out.includes(id) || si >= shields.length) continue;
        const p = ctx.posOf(id);
        if (!p) continue;
        const sh = shields[si++];
        sh.setEnabled(st.sp[id] - now > 0.6 || Math.sin(clock * 30) > 0);
        sh.position.set(p.x, TANKS.floorY + 0.5, p.z);
        sh.rotation.y = clock * 2;
      }
      for (; si < shields.length; si++) shields[si].setEnabled(false);
    },

    /** one local tank driver: virtual cursor, aim line, own room camera, HUD line */
    seat(): SeatView {
      let aim1: Mesh | null = null, aim2: Mesh | null = null, aimDot: Mesh | null = null, aimMat: StandardMaterial | null = null;
      /** virtual mouse cursor on the floor (pointer lock hides the OS cursor) */
      let reticle: Mesh | null = null;
      let curX = 0, curZ = 0, curInit = false, aimY = 0;
      let nudgeX = 0, nudgeY = 0;
      let lastFire = -9, myLives: number = TANKS.lives;
      let myYaw = 0, camX: number = ARENA_ORIGIN.x, camZ: number = ARENA_ORIGIN.z;
      const mine: Mesh[] = [];
      /** start the cursor a few meters in front of the tank (towards the room center if that's a wall) */
      const placeCursor = (x: number, z: number, yaw: number) => {
        let dx = Math.sin(yaw), dz = Math.cos(yaw);
        const cx = ARENA_ORIGIN.x - x, cz = ARENA_ORIGIN.z - z, cl = Math.hypot(cx, cz);
        if (cl > 1 && dx * cx + dz * cz < 0) { dx = cx / cl; dz = cz / cl; }
        curX = clampX(x + dx * 4); curZ = clampZ(z + dz * 4);
        aimY = Math.atan2(curX - x, curZ - z);
        curInit = true;
      };
      const myBullets = (id: number) => bslots.reduce((n, s) => n + (s.b && s.b.o === id ? 1 : 0), 0);
      return {
        mount(sc) {
          const scene = sc.scene;
          // aim line: two flat strips (to the first wall, then the bounce) + a dot at the bounce
          const me = sc.color(sc.myId);
          aimMat = unlit(scene, Color3.FromHexString(me), 0.7);
          aimMat.zOffset = -2;
          aim1 = MeshBuilder.CreateBox('tkAim1', { width: 0.12, height: 0.01, depth: 1 }, scene);
          aim2 = MeshBuilder.CreateBox('tkAim2', { width: 0.08, height: 0.01, depth: 1 }, scene);
          aimDot = MeshBuilder.CreateTorus('tkAimDot', { diameter: 0.55, thickness: 0.1, tessellation: 12 }, scene);
          for (const m of [aim1, aim2, aimDot]) { m.material = aimMat; m.isPickable = false; m.setEnabled(false); mine.push(m); }
          // cursor reticle: dark outline ring + ring and ticks in my color + center dot, drawn on top of
          // everything (rendering group 1) so walls never hide it
          const col = Color3.FromHexString(me);
          const outline = unlit(scene, Color3.FromHexString('#1d2030'), 0.85);
          const bright = unlit(scene, Color3.Lerp(col, Color3.White(), 0.15));
          reticle = new Mesh('tkReticle', scene);
          const parts: Mesh[] = [];
          const add = (m: Mesh, mat: StandardMaterial, y: number) => { m.material = mat; m.parent = reticle; m.position.y = y; parts.push(m); return m; };
          add(MeshBuilder.CreateTorus('tkRetO', { diameter: 1.3, thickness: 0.32, tessellation: 28 }, scene), outline, 0);
          add(MeshBuilder.CreateTorus('tkRetI', { diameter: 1.3, thickness: 0.2, tessellation: 28 }, scene), bright, 0.14);
          add(MeshBuilder.CreateCylinder('tkRetD', { diameter: 0.26, height: 0.02, tessellation: 12 }, scene), outline, 0);
          add(MeshBuilder.CreateCylinder('tkRetC', { diameter: 0.14, height: 0.02, tessellation: 12 }, scene), bright, 0.14);
          for (let k = 0; k < 4; k++) {
            const a = k * Math.PI / 2;
            const o = add(MeshBuilder.CreateBox('tkRetTO', { width: 0.26, height: 0.01, depth: 0.52 }, scene), outline, 0);
            const t = add(MeshBuilder.CreateBox('tkRetT', { width: 0.14, height: 0.01, depth: 0.42 }, scene), bright, 0.14);
            for (const m of [o, t]) { m.position.x = Math.sin(a) * 0.95; m.position.z = Math.cos(a) * 0.95; m.rotation.y = a; }
          }
          for (const m of parts) { m.isPickable = false; m.renderingGroupId = 1; mine.push(m); }
          reticle.setEnabled(false);
          mine.push(reticle);
          // my cursor + aim line: only in my view
          for (const m of [aim1, aim2, aimDot, reticle]) sc.onlyMe(m);
          nudges.set(sc.seatIndex, (x, y) => { nudgeX += x; nudgeY += y; });
          cursors.set(sc.seatIndex, () => ({ x: curX, z: curZ, yaw: aimY }));
        },

        state(sc) {
          myLives = st.l[sc.myId] ?? myLives;
        },

        event(sc, e) {
          const ev = e as { k: string; id?: number; by?: number; lives?: number };
          if (ev.k !== 'hit') return;
          const hitMe = ev.id === sc.myId;
          if (hitMe) { sc.audio.play('damage'); myLives = ev.lives ?? myLives; }
          if (ev.by === sc.myId && !hitMe) sc.hitmarker(ev.lives === 0);
        },

        action(sc, a) {
          if (a !== 'fire') return;
          const now = sc.playTime();
          if (now - lastFire < TANKS.fireCooldown) return;
          if (sc.meta().out.includes(sc.myId)) return;
          if (myBullets(sc.myId) >= TANKS.maxBullets) { sc.audio.play('click', { gain: 0.4 }); return; }
          lastFire = now;
          sc.audio.play('shotgun', { gain: 0.45, pitch: 1.8 });
        },

        update(sc) {
          const now = sc.playTime();
          // aim line for my tank
          const meOut = sc.meta().out.includes(sc.myId) || sc.meta().stage !== 'play';
          const p = sc.posOf(sc.myId);
          if (!aim1 || !aim2 || !aimDot || !reticle) return;
          if (meOut || !p) { aim1.setEnabled(false); aim2.setEnabled(false); aimDot.setEnabled(false); reticle.setEnabled(false); return; }
          if (!curInit) placeCursor(p.x, p.z, myYaw);
          reticle.setEnabled(true);
          reticle.position.set(curX, TANKS.floorY + 0.05, curZ);
          reticle.rotation.y = clock * 0.8;
          reticle.scaling.setAll(1 + 0.06 * Math.sin(clock * 6) + (now - lastFire < 0.15 ? 0.25 * (1 - (now - lastFire) / 0.15) : 0));
          const yaw = aimY;
          const dx = Math.sin(yaw), dz = Math.cos(yaw);
          const sx = p.x + dx * TANKS.muzzle, sz = p.z + dz * TANKS.muzzle;
          const y = TANKS.floorY + 0.02;
          castWalls(walls, isOff, p.x, p.z, dx, dz, 30, TANKS.bulletR, hit);
          const L = Math.max(0, Math.min(hit.t, 30) - TANKS.muzzle);
          aim1.setEnabled(L > 0.05);
          aim1.scaling.z = L;
          aim1.position.set(sx + dx * L / 2, y, sz + dz * L / 2);
          aim1.rotation.y = yaw;
          if (hit.t < 30 && !corks.has(hit.wall)) {
            const hx = p.x + dx * hit.t, hz = p.z + dz * hit.t;
            const dot = dx * hit.nx + dz * hit.nz;
            const rx = dx - 2 * dot * hit.nx, rz = dz - 2 * dot * hit.nz;
            castWalls(walls, isOff, hx, hz, rx, rz, 5, TANKS.bulletR, hit);
            const L2 = Math.min(hit.t, 5);
            aim2.setEnabled(true);
            aim2.scaling.z = Math.max(0.05, L2);
            aim2.position.set(hx + rx * L2 / 2, y, hz + rz * L2 / 2);
            aim2.rotation.y = Math.atan2(rx, rz);
            aimDot.setEnabled(true);
            aimDot.position.set(hx, y, hz);
          } else {
            aim2.setEnabled(false);
            aimDot.setEnabled(hit.t < 30);
            aimDot.position.set(p.x + dx * hit.t, y, p.z + dz * hit.t);
          }
          if (aimMat) aimMat.alpha = 0.6 + 0.12 * Math.sin(clock * 6);
        },

        aimYaw(_sc, me) {
          if (!curInit) placeCursor(me.pos.x, me.pos.z, me.yaw);
          // the mouse / right stick moves a cursor on the floor like on a desktop: right = +X (screen right),
          // up = +Z (screen up / away); invert-Y is a first-person setting, undo it for a cursor
          let dp = settings.invertY ? -me.dPitch : me.dPitch, dy = me.dYaw;
          if (nudgeX || nudgeY) { dy += nudgeX * settings.mouseSens; dp += nudgeY * settings.mouseSens; nudgeX = nudgeY = 0; }
          curX = clampX(curX + dy * CURSOR_GAIN);
          curZ = clampZ(curZ - dp * CURSOR_GAIN);
          const dx = curX - me.pos.x, dz = curZ - me.pos.z;
          if (dx * dx + dz * dz > CURSOR_DEAD * CURSOR_DEAD) aimY = Math.atan2(dx, dz);
          return aimY;
        },

        camera(sc, me) {
          myYaw = me.yaw;
          const { x: ox, z: oz } = ARENA_ORIGIN;
          // whole room in view, drifting a little towards my tank
          const out = sc.meta().out.includes(sc.myId);
          const fx = out ? 0 : Math.max(-1, Math.min(1, (me.pos.x - ox) / TANKS.hx));
          const fz = out ? 0 : Math.max(-1, Math.min(1, (me.pos.z - oz) / TANKS.hz));
          camX += (ox + fx * 1.5 - camX) * Math.min(1, me.dt * 3);
          camZ += (oz + fz * 1.0 - camZ) * Math.min(1, me.dt * 3);
          return { pos: { x: camX, y: TANKS.floorY + 28, z: camZ - 10.5 }, target: { x: camX, y: TANKS.floorY, z: camZ + 0.4 }, fov: 1.05, fitV: true };
        },

        hud(sc) {
          if (sc.meta().out.includes(sc.myId)) return 'Ausgeschieden – schau zu!';
          const nb = myBullets(sc.myId);
          const mn = mslots.reduce((n, m) => n + (m.i && m.o === sc.myId ? 1 : 0), 0);
          const hearts = '♥'.repeat(Math.max(0, myLives)) + '♡'.repeat(Math.max(0, TANKS.lives - myLives));
          return `${hearts}  ·  Kugeln ${'●'.repeat(Math.max(0, TANKS.maxBullets - nb))}${'○'.repeat(nb)}  ·  Minen ${TANKS.maxMines - mn}`;
        },

        dispose(sc) {
          for (const m of mine) m.dispose();
          mine.length = 0;
          nudges.delete(sc.seatIndex);
          cursors.delete(sc.seatIndex);
        },
      };
    },

    dispose() {
      for (const m of meshes) m.dispose();
      for (const m of mats) m.dispose();
      boom?.dispose();
    },
  };
}
