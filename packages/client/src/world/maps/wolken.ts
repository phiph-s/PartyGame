import { Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, type InstancedMesh } from '@babylonjs/core';
import { WOLKEN } from '@party/shared/maps/wolken.ts';
import { damp } from '@party/shared/spring.ts';
import { bake, paint } from '../environment.ts';
import type { MapView, MapViewCtx } from './index.ts';

/*
 * Wolkeninseln: a sea of clouds below, clouds drifting past at island height (faster during a
 * wind gust), and the Wackelsteg that sways and collapses plank by plank when its gate closes.
 */

function hash(n: number) { const s = Math.sin(n * 57.3) * 43758.5453; return s - Math.floor(s); }

export function createWolkenView(ctx: MapViewCtx): Partial<MapView> {
  const { scene, shadow } = ctx;
  const disposables: { dispose(): void }[] = [];

  const cloudMat = new StandardMaterial('seaCloudMat', scene);
  cloudMat.diffuseColor = Color3.White();
  cloudMat.emissiveColor = new Color3(0.62, 0.66, 0.72);
  cloudMat.specularColor = Color3.Black();
  disposables.push(cloudMat);

  // ---- cloud sea ----
  const parts: Mesh[] = [];
  for (let i = 0; i < 260; i++) {
    const a = hash(i) * Math.PI * 2, d = Math.sqrt(hash(i + 0.5)) * 190;
    const m = MeshBuilder.CreateIcoSphere('seaPuff', { radius: 1, subdivisions: 1 }, scene);
    const s = 5 + hash(i + 3) * 9;
    parts.push(bake(paint(m, Color3.White(), 0.05), Math.cos(a) * d, -3 + hash(i + 7) * 3, Math.sin(a) * d, hash(i + 9) * 6, s * 1.4, s * 0.55, s));
  }
  // flat cloud floor under the puffs (nothing below the islands but clouds)
  const floor = MeshBuilder.CreateDisc('cloudFloor', { radius: 600, tessellation: 24 }, scene);
  floor.rotation.x = Math.PI / 2;
  floor.bakeCurrentTransformIntoVertices();
  parts.push(bake(paint(floor, Color3.FromHexString('#e6eef8'), 0.02), 0, -2.2, 0));
  const sea = Mesh.MergeMeshes(parts, true, true)!;
  sea.material = cloudMat;
  sea.isPickable = false;
  const seaPivot = new TransformNode('seaPivot', scene);
  sea.parent = seaPivot;
  disposables.push(sea, seaPivot);

  // ---- drifting clouds at island height (instances of one cloud) ----
  const puffs: Mesh[] = [];
  for (let j = 0; j < 4; j++) {
    const m = MeshBuilder.CreateIcoSphere('puff', { radius: 1, subdivisions: 1 }, scene);
    puffs.push(bake(paint(m, Color3.White(), 0.04), (j - 1.5) * 2.4, hash(j) * 0.8, hash(j + 2) * 1.5, j, 2.4, 1.4, 1.9));
  }
  const cloud = Mesh.MergeMeshes(puffs, true, true)!;
  cloud.material = cloudMat;
  cloud.isPickable = false;
  cloud.setEnabled(false);
  disposables.push(cloud);
  const drift: { m: InstancedMesh; x: number; y: number; z: number; s: number; v: number }[] = [];
  for (let i = 0; i < 12; i++) {
    const m = cloud.createInstance('driftCloud');
    m.setEnabled(true);
    const s = 1 + hash(i + 40) * 1.6;
    m.scaling.setAll(s);
    drift.push({ m, x: (hash(i + 20) - 0.5) * 300, y: 2 + hash(i + 21) * 30, z: (hash(i + 22) - 0.5) * 300, s, v: 1.5 + hash(i + 23) * 2 });
  }
  let gust = 0;

  // ---- wobbly walkway ----
  const planks = [...ctx.tagged.entries()].filter(([k]) => k.startsWith('wobbly:')).map(([k, m]) => {
    const i = Number(k.split(':')[1]);
    m.computeWorldMatrix(true);
    const c = m.getBoundingInfo().boundingBox.centerWorld.clone();
    m.setPivotPoint(c);
    return { m, i, c, drop: 0, vy: 0, spin: 0, delay: 0 };
  }).sort((a, b) => a.i - b.i);
  let broken = false, first = true;

  return {
    setBlocked(b) {
      const now = b.includes(WOLKEN.gate);
      if (now === broken && !first) return;
      broken = now;
      const mid = (planks.length - 1) / 2;
      for (const p of planks) {
        // breaks from the middle outwards, rebuilds from the ends inwards
        p.delay = first ? 0 : now ? Math.abs(p.i - mid) * 0.09 : (mid - Math.abs(p.i - mid)) * 0.08;
        p.vy = 0;
        if (first) { p.drop = now ? -60 : 0; p.m.setEnabled(!now); }
        else if (!now) { p.drop = -9; p.m.setEnabled(true); }
      }
      first = false;
    },
    onEvent(e) { if (e.k === 'mapFx' && e.fx === 'wind') gust = 1; },
    update(dt, t) {
      seaPivot.rotation.y += dt * 0.006;
      gust = Math.max(0, gust - dt * 0.3);
      for (const c of drift) {
        c.x += dt * c.v * (1 + gust * 10);
        if (c.x > 160) c.x -= 320;
        c.m.position.set(c.x, c.y + Math.sin(t * 0.2 + c.s) * 0.5, c.z);
      }
      for (const p of planks) {
        if (broken) {
          if (p.delay > 0) { p.delay -= dt; p.m.rotation.z = Math.sin(t * 30 + p.i) * 0.06; continue; }
          if (p.drop <= -60) continue;
          p.vy -= 22 * dt;
          p.drop += p.vy * dt;
          p.spin += dt * (1.5 + (p.i % 3));
          p.m.rotation.set(p.spin * 0.7, 0, p.spin * (p.i % 2 ? 1 : -1));
          if (p.drop <= -60) p.m.setEnabled(false);
        } else {
          if (p.delay > 0) { p.delay -= dt; continue; }
          p.drop = damp(p.drop, 0, 5, dt);
          p.spin = damp(p.spin, 0, 5, dt);
          // gentle sway, stronger in the middle of the walkway
          const k = 1 - Math.abs(p.i / Math.max(1, planks.length - 1) - 0.5) * 2;
          p.m.rotation.set(p.spin * 0.7, 0, Math.sin(t * 2.3 + p.i * 0.5) * 0.035 * k * (1 + gust * 3));
          p.drop += Math.sin(t * 3.1 + p.i * 0.7) * 0.0006 * k;
        }
        p.m.position.y = p.drop + (broken ? 0 : Math.sin(t * 2.3 + p.i * 0.5) * 0.05 * (1 - Math.abs(p.i / Math.max(1, planks.length - 1) - 0.5) * 2));
      }
    },
    dispose() {
      for (const p of planks) shadow.removeShadowCaster(p.m);
      for (const d of disposables) d.dispose();
    },
  };
}


