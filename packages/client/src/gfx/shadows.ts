import {
  Matrix, ShadowGenerator, Vector3, type AbstractMesh, type Camera, type DirectionalLight, type Scene,
} from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { quality } from './quality.ts';

/*
 * The sun's shadow map.
 *
 * Coverage: only the layer the players are in (island or sky arena) and at most a window around
 * them, so a shadow texel stays a few centimetres. (Fitting all casters at once spread 2048 texels
 * over ~200 m, which showed up as stripes across every lit face.)
 *
 * Acne: only back faces go into the map. Lit faces never compare against themselves, so no depth or
 * normal bias tuning per map; the faces that do are unlit anyway.
 */

/** meshes and cameras above this belong to the sky arenas */
const ARENA_Y = ARENA_ORIGIN.y - 30;
/** half size of the covered window around the players (m) */
const HALF = 48;

export function createSunShadow(scene: Scene, sun: DirectionalLight) {
  const shadow = new ShadowGenerator(quality === 'low' ? 2048 : 4096, sun);
  if (quality === 'ultra') {
    // contact hardening: sharp where things touch, softer with distance
    shadow.useContactHardeningShadow = true;
    shadow.contactHardeningLightSizeUVRatio = 0.012;
    shadow.filteringQuality = ShadowGenerator.QUALITY_HIGH;
  } else {
    shadow.usePercentageCloserFiltering = true;
    shadow.filteringQuality = quality === 'high' ? ShadowGenerator.QUALITY_HIGH : ShadowGenerator.QUALITY_MEDIUM;
  }
  shadow.forceBackFacesOnly = true;
  shadow.normalBias = 0;
  shadow.frustumEdgeFalloff = 0.08;
  shadow.setDarkness(quality === 'low' ? 0.35 : 0.16);
  sun.autoUpdateExtends = false;

  const view = new Matrix();
  const p = new Vector3(), lo = new Vector3(), hi = new Vector3(), flo = new Vector3(), fhi = new Vector3();
  const fwd = new Vector3();

  const extend = (min: Vector3, max: Vector3, v: Vector3) => { min.minimizeInPlace(v); max.maximizeInPlace(v); };

  function bounds(casters: AbstractMesh[], arena: boolean) {
    lo.setAll(Infinity); hi.setAll(-Infinity);
    for (const m of casters) {
      if (!m || !m.isEnabled()) continue;
      const box = m.getBoundingInfo().boundingBox;
      if (box.centerWorld.y > ARENA_Y !== arena) continue;
      for (const c of box.vectorsWorld) {
        Vector3.TransformCoordinatesToRef(c, view, p);
        extend(lo, hi, p);
      }
    }
  }

  /** window along one light-space axis: stable size, snapped to whole texels (no shimmer while moving) */
  function axis(min: number, max: number, fmin: number, fmax: number): [number, number] {
    const want = Math.ceil((max - min) / 4) * 4;
    const size = Math.min(want, Math.max(HALF * 2, Math.ceil((fmax - fmin) / 8) * 8));
    const mid = size >= want ? (min + max) / 2 : Math.min(max - size / 2, Math.max(min + size / 2, (fmin + fmax) / 2));
    const texel = size / shadow.mapSize;
    const c = Math.round(mid / texel) * texel;
    return [c - size / 2, c + size / 2];
  }

  sun.customProjectionMatrixBuilder = (viewMatrix, renderList, result) => {
    view.copyFrom(viewMatrix);
    const cameras: Camera[] = scene.activeCameras?.length ? scene.activeCameras : scene.activeCamera ? [scene.activeCamera] : [];
    const arena = !!cameras[0] && cameras[0].globalPosition.y > ARENA_Y;
    bounds(renderList as AbstractMesh[], arena);
    if (!(hi.x > lo.x)) bounds(renderList as AbstractMesh[], !arena);
    if (!(hi.x > lo.x)) return;
    // where the players are and a bit ahead of where they look
    flo.setAll(Infinity); fhi.setAll(-Infinity);
    for (const cam of cameras) {
      if (cam.name === 'pip') continue;
      cam.getDirectionToRef(Vector3.Forward(), fwd);
      fwd.y = 0;
      fwd.normalize().scaleInPlace(HALF * 0.4).addInPlace(cam.globalPosition);
      Vector3.TransformCoordinatesToRef(fwd, view, p);
      extend(flo, fhi, p);
    }
    if (!(fhi.x >= flo.x)) { flo.copyFrom(lo); fhi.copyFrom(hi); }
    flo.x -= HALF; flo.y -= HALF; fhi.x += HALF; fhi.y += HALF;
    const [l, r] = axis(lo.x, hi.x, flo.x, fhi.x);
    const [b, t] = axis(lo.y, hi.y, flo.y, fhi.y);
    const near = Math.floor(lo.z) - 2, far = Math.ceil(hi.z) + 2;
    sun.shadowMinZ = near;
    sun.shadowMaxZ = far;
    shadow.bias = 0.012 / (far - near);
    const engine = scene.getEngine();
    const rev = engine.useReverseDepthBuffer;
    Matrix.OrthoOffCenterLHToRef(l, r, b, t, rev ? far : near, rev ? near : far, result, engine.isNDCHalfZRange);
  };

  return {
    shadow,
    /** once per frame, before rendering */
    update() { sun.forceProjectionMatrixCompute(); },
  };
}
