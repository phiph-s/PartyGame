import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, VertexBuffer, type Scene, type UniversalCamera } from '@babylonjs/core';
import { Spring, lerpAngle } from '@party/shared/spring.ts';
import {
  clampPitch, gunPivot, MUZZLE_Z, SHIELD, shieldDrop, TURRET, TURRET_WEAPON, turretMuzzle, turretReach, W_TURRET,
} from '@party/shared/minigames/turrets.ts';
import type { TurretSpot } from '@party/shared/minigames/types.ts';
import { setHint } from '../glyphs.ts';
import type { MgAction, MgViewContext, SeatContext } from './types.ts';

/*
 * Client side of the mounted guns (server/turrets.ts): the models (they turn with whoever mans them),
 * muzzle flashes, tracers, barrel recoil and glow (shared), and per local player the "use" prompt,
 * instant firing feedback, the heat gauge and a light zoom on RMB / LT.
 */

/** turret state from the server: [user, yaw, pitch, heat, overheated] */
export type TurretState = number[][];

interface TurretEvent { k: string; i?: number; id?: number; w?: number; o?: number[]; r?: number[][] }

const METAL = '#3a404a', METAL_L = '#6f7886', DARK = '#262a31', STEEL = '#aab2bd', YELLOW = '#f2b134', OLIVE = '#5e6b4a', OLIVE_L = '#77875c';
const ZOOM_FOV = (64 * Math.PI) / 180;

type Box = [w: number, h: number, d: number, x: number, y: number, z: number, color: string];
/** upright (axis y) or forward (axis z) cylinder */
type Cyl = [diameter: number, length: number, x: number, y: number, z: number, color: string, axis: 'y' | 'z', tess: number];

function merged(scene: Scene, parent: TransformNode, mat: StandardMaterial, boxes: Box[], cyls: Cyl[] = []): Mesh {
  const paint = (m: Mesh, hex: string) => {
    m.bakeCurrentTransformIntoVertices();
    m.convertToFlatShadedMesh();
    const c = Color3.FromHexString(hex);
    const n = m.getTotalVertices(), col = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b, 1], i * 4);
    m.setVerticesData(VertexBuffer.ColorKind, col);
    return m;
  };
  const parts = boxes.map(([w, h, d, x, y, z, color]) => {
    const m = MeshBuilder.CreateBox('turretPart', { width: w, height: h, depth: d }, scene);
    m.position.set(x, y, z);
    return paint(m, color);
  });
  for (const [diameter, length, x, y, z, color, axis, tessellation] of cyls) {
    const m = MeshBuilder.CreateCylinder('turretPart', { diameter, height: length, tessellation }, scene);
    m.position.set(x, y, z);
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    parts.push(paint(m, color));
  }
  const out = Mesh.MergeMeshes(parts, true, true)!;
  out.material = mat;
  out.parent = parent;
  out.isPickable = false;
  out.receiveShadows = true;
  return out;
}

interface Model {
  spot: TurretSpot;
  root: TransformNode;
  yaw: TransformNode;
  pitch: TransformNode;
  shield: TransformNode;
  column: TransformNode;
  barrels: Mesh;
  barrelMat: StandardMaterial;
  bandMat: StandardMaterial;
  recoil: Spring;
  aimYaw: number;
  aimPitch: number;
  heat: number;
  hot: boolean;
  user: number;
  band: string;
  smoke: number;
}

function buildModel(scene: Scene, mats: StandardMaterial[], spot: TurretSpot, i: number): Model {
  const material = (name: string) => {
    const m = new StandardMaterial(name, scene);
    m.diffuseColor = Color3.White();
    m.specularColor = new Color3(0.25, 0.25, 0.25);
    mats.push(m);
    return m;
  };
  const mat = material('turretMat'), barrelMat = material('turretBarrelMat'), bandMat = material('turretBandMat');
  const root = new TransformNode(`turret${i}`, scene);
  root.position.set(spot.x, spot.y, spot.z);
  // fixed base plate the gunner stands on
  merged(scene, root, mat, [], [
    [2.5, 0.05, 0, 0.025, 0, DARK, 'y', 8],
    [2.1, 0.05, 0, 0.045, 0, METAL, 'y', 8],
  ]);
  const yaw = new TransformNode(`turretYaw${i}`, scene);
  yaw.parent = root;
  yaw.rotation.y = spot.yaw;
  // turntable and the telescopic column under the gun
  merged(scene, yaw, mat, [[0.24, 0.08, 0.9, 0, 0.12, 0.4, METAL_L]], [
    [1.8, 0.06, 0, 0.09, 0, METAL_L, 'y', 16],
    [1.5, 0.07, 0, 0.095, 0, DARK, 'y', 16],
    [0.52, 0.14, 0, 0.16, 0.85, METAL_L, 'y', 8],
  ]);
  const column = new TransformNode(`turretColumn${i}`, scene);
  column.parent = yaw;
  merged(scene, column, mat, [], [[0.2, 1, 0, 0.5, 0, METAL, 'y', 8]]);
  // armor plate with a slot for the barrels
  const shield = new TransformNode(`turretShield${i}`, scene);
  shield.parent = yaw;
  const sw = SHIELD.halfW - SHIELD.slotW, sx = (SHIELD.halfW + SHIELD.slotW) / 2, sh = SHIELD.y1 - SHIELD.y0, sy = (SHIELD.y0 + SHIELD.y1) / 2;
  const boxes: Box[] = [
    [sw, sh, 0.07, -sx, sy, SHIELD.z, OLIVE], [sw, sh, 0.07, sx, sy, SHIELD.z, OLIVE],
    [SHIELD.slotW * 2, SHIELD.slotY - SHIELD.y0, 0.07, 0, (SHIELD.y0 + SHIELD.slotY) / 2, SHIELD.z, OLIVE],
    [sw + 0.03, 0.06, 0.11, -sx, SHIELD.y1, SHIELD.z, OLIVE_L], [sw + 0.03, 0.06, 0.11, sx, SHIELD.y1, SHIELD.z, OLIVE_L],
    [SHIELD.halfW * 2 + 0.04, 0.07, 0.11, 0, SHIELD.y0, SHIELD.z, OLIVE_L],
    // angled side wings
    [0.07, sh - 0.14, 0.3, -SHIELD.halfW, sy - 0.04, SHIELD.z - 0.12, OLIVE], [0.07, sh - 0.14, 0.3, SHIELD.halfW, sy - 0.04, SHIELD.z - 0.12, OLIVE],
  ];
  for (const x of [-0.54, -0.27, 0.27, 0.54]) {
    for (const side of [-0.045, 0.045]) {
      boxes.push([0.04, 0.04, 0.02, x, SHIELD.y0 + 0.14, SHIELD.z + side, STEEL], [0.04, 0.04, 0.02, x, SHIELD.y1 - 0.12, SHIELD.z + side, STEEL]);
    }
  }
  merged(scene, shield, mat, boxes);
  // color band on the plate: the gunner's color (yellow while free)
  const band = SHIELD.y1 - 0.27;
  merged(scene, shield, bandMat, [[sw - 0.1, 0.1, 0.09, -sx, band, SHIELD.z, '#ffffff'], [sw - 0.1, 0.1, 0.09, sx, band, SHIELD.z, '#ffffff']]);
  const pitch = new TransformNode(`turretPitch${i}`, scene);
  pitch.parent = yaw;
  // the grips sit where the first-person hands are (0.3 to the side, 0.1 above and 0.35 behind the pivot)
  merged(scene, pitch, mat, [
    [0.2, 0.15, 0.5, 0, -0.01, 0.1, METAL],
    [0.17, 0.04, 0.34, 0, 0.085, 0.13, METAL_L],
    [0.16, 0.1, 0.14, 0, -0.12, 0.02, METAL_L],
    // ammo box and feed
    [0.15, 0.17, 0.24, -0.19, -0.07, 0.03, OLIVE], [0.16, 0.035, 0.25, -0.19, 0.03, 0.03, OLIVE_L],
    [0.08, 0.04, 0.09, -0.11, 0.05, 0.03, YELLOW],
    // rear grips on a yoke
    [0.56, 0.03, 0.03, 0, 0.02, -0.2, METAL_L],
    [0.03, 0.03, 0.16, -0.28, 0.02, -0.27, METAL_L], [0.03, 0.03, 0.16, 0.28, 0.02, -0.27, METAL_L],
    [0.045, 0.14, 0.045, -0.29, 0.07, -0.35, DARK], [0.045, 0.14, 0.045, 0.29, 0.07, -0.35, DARK],
    // front sight
    [0.012, 0.07, 0.012, 0, 0.14, 0.32, DARK], [0.045, 0.012, 0.012, 0, 0.175, 0.32, YELLOW],
  ]);
  const barrels = merged(scene, pitch, barrelMat, [
    [0.2, 0.09, 0.05, 0, 0, MUZZLE_Z - 0.32, METAL_L],
  ], [
    [0.07, MUZZLE_Z - 0.3, -0.055, 0, (MUZZLE_Z + 0.3) / 2, METAL, 'z', 8], [0.07, MUZZLE_Z - 0.3, 0.055, 0, (MUZZLE_Z + 0.3) / 2, METAL, 'z', 8],
    [0.1, 0.12, -0.055, 0, MUZZLE_Z - 0.06, DARK, 'z', 8], [0.1, 0.12, 0.055, 0, MUZZLE_Z - 0.06, DARK, 'z', 8],
  ]);
  return {
    spot, root, yaw, pitch, shield, column, barrels, barrelMat, bandMat, recoil: new Spring(9, 0.5, 0),
    aimYaw: spot.yaw, aimPitch: 0, heat: 0, hot: false, user: -1, band: '', smoke: 0,
  };
}

export function createTurretView() {
  const models: Model[] = [];
  const mats: StandardMaterial[] = [];
  /** fresh look of local gunners (remote ones come with the snapshots) */
  const localAim = new Map<number, { yaw: number; pitch: number }>();

  const mounted = (id: number) => models.findIndex((m) => m.user === id);

  const turn = (m: Model, yaw: number, pitch: number) => {
    m.aimYaw = yaw;
    m.aimPitch = clampPitch(pitch);
    m.yaw.rotation.y = yaw;
    m.pitch.rotation.x = m.aimPitch;
    const pivot = gunPivot(m.aimPitch);
    m.pitch.position.set(0, pivot.y, pivot.z);
    m.column.position.z = pivot.z;
    m.column.scaling.y = pivot.y - 0.12;
    m.shield.position.y = -shieldDrop(m.aimPitch);
  };

  const flash = (ctx: MgViewContext, m: Model) => {
    const p = turretMuzzle(m.spot, m.aimYaw, m.aimPitch);
    ctx.effects.spawn('fire', p, { x: Math.sin(m.aimYaw) * 2, y: 0.3, z: Math.cos(m.aimYaw) * 2 }, 0.18, 0.07, 0, 0);
    m.recoil.impulse(-2.6);
  };

  return {
    mounted,

    mount(ctx: MgViewContext) {
      (ctx.arena.turrets ?? []).forEach((spot, i) => {
        const m = buildModel(ctx.scene, mats, spot, i);
        turn(m, spot.yaw, 0);
        for (const mesh of m.root.getChildMeshes()) ctx.shadow.addShadowCaster(mesh, false);
        models.push(m);
      });
    },

    state(s: TurretState | undefined) {
      s?.forEach(([user, yaw, pitch, heat, hot], i) => {
        const m = models[i];
        if (!m) return;
        m.user = user;
        m.heat = heat;
        m.hot = !!hot;
        if (localAim.has(user)) return;
        m.aimYaw = yaw;
        if (user >= 0) m.aimPitch = pitch;
      });
    },

    event(ctx: MgViewContext, e: unknown) {
      const ev = e as TurretEvent;
      if (ev.k === 'tm') {
        const m = models[ev.i ?? -1];
        if (!m) return;
        if (m.user >= 0) localAim.delete(m.user);
        m.user = ev.id ?? -1;
        if (m.user >= 0 && !ctx.isLocal(m.user)) ctx.audio.play('equip', { at: { x: m.spot.x, y: m.spot.y + 1, z: m.spot.z }, gain: 0.9, pitch: 0.7 });
        return;
      }
      if (ev.k !== 's' || ev.w !== W_TURRET || !ev.o || !ev.r || ev.id === undefined) return;
      const m = models[mounted(ev.id)];
      const local = ctx.isLocal(ev.id);
      const eye = { x: ev.o[0], y: ev.o[1], z: ev.o[2] };
      for (const [dx, dy, dz, len] of ev.r) {
        const d = { x: dx, y: dy, z: dz };
        const end = { x: eye.x + dx * len, y: eye.y + dy * len, z: eye.z + dz * len };
        const from = m ? turretMuzzle(m.spot, m.aimYaw, m.aimPitch) : eye;
        const tx = end.x - from.x, ty = end.y - from.y, tz = end.z - from.z, tl = Math.hypot(tx, ty, tz) || 1;
        ctx.effects.bullet(from, { x: tx / tl, y: ty / tl, z: tz / tl }, tl, Color3.FromHexString('#ffb648'), 220);
        if (len < TURRET_WEAPON.range - 1 && ctx.effects.rayHit(eye, d, len + 0.1)) ctx.effects.impactWorld(eye, d, len);
      }
      if (m && !local) {
        flash(ctx, m);
        ctx.audio.play('mg', { at: turretMuzzle(m.spot, m.aimYaw, m.aimPitch), gain: 0.75, pitch: 0.68 + Math.random() * 0.06 });
      }
    },

    update(ctx: MgViewContext, dt: number) {
      for (const m of models) {
        if (m.user >= 0) {
          const local = localAim.get(m.user);
          if (local) turn(m, local.yaw, local.pitch);
          else if (!ctx.isLocal(m.user)) {
            const p = ctx.posOf(m.user) as { yaw?: number; pitch?: number } | undefined;
            const k = 1 - Math.exp(-25 * dt);
            turn(m, lerpAngle(m.yaw.rotation.y, p?.yaw ?? m.aimYaw, k), p?.pitch ?? m.aimPitch);
          }
        } else turn(m, m.aimYaw, m.aimPitch * Math.exp(-3 * dt));
        m.barrels.position.z = Math.max(-0.14, Math.min(0.02, m.recoil.update(dt)));
        const glow = Math.max(0, m.heat - 0.25) / 0.75;
        m.barrelMat.emissiveColor.set(glow * 0.95, glow * glow * 0.3, 0);
        const band = m.user >= 0 ? ctx.color(m.user) : YELLOW;
        if (band !== m.band) {
          m.band = band;
          const c = Color3.FromHexString(band);
          m.bandMat.diffuseColor = c;
          m.bandMat.emissiveColor = c.scale(0.45);
        }
        if (m.hot) {
          m.smoke -= dt;
          if (m.smoke <= 0) {
            m.smoke = 0.16;
            const p = turretMuzzle(m.spot, m.aimYaw, m.aimPitch);
            ctx.effects.spawn('smoke', p, { x: (Math.random() - 0.5) * 0.3, y: 0.35, z: (Math.random() - 0.5) * 0.3 }, 0.05, 0.6, -0.6, 1.5);
          }
        }
      }
    },

    /** one local player's part */
    seat() {
      let root: HTMLDivElement | null = null, prompt: HTMLDivElement | null = null;
      let gauge: HTMLDivElement | null = null, fill: HTMLDivElement | null = null, label: HTMLSpanElement | null = null, leave: HTMLDivElement | null = null;
      let heat = 0, hot = false, lastShot = -9, pressed = false, zoom = 0, me = -1;
      const kick = new Spring(12, 0.7, 0);

      /** the turret I could use from where I stand */
      const near = (sc: SeatContext) => {
        const p = sc.posOf(sc.myId);
        if (!p) return -1;
        let best = -1, bestD = Infinity;
        models.forEach((m, i) => {
          const d = turretReach(m.spot, p) + (m.user < 0 ? 0 : 0.5);
          if (d < bestD) { bestD = d; best = i; }
        });
        return best;
      };

      return {
        mount(sc: SeatContext) {
          me = sc.myId;
          if (typeof document === 'undefined') return;
          const div = (css: string, parent: HTMLElement) => { const d = document.createElement('div'); d.style.cssText = css; parent.append(d); return d; };
          root = div('position:absolute;inset:0;pointer-events:none;z-index:4;font-family:system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;', sc.hudRoot);
          prompt = div('position:absolute;top:60%;left:50%;transform:translateX(-50%);padding:6px 14px;border-radius:10px;background:rgba(14,20,36,0.75);font:700 16px system-ui,sans-serif;white-space:nowrap;display:none;', root);
          gauge = div('position:absolute;bottom:58px;left:50%;transform:translateX(-50%);width:260px;display:none;', root);
          leave = div('width:max-content;margin:0 auto 5px;padding:3px 10px;border-radius:8px;background:rgba(14,20,36,0.75);font:600 13px system-ui,sans-serif;white-space:nowrap;', gauge);
          setHint(leave, 'Geschütz · {E|X} verlassen');
          const bar = div('position:relative;height:16px;border-radius:8px;background:rgba(14,20,36,0.75);border:2px solid rgba(255,255,255,0.6);overflow:hidden;', gauge);
          fill = div('position:absolute;left:0;top:0;bottom:0;width:0;', bar);
          label = document.createElement('span');
          label.style.cssText = 'position:absolute;inset:0;text-align:center;font:800 11px/16px system-ui,sans-serif;letter-spacing:1px;';
          bar.append(label);
        },

        /** true: the button was for the turret */
        action(sc: SeatContext, a: MgAction): boolean {
          if (sc.playTime() < 0) return false;
          const on = mounted(sc.myId);
          if (a === 'use') {
            const i = on >= 0 ? on : near(sc);
            if (i < 0 || (on < 0 && models[i].user >= 0)) return false;
            sc.send({ use: 1 });
            return true;
          }
          if (on < 0) return false;
          if (a === 'fire') pressed = true;
          return true;
        },

        update(sc: SeatContext, dt: number, dead: boolean) {
          const t = sc.playTime();
          const playing = sc.meta().stage === 'play';
          const i = playing && !dead ? mounted(sc.myId) : -1;
          const m = models[i];
          if (m) {
            const { dir } = sc.eye();
            const aim = { yaw: Math.atan2(dir.x, dir.z), pitch: -Math.asin(Math.max(-1, Math.min(1, dir.y))) };
            localAim.set(sc.myId, aim);
            turn(m, aim.yaw, aim.pitch);
            // same heat rules as the server, for instant feedback; the server's values correct drift
            if (hot || t - lastShot > TURRET.coolDelay) heat = Math.max(0, heat - TURRET.cool * dt);
            if (m.hot && !hot) { hot = true; heat = Math.max(heat, m.heat); }
            else if (Math.abs(m.heat - heat) > 0.15 && t - lastShot > 0.3) heat = m.heat;
            if (hot && heat <= TURRET.resume) hot = false;
            if ((pressed || sc.fireHeld()) && !hot && t - lastShot >= TURRET_WEAPON.cooldown) {
              lastShot = t;
              heat = Math.min(1, heat + TURRET.heatPerShot);
              if (heat >= 1) { hot = true; sc.audio.play('shieldDown', { gain: 0.6, pitch: 0.6 }); }
              flash(sc, m);
              sc.audio.play('mg', { gain: 0.8, pitch: 0.68 + Math.random() * 0.06 });
              sc.rumble(0.3, 0.35, 75);
              kick.impulse(0.45);
            }
          } else {
            localAim.delete(sc.myId);
            heat = 0; hot = false;
          }
          pressed = false;
          const cam = sc.camera as UniversalCamera;
          cam.rotation.x -= kick.update(dt) * 0.6;
          zoom = Math.max(0, Math.min(1, zoom + (m && sc.aiming() ? dt : -dt) / 0.12));
          if (zoom > 0) cam.fov = cam.fov * (1 - zoom) + ZOOM_FOV * sc.view().fovScale * zoom;
          if (m) sc.hotbar(null);
          if (!root || !prompt || !gauge || !fill || !label) return;
          gauge.style.display = m ? '' : 'none';
          if (m) {
            fill.style.width = `${Math.round(heat * 100)}%`;
            fill.style.background = hot ? (Math.floor(t * 6) % 2 ? '#ff3b30' : '#ff7a3a') : heat > 0.7 ? '#ff7a3a' : '#f2c14e';
            const text = hot ? 'ÜBERHITZT' : 'HITZE';
            if (label.textContent !== text) label.textContent = text;
          }
          let hint = '';
          if (playing && !m && !dead) {
            const n = near(sc);
            if (n >= 0) hint = models[n].user < 0 ? '{E|X} Geschütz bedienen' : 'Geschütz besetzt';
          }
          prompt.style.display = hint ? '' : 'none';
          if (hint) setHint(prompt, hint);
        },

        dispose() {
          localAim.delete(me);
          root?.remove();
          root = prompt = gauge = fill = leave = null;
          label = null;
        },
      };
    },

    dispose() {
      for (const m of models) m.root.dispose();
      for (const m of mats) m.dispose();
      models.length = 0;
      mats.length = 0;
      localAim.clear();
    },
  };
}

export type TurretView = ReturnType<typeof createTurretView>;
