import { Color3, MeshBuilder, Quaternion, StandardMaterial, Vector3 } from '@babylonjs/core';
import { BURG } from '@party/shared/maps/burg.ts';
import { damp } from '@party/shared/spring.ts';
import type { MapView, MapViewCtx } from './index.ts';

/** Burg: the drawbridge swings up when the gate closes (with chains to the gatehouse). */
export function createBurgView(ctx: MapViewCtx): Partial<MapView> {
  const { scene, shadow } = ctx;
  const deck = ctx.tagged.get('drawbridge');
  const RAISED = 1.32;
  let angle = 0, target = 0, first = true, shake = 0;
  const hinge = new Vector3(0, BURG.deckTop, BURG.hingeZ);
  if (deck) deck.setPivotPoint(hinge);

  const chainMat = new StandardMaterial('chainMat', scene);
  chainMat.diffuseColor = Color3.FromHexString('#3b3f4a');
  chainMat.specularColor = Color3.Black();
  const chains = [-1, 1].map((s) => {
    const m = MeshBuilder.CreateCylinder('chain', { height: 1, diameter: 0.09, tessellation: 5 }, scene);
    m.material = chainMat;
    m.isPickable = false;
    m.rotationQuaternion = new Quaternion();
    shadow.addShadowCaster(m, false);
    return { m, s };
  });
  const len = BURG.hingeZ - BURG.tipZ;
  const top = (s: number) => new Vector3(s * BURG.bridgeHalfW * 0.9, BURG.plateau + 4.6, BURG.hingeZ + 0.1);
  const up = new Vector3(0, 1, 0), dir = new Vector3();

  const place = () => {
    if (deck) deck.rotation.x = angle;
    // chain from the deck tip to the gatehouse
    const tipY = BURG.deckTop + Math.sin(angle) * len, tipZ = BURG.hingeZ - Math.cos(angle) * len;
    for (const c of chains) {
      const a = new Vector3(c.s * BURG.bridgeHalfW * 0.9, tipY, tipZ), b = top(c.s);
      b.subtractToRef(a, dir);
      const l = dir.length();
      c.m.position.copyFrom(a.add(b).scale(0.5));
      c.m.scaling.set(1, l, 1);
      Quaternion.FromUnitVectorsToRef(up, dir.normalize(), c.m.rotationQuaternion!);
    }
  };
  place();

  return {
    setBlocked(b) {
      target = b.includes(BURG.gate) ? RAISED : 0;
      if (first) { angle = target; first = false; place(); }
    },
    update(dt, t) {
      if (shake > 0 && deck) { shake = Math.max(0, shake - dt); deck.position.y = Math.sin(t * 60) * 0.12 * shake; }
      if (angle === target) return;
      // heavy: slow ease, a little clunk at the end
      angle = damp(angle, target, 1.6, dt);
      if (Math.abs(angle - target) < 0.004) { angle = target; shake = 0.3; }
      place();
    },
    dispose() {
      for (const c of chains) { shadow.removeShadowCaster(c.m); c.m.dispose(); }
      chainMat.dispose();
      if (deck) deck.setPivotPoint(Vector3.Zero());
    },
  };
}

