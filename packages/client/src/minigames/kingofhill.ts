import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3, type Scene } from '@babylonjs/core';
import { HILL_TOP, KOH, hillCenter, kingofhill } from '@party/shared/minigames/kingofhill.ts';
import type { MinigameView } from './types.ts';

interface KohState { h: number; n: number; o: number; c: number; s: number }

/** Hügelkönig: glowing marker + beam + floating crown on the active hill, punch fist, sounds. */
export function createKingofhillView(): MinigameView {
  let st: KohState = { h: 0, n: -1, o: -1, c: 0, s: KOH.phase };
  const own: (Mesh | TransformNode)[] = [];
  const mats: StandardMaterial[] = [];
  let marker: TransformNode | null = null;
  let ring: Mesh | null = null, disk: Mesh | null = null, beam: Mesh | null = null, crown: TransformNode | null = null;
  let nextRing: Mesh | null = null;
  let ringMat: StandardMaterial | null = null, diskMat: StandardMaterial | null = null, beamMat: StandardMaterial | null = null;
  let crownMat: StandardMaterial | null = null, nextMat: StandardMaterial | null = null;
  let fist: Mesh | null = null;
  let punchT = 1;
  /** local punch clock (seconds since our last accepted punch), drives the cooldown ring */
  let sincePunch = 9;
  let hitFlash = 0;
  let lastScore = 0;
  let markerPos = new Vector3(0, 0, 0);
  let t = 0;
  const cur = new Color3(1, 0.9, 0.4);
  const target = new Color3(1, 0.9, 0.4);
  const RED = new Color3(1, 0.2, 0.2), WHITE = new Color3(1, 1, 1);

  const glow = (scene: Scene, hex: string, alpha = 1) => {
    const m = new StandardMaterial('kohMat', scene);
    const c = Color3.FromHexString(hex);
    m.diffuseColor = c;
    m.emissiveColor = c;
    m.specularColor = Color3.Black();
    m.disableLighting = true;
    m.alpha = alpha;
    mats.push(m);
    return m;
  };

  return {
    mount(ctx) {
      const scene = ctx.scene;
      const top = HILL_TOP;
      const r = KOH.tiers[KOH.tiers.length - 1];
      marker = new TransformNode('kohMarker', scene);
      own.push(marker);
      ringMat = glow(scene, '#ffe066', 0.95);
      ring = MeshBuilder.CreateTorus('kohRing', { diameter: r * 2 + 0.1, thickness: 0.22, tessellation: 6 }, scene);
      ring.material = ringMat;
      ring.parent = marker;
      ring.position.y = 0.12;
      diskMat = glow(scene, '#ffe066', 0.35);
      disk = MeshBuilder.CreateCylinder('kohDisk', { diameter: r * 2 + 0.06, height: 0.08, tessellation: 6 }, scene);
      disk.material = diskMat;
      disk.parent = marker;
      disk.rotation.y = Math.PI / 6;
      disk.position.y = 0.04;
      beamMat = glow(scene, '#ffe066', 0.25);
      beamMat.backFaceCulling = false;
      beam = MeshBuilder.CreateCylinder('kohBeam', { diameterTop: r * 1.2, diameterBottom: r * 1.7, height: 40, tessellation: 6 }, scene);
      beam.material = beamMat;
      beam.parent = marker;
      beam.position.y = 20.1;
      beam.rotation.y = Math.PI / 6;
      // floating crown
      crownMat = glow(scene, '#ffd23f');
      crownMat.disableLighting = false;
      crownMat.emissiveColor = new Color3(0.55, 0.42, 0.05);
      crown = new TransformNode('kohCrown', scene);
      crown.parent = marker;
      crown.position.y = 5;
      crown.scaling.setAll(1.7);
      const band = MeshBuilder.CreateCylinder('kohCrownBand', { diameter: 1.1, height: 0.35, tessellation: 8 }, scene);
      band.material = crownMat;
      band.parent = crown;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const spike = MeshBuilder.CreateCylinder('kohSpike', { diameterTop: 0, diameterBottom: 0.3, height: 0.45, tessellation: 4 }, scene);
        spike.material = crownMat;
        spike.parent = crown;
        spike.position.set(Math.cos(a) * 0.48, 0.38, Math.sin(a) * 0.48);
        own.push(spike);
      }
      own.push(ring, disk, beam, crown, band);
      ctx.shadow.addShadowCaster(band, false);
      // "next hill" hint ring
      nextMat = glow(scene, '#ffffff', 0);
      nextRing = MeshBuilder.CreateTorus('kohNext', { diameter: r * 2 + 0.1, thickness: 0.16, tessellation: 6 }, scene);
      nextRing.material = nextMat;
      nextRing.isPickable = false;
      own.push(nextRing);
      // first-person fist for punches
      fist = MeshBuilder.CreateBox('kohFist', { width: 0.16, height: 0.16, depth: 0.22 }, scene);
      fist.material = glow(scene, ctx.color(ctx.myId) || '#ffcc99');
      (fist.material as StandardMaterial).disableLighting = false;
      fist.isPickable = false;
      fist.setEnabled(false);
      own.push(fist);
      for (const m of own) if (m instanceof Mesh) m.isPickable = false;
      const c = hillCenter(st.h);
      markerPos = new Vector3(c.x, top, c.z);
      marker.position.copyFrom(markerPos);
    },

    state(_ctx, s) {
      st = s as KohState;
    },

    event(ctx, e) {
      const ev = e as { k: string; h?: number; first?: boolean; id?: number; a?: number; v?: number[]; x?: number; y?: number; z?: number };
      if (ev.k === 'hill' && ev.h !== undefined) {
        st = { ...st, h: ev.h, o: -1, c: 0, n: -1 };
        if (!ev.first) ctx.audio.play('round', { gain: 0.8 });
      } else if (ev.k === 'take' && ev.id !== undefined) {
        if (ev.id === ctx.myId) ctx.audio.play('select', { gain: 0.7 });
      } else if (ev.k === 'punch' && ev.a !== undefined && ev.v) {
        const at = { x: ev.x ?? 0, y: ev.y ?? 0, z: ev.z ?? 0 };
        if (ev.a !== ctx.myId) ctx.audio.play('diceThrow', { at, gain: 0.5, pitch: 1.3 });
        if (ev.a === ctx.myId && ev.v.length) ctx.audio.play('hitMarker', { gain: 0.8 });
        for (const v of ev.v) {
          if (v === ctx.myId) {
            hitFlash = 1;
            ctx.audio.play('damage', { gain: 0.9 });
          } else {
            ctx.figure(v)?.hit(1.3);
            const p = ctx.posOf(v);
            ctx.audio.play('land', { at: p ?? at, gain: 0.9, pitch: 1.4 });
          }
        }
      }
    },

    action(ctx, a) {
      if (a !== 'fire') return;
      punchT = 0;
      if (sincePunch < KOH.punchCooldown) return; // still cooling down: the server ignores it too
      sincePunch = 0;
      ctx.audio.play('diceThrow', { gain: 0.8, pitch: 1.5 });
    },

    update(ctx, dt) {
      t += dt;
      sincePunch += dt;
      ctx.cooldown(Math.max(0, 1 - sincePunch / KOH.punchCooldown));
      hitFlash = Math.max(0, hitFlash - dt * 2.5);
      if (!marker || !ringMat || !diskMat || !beamMat || !ring || !crown || !nextRing || !nextMat) return;
      // marker glides to the active hill
      const c = hillCenter(st.h);
      const k = Math.min(1, dt * 6);
      markerPos.x += (c.x - markerPos.x) * k;
      markerPos.z += (c.z - markerPos.z) * k;
      markerPos.y = HILL_TOP;
      marker.position.copyFrom(markerPos);
      // color: owner color when held, flashing red when contested, gold when free
      if (st.c) {
        const blink = Math.sin(t * 14) > 0;
        target.copyFrom(blink ? RED : WHITE);
      } else if (st.o >= 0) target.copyFrom(Color3.FromHexString(ctx.color(st.o) || '#ffe066'));
      else target.set(1, 0.88, 0.4);
      Color3.LerpToRef(cur, target, Math.min(1, dt * 10), cur);
      ringMat.emissiveColor.copyFrom(cur);
      diskMat.emissiveColor.copyFrom(cur);
      beamMat.emissiveColor.copyFrom(cur);
      const pulse = 0.5 + 0.5 * Math.sin(t * (st.o >= 0 ? 6 : 3));
      diskMat.alpha = 0.45 + 0.3 * pulse;
      beamMat.alpha = 0.2 + 0.12 * pulse;
      ring.scaling.setAll(1 + 0.04 * pulse);
      crown.rotation.y += dt * 1.2;
      crown.position.y = 5 + Math.sin(t * 2) * 0.3;
      // hint on the next hill shortly before the switch
      if (st.n >= 0) {
        const n = hillCenter(st.n);
        nextRing.setEnabled(true);
        nextRing.position.set(n.x, HILL_TOP + 0.1, n.z);
        nextMat.alpha = 0.3 + 0.5 * (Math.sin(t * 10) > 0 ? 1 : 0);
      } else nextRing.setEnabled(false);
      // fist jab
      if (fist) {
        punchT += dt;
        const pt = punchT / 0.22;
        if (pt < 1) {
          const eye = ctx.eye();
          const d = eye.dir;
          const hl = Math.hypot(d.x, d.z) || 1;
          const rx = d.z / hl, rz = -d.x / hl; // right vector
          const reach = 0.35 + Math.sin(pt * Math.PI) * 0.45;
          fist.setEnabled(true);
          fist.position.set(eye.pos.x + d.x * reach + rx * 0.18, eye.pos.y + d.y * reach - 0.18, eye.pos.z + d.z * reach + rz * 0.18);
          fist.rotation.y = Math.atan2(d.x, d.z);
        } else fist.setEnabled(false);
      }
      // little coin blip while I'm scoring
      const my = ctx.meta().scores[ctx.myId] ?? 0;
      if (my > lastScore && my % 2 === 0) ctx.audio.play('coin', { gain: 0.18 });
      lastScore = my;
    },

    hud(ctx) {
      if (ctx.playTime() < 0) return `👑 ${KOH.names[st.h]} ist zuerst dran`;
      const left = Math.max(0, Math.ceil(st.s - ctx.playTime()));
      const sw = st.s < kingofhill.info.duration - 0.5 ? ` · Wechsel in ${left} s` : '';
      const hit = hitFlash > 0 ? '💥 ' : '';
      if (st.o === ctx.myId) return `${hit}👑 Du hältst den Hügel!${sw}`;
      if (st.c) return `${hit}⚔️ Umkämpft! Niemand punktet${sw}`;
      if (st.o >= 0) return `${hit}👑 ${ctx.name(st.o)} hält den ${KOH.names[st.h]}${sw}`;
      return `${hit}${KOH.names[st.h]} ist frei – los!${sw}`;
    },

    dispose(ctx) {
      for (const m of own) {
        if (m instanceof Mesh) ctx.shadow.removeShadowCaster(m, false);
        m.dispose();
      }
      for (const m of mats) m.dispose();
      own.length = 0;
      mats.length = 0;
      marker = null;
    },
  };
}
