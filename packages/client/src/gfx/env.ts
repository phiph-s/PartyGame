import { Color3, Vector3 } from '@babylonjs/core';

/** Light and sky of the current map, shared by the custom shaders (set by world/environment.ts). */
export const gfxEnv = {
  /** unit vector towards the sun */
  sunDir: new Vector3(0.45, 1, 0.32).normalize(),
  sunColor: new Color3(1, 0.95, 0.82),
  skyTop: new Color3(0.24, 0.56, 0.91),
  skyHorizon: new Color3(0.81, 0.92, 1),
  ground: new Color3(0.4, 0.36, 0.3),
  /** seconds since load (wind, flicker) */
  time: 0,
};
