import { Camera, UniversalCamera, Vector3, Viewport, type Mesh, type Scene } from '@babylonjs/core';
import type { ItemId } from '@party/shared/items.ts';
import { eyeHeight } from '@party/shared/movement.ts';
import { createHeldItemModel, PIP_CAMERA_MASK, PIP_GUN_LAYER } from './rig.ts';
import { damp } from '@party/shared/spring.ts';
import type { RemoteView } from './remotes.ts';

/*
 * Picture-in-picture spectator camera: while someone else is on the move, a small window
 * shows THEIR first-person view (incl. the item in their hands, zoom and rifle scope).
 * Rendered as a second active camera into a corner viewport (main adds it while `shown`).
 * Only used with a single local player (split-screen turns it off).
 */

/** 30% of the screen width (WQHD: ~770 px), but never taller than 40% of the screen */
const WIDTH_FRAC = 0.3, MAX_H_FRAC = 0.4, MIN_W = 260, MARGIN = 16, BOTTOM = 18;
const BASE_FOV = 1.6; // horizontal, a bit wider than the main view: small window

export class PipCamera {
  readonly camera: UniversalCamera;
  private scene: Scene;
  private frame: HTMLElement;
  private label: HTMLElement;
  /** the PiP window is up: main renders this camera after the seat camera */
  shown = false;
  private targetId = -1;
  private guns = new Map<ItemId, Mesh | null>();
  private gun: Mesh | null = null;
  private zoom = 0;
  private scopeEl: HTMLElement;
  enabled = true;

  constructor(scene: Scene) {
    this.scene = scene;
    const cam = new UniversalCamera('pip', new Vector3(0, 10, 0), scene);
    cam.inputs.clear();
    cam.minZ = 0.1;
    cam.maxZ = 600;
    cam.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
    cam.fov = BASE_FOV;
    cam.layerMask = PIP_CAMERA_MASK; // world (minus the watched figure) + PiP gun
    this.camera = cam;
    this.frame = document.getElementById('pip')!;
    this.label = document.getElementById('pip-label')!;
    this.scopeEl = document.getElementById('pip-scope')!;
    this.layout();
    window.addEventListener('resize', () => this.layout());
  }

  /** Keep the 3D viewport and the DOM frame in the same spot. */
  private layout() {
    const W = window.innerWidth, H = window.innerHeight;
    const w = Math.max(Math.min(MIN_W, W - 2 * MARGIN), Math.min(W * WIDTH_FRAC, (H * MAX_H_FRAC * 16) / 9)), h = (w * 9) / 16;
    this.camera.viewport = new Viewport((W - MARGIN - w) / W, BOTTOM / H, w / W, h / H);
    Object.assign(this.frame.style, { width: `${w}px`, height: `${h}px`, right: `${MARGIN}px`, bottom: `${BOTTOM}px` });
  }

  /** Follow `v` (another player's interpolated state); null hides the view. */
  update(dt: number, id: number, v: RemoteView | undefined, name: string, color: string, aim: { item: ItemId | null; ads: boolean } | null) {
    const show = this.enabled && !!v;
    if (show !== this.shown) {
      this.shown = show;
      this.frame.hidden = !show;
    }
    if (!show || !v) {
      this.targetId = -1;
      this.gun?.setEnabled(false); this.gun = null;
      this.scopeEl.hidden = true;
      return;
    }
    if (id !== this.targetId) {
      this.label.textContent = `📺 ${name}`;
      this.frame.style.setProperty('--c', color);
    }
    this.targetId = id;
    // first person: their eye, their look direction (interpolated like their figure)
    const cam = this.camera;
    cam.position.set(v.x, v.y + eyeHeight(v), v.z);
    cam.rotation.set(v.pitch, v.yaw, 0);
    // held item + aim-down-sights
    const item = aim?.item ?? null;
    const want = item ? this.gunFor(item) : null;
    if (want !== this.gun) { this.gun?.setEnabled(false); this.gun = want; this.gun?.setEnabled(true); }
    const adsTarget = aim?.ads ? 1 : 0;
    this.zoom = damp(this.zoom, adsTarget, 14, dt);
    const zoomFov = item === 'rifle' ? 0.32 : item === 'magnet' ? 0.73 : 1.33;
    cam.fov = BASE_FOV + (zoomFov - BASE_FOV) * this.zoom;
    const scoped = item === 'rifle' && this.zoom > 0.75;
    this.scopeEl.hidden = !scoped;
    if (this.gun) {
      this.gun.isVisible = !scoped;
      const z = this.zoom;
      this.gun.position.set(0.2 * (1 - z), -0.19 * (1 - z) - 0.115 * z, 0.38 - z * 0.06);
      this.gun.rotation.set(0, -0.06 * (1 - z), 0);
    }
  }

  private gunFor(item: ItemId): Mesh | null {
    if (!this.guns.has(item)) {
      const m = createHeldItemModel(this.scene, item);
      if (m) {
        m.parent = this.camera;
        m.layerMask = PIP_GUN_LAYER;
        m.renderingGroupId = 1;
        m.isPickable = false;
        m.setEnabled(false);
      }
      this.guns.set(item, m);
    }
    return this.guns.get(item)!;
  }
}
