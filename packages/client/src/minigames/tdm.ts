import { Camera, Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3, type Scene } from '@babylonjs/core';
import { coneDir, rayCapsule, type Vec3 } from '@party/shared/items.ts';
import { Spring } from '@party/shared/spring.ts';
import {
  TDM, TDM_MODE_HINT, TDM_MODE_NAME, TEAM_COLOR, TEAM_NAME, tdmLoadout, tdmMaxHp, tdmModeOf, tdmTarget, tdmTeamOf, tdmWeapon,
  W_RIFLE, W_SHOTGUN, type TdmMode,
} from '@party/shared/minigames/tdm.ts';
import { createHeldItemModel, VIEWMODEL_LAYER } from '../rig.ts';
import type { MgViewContext, MinigameView } from './types.ts';

/*
 * Teamkampf view:
 * - own viewmodel guns (rifle/shotgun from the rig's models) parented to the first-person camera,
 *   with recoil, switch pop and (sniper mode) a scope: RMB hold zooms the camera FOV + overlay
 * - instant local shots (sound, tracers, impacts); hits, kills, respawns come from the server
 * - team markers on every other player: floor ring + floating diamond in team color, a held gun,
 *   a shield bubble during spawn protection; death animation via Figure.die()
 * - DOM HUD: team score bar, HP bar, kill feed, intro mode banner, death/respawn overlay, hurt flash
 * - death cam (camera hook) while waiting for the respawn
 */

interface TState {
  s: [number, number];
  hp: Record<string, number>;
  w: Record<string, number>;
  d: Record<string, number>;
  p: Record<string, number>;
  k: Record<string, number>;
  x: Record<string, number>;
}
interface Mark { id: number; team: number; ring: Mesh; gem: Mesh; bubble: Mesh; guns: (Mesh | null)[]; gunsParented: boolean }
interface Popup { mesh: Mesh; tex: DynamicTexture; t: number; x: number; y: number; z: number }
interface Feed { el: HTMLDivElement; until: number }

const VM_GROUP = 1;
const SCOPE_FOV = (20 * Math.PI) / 180;

export function createTdmView(): MinigameView {
  let mode: TdmMode = 'normal';
  let myTeam = 0;
  let st: TState | null = null;
  const marks = new Map<number, Mark>();
  const popups: Popup[] = [];
  const mats: StandardMaterial[] = [];
  const owned: (Mesh | TransformNode)[] = [];
  /** gun models come with their own material */
  const gunMeshes: Mesh[] = [];
  let cam: Camera | null = null;
  const vm: (Mesh | null)[] = [null, null];
  const recoil = new Spring(6, 0.45, 0);
  const pop = new Spring(7, 0.55, 1);
  let localWeapon = W_RIFLE, localWeaponUntil = -9;
  let lastFire = -9, switchUntil = -9;
  let scopeHeld = false, scopeK = 0;
  let clock = 0;
  let hurt = 0;
  let killerId = -1;
  let deathPos: Vec3 | null = null;
  let localDeadUntil = -9;
  // DOM
  let root: HTMLDivElement | null = null;
  let scoreEl: HTMLDivElement | null = null, hpEl: HTMLDivElement | null = null, hpFill: HTMLDivElement | null = null, hpText: HTMLSpanElement | null = null;
  let weaponEl: HTMLDivElement | null = null, feedEl: HTMLDivElement | null = null, bannerEl: HTMLDivElement | null = null;
  let deadEl: HTMLDivElement | null = null, flashEl: HTMLDivElement | null = null, scopeEl: HTMLDivElement | null = null;
  const feed: Feed[] = [];
  let lastScoreHtml = '', lastHp = -1, lastWeaponHtml = '', lastDead = '';
  const onDown = (e: MouseEvent) => { if (e.button === 2) scopeHeld = true; };
  const onUp = (e: MouseEvent) => { if (e.button === 2) scopeHeld = false; };
  const onBlur = () => { scopeHeld = false; };

  const mat = (scene: Scene, hex: string, glow: number, alpha = 1) => {
    const m = new StandardMaterial('tdmMat', scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c.scale(glow);
    m.specularColor = new Color3(0.1, 0.1, 0.1);
    m.alpha = alpha;
    mats.push(m);
    return m;
  };

  const now = (ctx: MgViewContext) => ctx.playTime();
  const isDead = (ctx: MgViewContext, id: number) => {
    const d = st?.d[String(id)];
    return (d !== undefined && d > now(ctx)) || (id === ctx.myId && localDeadUntil > now(ctx));
  };
  const curWeapon = (ctx: MgViewContext) => {
    const srv = st?.w[String(ctx.myId)];
    if (clock < localWeaponUntil || srv === undefined) return localWeapon;
    return srv;
  };
  const teamOf = (ctx: MgViewContext, id: number) => tdmTeamOf(ctx.meta().participants, id);

  const showPopup = (text: string, color: string, x: number, y: number, z: number, big = false) => {
    const p = popups.find((q) => q.t < 0) ?? popups.reduce((a, b) => (a.t > b.t ? a : b));
    const g = p.tex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 256, 128);
    g.font = `900 ${big ? 92 : 76}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 12;
    g.strokeStyle = 'rgba(20,24,40,0.9)';
    g.strokeText(text, 128, 66);
    g.fillStyle = color;
    g.fillText(text, 128, 66);
    p.tex.update();
    p.t = 0; p.x = x + (Math.random() - 0.5) * 0.3; p.y = y; p.z = z + (Math.random() - 0.5) * 0.3;
    p.mesh.position.set(p.x, p.y, p.z);
    p.mesh.scaling.setAll(big ? 1.2 : 1);
    p.mesh.setEnabled(true);
  };

  const addFeed = (html: string) => {
    if (!feedEl) return;
    const el = document.createElement('div');
    el.style.cssText = 'background:rgba(14,20,36,0.72);color:#fff;padding:4px 10px;border-radius:8px;font:600 14px system-ui,sans-serif;margin-bottom:4px;white-space:nowrap;';
    el.innerHTML = html;
    feedEl.prepend(el);
    feed.unshift({ el, until: clock + 5 });
    while (feed.length > 5) feed.pop()!.el.remove();
  };

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const nameHtml = (ctx: MgViewContext, id: number) => `<b style="color:${TEAM_COLOR[teamOf(ctx, id)]}">${esc(ctx.name(id))}</b>`;

  /** muzzle in world space of the current viewmodel gun */
  const muzzle = (w: number): Vec3 | null => {
    const g = vm[w];
    if (!g || !cam) return null;
    g.computeWorldMatrix(true);
    const p = Vector3.TransformCoordinates(new Vector3(0, 0.03, w === W_RIFLE ? 0.63 : 0.42), g.getWorldMatrix());
    return { x: p.x, y: p.y, z: p.z };
  };

  /** first enemy along a ray (client prediction, only for cutting tracers short) */
  const localRay = (ctx: MgViewContext, o: Vec3, d: Vec3, range: number) => {
    const hit = ctx.effects.rayHit(o, d, range);
    let best = hit ? Math.hypot(hit.point.x - o.x, hit.point.y - o.y, hit.point.z - o.z) : range;
    let body = false;
    for (const id of ctx.meta().participants) {
      if (id === ctx.myId || teamOf(ctx, id) === myTeam || isDead(ctx, id) || ctx.meta().out.includes(id)) continue;
      const p = ctx.posOf(id);
      if (!p) continue;
      const t = rayCapsule(o, d, p);
      if (t >= 0 && t < best) { best = t; body = true; }
    }
    return { len: best, body, world: !!hit && !body };
  };

  const buildMark = (ctx: MgViewContext, id: number): Mark => {
    const team = teamOf(ctx, id);
    const s = ctx.scene;
    const tm = mat(s, TEAM_COLOR[team], 0.7);
    tm.disableLighting = true;
    tm.emissiveColor = Color3.FromHexString(TEAM_COLOR[team]);
    const ring = MeshBuilder.CreateTorus('tdmRing', { diameter: 1.15, thickness: 0.09, tessellation: 12 }, s);
    ring.material = tm;
    ring.isPickable = false;
    const gem = MeshBuilder.CreatePolyhedron('tdmGem', { type: 1, size: 0.16 }, s);
    gem.scaling.set(1, 1.5, 1);
    gem.material = tm;
    gem.isPickable = false;
    const bm = mat(s, TEAM_COLOR[team], 0.6, 0.28);
    bm.backFaceCulling = false;
    const bubble = MeshBuilder.CreateIcoSphere('tdmBubble', { radius: 1.05, subdivisions: 2, flat: true }, s);
    bubble.scaling.set(1, 1.25, 1);
    bubble.material = bm;
    bubble.isPickable = false;
    bubble.setEnabled(false);
    const guns = [createHeldItemModel(s, 'rifle'), createHeldItemModel(s, 'shotgun')];
    for (const g of guns) if (g) { g.isPickable = false; g.scaling.setAll(1.6); g.setEnabled(false); gunMeshes.push(g); }
    owned.push(ring, gem, bubble);
    return { id, team, ring, gem, bubble, guns, gunsParented: false };
  };

  const setScoped = (on: boolean) => {
    if (scopeEl) scopeEl.style.opacity = on ? '1' : '0';
  };

  return {
    mount(ctx) {
      const s = ctx.scene;
      mode = tdmModeOf(ctx.arena);
      myTeam = teamOf(ctx, ctx.myId);
      localWeapon = tdmLoadout(mode)[0];
      cam = s.getCameraByName('fp') ?? s.activeCamera;
      // ---- viewmodel guns ----
      for (const w of [W_RIFLE, W_SHOTGUN]) {
        const g = createHeldItemModel(s, w === W_RIFLE ? 'rifle' : 'shotgun');
        if (!g) continue;
        g.parent = cam;
        g.renderingGroupId = VM_GROUP;
        g.layerMask = VIEWMODEL_LAYER;
        g.isPickable = false;
        g.setEnabled(false);
        vm[w] = g;
        gunMeshes.push(g);
      }
      // ---- markers for everyone else ----
      for (const id of ctx.meta().participants) if (id !== ctx.myId) marks.set(id, buildMark(ctx, id));
      // ---- damage numbers ----
      for (let i = 0; i < 12; i++) {
        const tex = new DynamicTexture('tdmPop', { width: 256, height: 128 }, s, true);
        tex.hasAlpha = true;
        const m = new StandardMaterial('tdmPopMat', s);
        m.diffuseTexture = tex;
        m.emissiveColor = Color3.White();
        m.disableLighting = true;
        m.useAlphaFromDiffuseTexture = true;
        m.fogEnabled = false;
        mats.push(m);
        const mesh = MeshBuilder.CreatePlane('tdmPopPlane', { width: 1.3, height: 0.65 }, s);
        mesh.material = m;
        mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
        mesh.isPickable = false;
        mesh.renderingGroupId = VM_GROUP; // always readable, never hidden behind cover
        mesh.setEnabled(false);
        owned.push(mesh);
        popups.push({ mesh, tex, t: -1, x: 0, y: 0, z: 0 });
      }
      // ---- DOM HUD ----
      if (typeof document !== 'undefined') {
        root = document.createElement('div');
        root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:4;font-family:system-ui,sans-serif;';
        flashEl = document.createElement('div');
        flashEl.style.cssText = 'position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center, transparent 40%, rgba(255,30,40,0.6) 100%);';
        scopeEl = document.createElement('div');
        scopeEl.style.cssText = 'position:absolute;inset:0;opacity:0;transition:opacity 0.08s;' +
          'background:radial-gradient(circle at center, transparent 0 31vh, rgba(0,0,0,0.92) 31.3vh),' +
          'linear-gradient(to right, transparent calc(50% - 1px), rgba(0,0,0,0.85) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px)),' +
          'linear-gradient(to bottom, transparent calc(50% - 1px), rgba(0,0,0,0.85) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px));';
        scoreEl = document.createElement('div');
        scoreEl.style.cssText = 'position:absolute;top:150px;left:50%;transform:translateX(-50%);display:flex;gap:6px;align-items:center;font:800 22px system-ui,sans-serif;color:#fff;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
        hpEl = document.createElement('div');
        hpEl.style.cssText = 'position:absolute;bottom:26px;left:50%;transform:translateX(-50%);width:260px;height:22px;border-radius:11px;background:rgba(14,20,36,0.7);overflow:hidden;border:2px solid rgba(255,255,255,0.6);';
        hpFill = document.createElement('div');
        hpFill.style.cssText = `position:absolute;left:0;top:0;bottom:0;width:100%;background:${TEAM_COLOR[myTeam]};transition:width 0.12s;`;
        hpText = document.createElement('span');
        hpText.style.cssText = 'position:absolute;inset:0;text-align:center;font:800 14px/22px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;';
        hpEl.append(hpFill, hpText);
        weaponEl = document.createElement('div');
        weaponEl.style.cssText = 'position:absolute;bottom:56px;left:50%;transform:translateX(-50%);font:700 14px system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px #000;display:flex;gap:8px;';
        feedEl = document.createElement('div');
        feedEl.style.cssText = 'position:absolute;top:110px;right:16px;display:flex;flex-direction:column;align-items:flex-end;';
        bannerEl = document.createElement('div');
        bannerEl.style.cssText = 'position:absolute;top:22%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;text-shadow:0 3px 8px rgba(0,0,0,0.6);transition:opacity 0.4s;';
        bannerEl.innerHTML = `<div style="font:900 40px system-ui,sans-serif;letter-spacing:1px">${TDM_MODE_NAME[mode]}</div>` +
          `<div style="font:700 18px system-ui,sans-serif;margin-top:4px">${TDM_MODE_HINT[mode]}</div>` +
          `<div style="display:inline-block;margin-top:10px;padding:5px 16px;border-radius:14px;background:${TEAM_COLOR[myTeam]};font:800 18px system-ui,sans-serif">Du bist Team ${TEAM_NAME[myTeam]}</div>`;
        deadEl = document.createElement('div');
        deadEl.style.cssText = 'position:absolute;top:30%;left:50%;transform:translateX(-50%);text-align:center;color:#fff;font:800 26px system-ui,sans-serif;text-shadow:0 3px 8px rgba(0,0,0,0.7);display:none;';
        root.append(flashEl, scopeEl, scoreEl, hpEl, weaponEl, feedEl, bannerEl, deadEl);
        document.body.appendChild(root);
        window.addEventListener('mousedown', onDown);
        window.addEventListener('mouseup', onUp);
        window.addEventListener('blur', onBlur);
      }
    },

    state(_ctx, s) {
      st = s as TState;
    },

    event(ctx, e) {
      const ev = e as { k: string; id?: number; by?: number; v?: number; w?: number; d?: number; hd?: number; hp?: number; x?: number; y?: number; z?: number; o?: number[]; r?: number[][] };
      if (ev.k === 's' && ev.o && ev.r && ev.id !== undefined) {
        if (ev.id === ctx.myId) return; // predicted locally
        const team = teamOf(ctx, ev.id);
        const col = Color3.FromHexString(TEAM_COLOR[team]);
        const o = { x: ev.o[0], y: ev.o[1] - 0.18, z: ev.o[2] };
        for (const r of ev.r) ctx.effects.tracer(o, { x: r[0], y: r[1], z: r[2] }, r[3], col, ev.w === W_SHOTGUN ? 0.12 : 0.22);
        ctx.audio.play(ev.w === W_SHOTGUN ? 'shotgun' : 'rifle', { at: o, gain: 0.55 });
      } else if (ev.k === 'h' && ev.v !== undefined && ev.by !== undefined) {
        const p = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
        const head = !!ev.hd;
        const blocked = (ev.d ?? 0) <= 0;
        if (ev.by === ctx.myId) {
          if (!blocked) {
            ctx.hitmarker(head);
            ctx.audio.play('hitMarker', { gain: head ? 1 : 0.8, pitch: head ? 1.3 : 1 });
          } else ctx.audio.play('shieldHit', { gain: 0.6 });
          showPopup(blocked ? '🛡' : String(ev.d), blocked ? '#cfd8e6' : head ? '#ff4a3a' : '#ffe07a', p.x, p.y + 0.5, p.z, head);
        }
        if (ev.v === ctx.myId) {
          if (!blocked) {
            hurt = Math.min(1, hurt + 0.35 + (ev.d ?? 0) / 100);
            ctx.audio.play('damage', { gain: 0.8 });
          } else ctx.audio.play('shieldHit', { gain: 0.7 });
        } else if (!blocked) {
          ctx.figure(ev.v)?.hit(head ? 0.9 : 0.6);
          const from = ctx.posOf(ev.by);
          const d = from ? { x: p.x - from.x, y: p.y - from.y - 0.6, z: p.z - from.z } : { x: 0, y: 0, z: 1 };
          const l = Math.hypot(d.x, d.y, d.z) || 1;
          ctx.effects.impactBody(p, { x: d.x / l, y: d.y / l, z: d.z / l }, head ? 1.4 : 0.8);
        }
      } else if (ev.k === 'k' && ev.v !== undefined && ev.by !== undefined) {
        const icon = ev.hd ? '🎯' : ev.w === W_SHOTGUN ? '💥' : '🔫';
        addFeed(`${nameHtml(ctx, ev.by)} ${icon} ${nameHtml(ctx, ev.v)}`);
        if (ev.v === ctx.myId) {
          killerId = ev.by;
          deathPos = ctx.posOf(ctx.myId) ?? null;
          localDeadUntil = now(ctx) + TDM.respawn;
          hurt = 1;
          ctx.audio.play('death', { gain: 0.9 });
        } else {
          ctx.figure(ev.v)?.die();
          ctx.audio.play('death', { at: ctx.posOf(ev.v), gain: 0.5 });
        }
        if (ev.by === ctx.myId && ev.v !== ctx.myId) {
          ctx.audio.play('coin', { gain: 0.8, pitch: ev.hd ? 1.3 : 1.1 });
          const vp = ctx.posOf(ev.v);
          if (vp) showPopup(ev.hd ? 'KOPF!' : '+1', ev.hd ? '#ff4a3a' : TEAM_COLOR[myTeam], vp.x, vp.y + 1.4, vp.z, true);
        } else if (teamOf(ctx, ev.by) === myTeam && ev.by !== ev.v) {
          ctx.audio.play('coin', { gain: 0.35, pitch: 0.9 });
        }
      } else if (ev.k === 'sp' && ev.id === ctx.myId) {
        localDeadUntil = -9;
        killerId = -1;
        deathPos = null;
        hurt = 0;
        ctx.audio.play('shieldUp', { gain: 0.6 });
      }
    },

    action(ctx, a) {
      const t = now(ctx);
      if (t < 0 || isDead(ctx, ctx.myId) || ctx.meta().out.includes(ctx.myId)) return;
      if (a === 'alt') {
        const lo = tdmLoadout(mode);
        if (lo.length < 2) return;
        localWeapon = lo[(lo.indexOf(curWeapon(ctx)) + 1) % lo.length];
        localWeaponUntil = clock + 0.6;
        switchUntil = t + TDM.switchTime;
        pop.x = 0; pop.v = 0; pop.target = 1;
        ctx.audio.play('equip', { gain: 0.6 });
        return;
      }
      if (a !== 'fire') return;
      if (t < switchUntil) return;
      const w = curWeapon(ctx);
      const wd = tdmWeapon(mode, w);
      if (t - lastFire < wd.cooldown) return;
      lastFire = t;
      const { pos, dir } = ctx.eye();
      const o = { x: pos.x, y: pos.y, z: pos.z };
      const m = muzzle(w) ?? { x: o.x, y: o.y - 0.15, z: o.z };
      const col = Color3.FromHexString(TEAM_COLOR[myTeam]).scale(1.2);
      for (let i = 0; i < wd.pellets; i++) {
        const d = wd.pellets > 1 ? coneDir(dir, wd.spread, Math.random) : dir;
        const r = localRay(ctx, o, d, wd.range);
        // tracer from the muzzle to where the eye ray ends
        const ex = o.x + d.x * r.len, ey = o.y + d.y * r.len, ez = o.z + d.z * r.len;
        const tx = ex - m.x, ty = ey - m.y, tz = ez - m.z, tl = Math.hypot(tx, ty, tz) || 1;
        ctx.effects.tracer(m, { x: tx / tl, y: ty / tl, z: tz / tl }, tl, col, w === W_SHOTGUN ? 0.1 : 0.2);
        if (r.world && (w === W_RIFLE || i % 2 === 0)) ctx.effects.impactWorld(o, d, r.len);
      }
      ctx.audio.play(w === W_SHOTGUN ? 'shotgun' : 'rifle', { gain: 0.9, pitch: mode === 'sniper' ? 0.85 : 1 });
      recoil.impulse(w === W_SHOTGUN ? 22 : mode === 'sniper' ? 20 : 12);
    },

    update(ctx, dt) {
      clock += dt;
      const t = now(ctx);
      const meta = ctx.meta();
      const playing = meta.stage === 'play';
      const iAmOut = meta.out.includes(ctx.myId);
      const dead = isDead(ctx, ctx.myId) || iAmOut;
      // ---- viewmodel ----
      const w = curWeapon(ctx);
      const scopeWanted = mode === 'sniper' && scopeHeld && playing && !dead;
      scopeK = Math.max(0, Math.min(1, scopeK + (scopeWanted ? dt : -dt) / 0.12));
      const r = recoil.update(dt), pp = Math.max(0.01, pop.update(dt));
      for (const ww of [W_RIFLE, W_SHOTGUN]) {
        const g = vm[ww];
        if (!g) continue;
        const show = ww === w && !dead && meta.stage !== 'results' && scopeK < 0.85;
        if (g.isEnabled() !== show) g.setEnabled(show);
        if (!show) continue;
        const ads = scopeK;
        g.position.set(0.2 * (1 - ads), -0.19 * (1 - ads) - 0.118 * ads - (1 - pp) * 0.25 + r * 0.004, 0.38 - ads * 0.06 - r * 0.02);
        g.rotation.set(-r * 0.05, -0.06 * (1 - ads), 0);
      }
      if (cam && scopeK > 0) cam.fov = cam.fov * (1 - scopeK) + SCOPE_FOV * scopeK;
      setScoped(scopeK > 0.85);
      // cooldown ring
      if (playing && !dead) {
        const cd = tdmWeapon(mode, w).cooldown;
        const left = Math.max(t - lastFire < cd ? 1 - (t - lastFire) / cd : 0, t < switchUntil ? (switchUntil - t) / TDM.switchTime : 0);
        if (left > 0) ctx.cooldown(left);
      }
      // ---- markers ----
      for (const mk of marks.values()) {
        const p = ctx.posOf(mk.id);
        const out = meta.out.includes(mk.id);
        const dd = isDead(ctx, mk.id);
        const vis = !!p && !out && !dd;
        if (mk.ring.isEnabled() !== vis) { mk.ring.setEnabled(vis); mk.gem.setEnabled(vis); }
        const prot = vis && (st?.p[String(mk.id)] ?? 0) > t;
        if (mk.bubble.isEnabled() !== prot) mk.bubble.setEnabled(prot);
        const fig = ctx.figure(mk.id);
        if (fig && !mk.gunsParented) {
          for (const g of mk.guns) if (g) { g.parent = fig.attach; g.position.set(0.3, 0.72, 0.32); }
          mk.gunsParented = true;
        }
        const ww = st?.w[String(mk.id)] ?? tdmLoadout(mode)[0];
        mk.guns.forEach((g, i) => { if (g) { const on = vis && i === ww; if (g.isEnabled() !== on) g.setEnabled(on); } });
        if (!vis || !p) continue;
        mk.ring.position.set(p.x, p.y - 0.86, p.z);
        mk.gem.position.set(p.x, p.y + 1.62 + Math.sin(clock * 3 + mk.id) * 0.06, p.z);
        mk.gem.rotation.y = clock * 2;
        if (prot) { mk.bubble.position.set(p.x, p.y, p.z); mk.bubble.rotation.y = clock; }
      }
      // ---- popups ----
      for (const p of popups) {
        if (p.t < 0) continue;
        p.t += dt;
        p.mesh.position.set(p.x, p.y + p.t * 1.1, p.z);
        const k = p.t < 0.1 ? 0.6 + p.t * 6 : Math.max(0, 1 - (p.t - 0.6) / 0.4);
        p.mesh.scaling.setAll(Math.max(0.01, k));
        if (p.t > 1) { p.t = -1; p.mesh.setEnabled(false); }
      }
      // ---- DOM ----
      if (!root) return;
      if (bannerEl) bannerEl.style.opacity = meta.stage === 'intro' || (playing && t < 2.5) ? '1' : '0';
      const sc = st?.s ?? [0, 0];
      const target = tdmTarget(meta.participants);
      const box = (team: number) => `<span style="background:${TEAM_COLOR[team]};padding:3px 14px;border-radius:10px;min-width:44px;text-align:center;${team === myTeam ? 'outline:3px solid #fff;' : ''}">${TEAM_NAME[team]} ${sc[team]}</span>`;
      const scoreHtml = `${box(0)}<span style="font-size:14px;opacity:0.9">bis ${target}</span>${box(1)}`;
      if (scoreHtml !== lastScoreHtml && scoreEl) { scoreEl.innerHTML = scoreHtml; lastScoreHtml = scoreHtml; }
      const max = tdmMaxHp(meta.participants, myTeam);
      const hp = dead ? 0 : (st?.hp[String(ctx.myId)] ?? max);
      if (hp !== lastHp && hpFill && hpText) {
        lastHp = hp;
        hpFill.style.width = `${Math.max(0, Math.min(100, (hp / max) * 100))}%`;
        hpFill.style.background = hp / max < 0.35 ? '#ff7a3a' : TEAM_COLOR[myTeam];
        hpText.textContent = `❤ ${hp}`;
      }
      if (hpEl) hpEl.style.display = iAmOut ? 'none' : '';
      const lo = tdmLoadout(mode);
      const wHtml = lo.map((x) => `<span style="padding:2px 10px;border-radius:8px;background:${x === w ? 'rgba(255,255,255,0.9);color:#14182a' : 'rgba(14,20,36,0.6)'}">${x === W_RIFLE ? (mode === 'sniper' ? '🎯 Scharfschützengewehr' : '🎯 Gewehr') : '💥 Schrotflinte'}</span>`).join('');
      if (wHtml !== lastWeaponHtml && weaponEl) { weaponEl.innerHTML = wHtml; lastWeaponHtml = wHtml; }
      // death overlay
      let deadText = '';
      if (playing && isDead(ctx, ctx.myId) && !iAmOut) {
        const until = Math.max(localDeadUntil, st?.d[String(ctx.myId)] ?? 0);
        const left = Math.max(0, until - t);
        deadText = `💀 Erledigt${killerId >= 0 ? ` von ${nameHtml(ctx, killerId)}` : ''}<div style="font:700 18px system-ui,sans-serif;margin-top:6px">Zurück in ${left.toFixed(1)} s</div>`;
      }
      if (deadText !== lastDead && deadEl) { deadEl.innerHTML = deadText; deadEl.style.display = deadText ? '' : 'none'; lastDead = deadText; }
      hurt = Math.max(0, hurt - dt * (isDead(ctx, ctx.myId) ? 0.4 : 1.6));
      if (flashEl) flashEl.style.opacity = String(Math.min(1, hurt));
      for (let i = feed.length - 1; i >= 0; i--) if (clock > feed[i].until) { feed[i].el.remove(); feed.splice(i, 1); }
    },

    camera(ctx, me) {
      if (!isDead(ctx, ctx.myId) || ctx.meta().stage !== 'play' || ctx.meta().out.includes(ctx.myId)) return null;
      const base = deathPos ?? me.pos;
      const kp = killerId >= 0 ? ctx.posOf(killerId) : undefined;
      let dx = 0, dz = 1;
      if (kp) { dx = kp.x - base.x; dz = kp.z - base.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; }
      const k = Math.min(1, (TDM.respawn - Math.max(0, (Math.max(localDeadUntil, st?.d[String(ctx.myId)] ?? 0)) - ctx.playTime())) / 0.5);
      const e = k * k * (3 - 2 * k);
      return {
        pos: { x: base.x - dx * 3.2 * e, y: base.y + 0.6 + 2.6 * e, z: base.z - dz * 3.2 * e },
        target: kp ? { x: kp.x, y: kp.y + 0.4, z: kp.z } : { x: base.x + dx, y: base.y, z: base.z + dz },
      };
    },

    hud(ctx) {
      const meta = ctx.meta();
      const team = TEAM_NAME[myTeam];
      if (meta.stage !== 'play') return `${TDM_MODE_NAME[mode]} · Du bist Team ${team}`;
      const k = st?.k[String(ctx.myId)] ?? 0, d = st?.x[String(ctx.myId)] ?? 0;
      return `Team ${team} · ${k} Abschüsse · ${d} Tode`;
    },

    dispose() {
      for (const o of owned) o.dispose();
      for (const g of gunMeshes) g.dispose(false, true);
      gunMeshes.length = 0;
      for (const m of mats) m.dispose();
      for (const p of popups) p.tex.dispose();
      owned.length = 0; mats.length = 0; popups.length = 0; marks.clear(); feed.length = 0;
      vm[0] = vm[1] = null;
      root?.remove();
      root = null;
      if (typeof window !== 'undefined') {
        window.removeEventListener('mousedown', onDown);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onBlur);
      }
      st = null;
    },
  };
}

