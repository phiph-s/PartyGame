import { ARENA_ORIGIN } from './minigames/types.ts';

/*
 * Award ceremony: a floating stage where the minigame arenas usually are.
 * The server puts the players on these spots (frozen), clients build the stage and
 * film it. Players face +Z (yaw 0), the camera looks at them from +Z.
 */

export const STAGE = { x: ARENA_ORIGIN.x, y: ARENA_ORIGIN.y, z: ARENA_ORIGIN.z, radius: 9 } as const;

/** podium block heights for places 1..3 */
export const PODIUM_HEIGHTS = [1.6, 1.1, 0.7] as const;
const BLOCK_X = [0, 2.3, -2.3]; // seen from the camera (+Z looking -Z): 2nd left, 3rd right

/** capsule-center positions for places 1..8 (index = place - 1) */
export function podiumSpot(place: number): { x: number; y: number; z: number } {
  const stand = 0.92; // capsule center above the surface
  if (place < 3) return { x: STAGE.x + BLOCK_X[place], y: STAGE.y + PODIUM_HEIGHTS[place] + stand, z: STAGE.z };
  // the rest stand on the stage floor, left and right of the podium
  const k = place - 3; // 0..4
  const side = k % 2 === 0 ? -1 : 1;
  const row = Math.floor(k / 2);
  return { x: STAGE.x + side * (4.6 + row * 1.6), y: STAGE.y + stand, z: STAGE.z + 0.6 + row * 0.5 };
}

export function podiumBlockX(place: number) { return STAGE.x + BLOCK_X[place]; }
