import { Camera, UniversalCamera, Vector3, Viewport, type Scene } from '@babylonjs/core';
import { damp } from '@party/shared/spring.ts';
import type { RemoteView } from './remotes.ts';

/*
 * Picture-in-picture spectator camera: while someone else is on the move, a small
 * over-the-shoulder view follows them (walking, hopping, aiming items).
 * Rendered as a second active camera into a corner viewport.
 */

const WIDTH_FRAC = 0.3, MAX_W = 440, MARGIN = 16, BOTTOM = 18;

export class PipCamera {
  readonly camera: UniversalCamera;
  private scene: Scene;
  private main: Camera;
  private frame: HTMLElement;
  private label: HTMLElement;
  private target = new Vector3();
  private shown = false;
  private targetId = -1;
  enabled = true;

  constructor(scene: Scene, main: Camera) {
    this.scene = scene;
    this.main = main;
    const cam = new UniversalCamera('pip', new Vector3(0, 10, 0), scene);
    cam.inputs.clear();
    cam.minZ = 0.1;
    cam.maxZ = 600;
    cam.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
    cam.fov = 1.35;
    cam.layerMask = 0x0fffffff; // world only, no first-person viewmodel
    this.camera = cam;
    this.frame = document.getElementById('pip')!;
    this.label = document.getElementById('pip-label')!;
    this.layout();
    window.addEventListener('resize', () => this.layout());
  }

  /** Keep the 3D viewport and the DOM frame in the same spot. */
  private layout() {
    const W = window.innerWidth, H = window.innerHeight;
    const w = Math.min(MAX_W, W * WIDTH_FRAC), h = (w * 9) / 16;
    this.camera.viewport = new Viewport((W - MARGIN - w) / W, BOTTOM / H, w / W, h / H);
    Object.assign(this.frame.style, { width: `${w}px`, height: `${h}px`, right: `${MARGIN}px`, bottom: `${BOTTOM}px` });
  }

  /** Follow `v` (another player's interpolated state); null hides the view. */
  update(dt: number, id: number, v: RemoteView | undefined, name: string, color: string) {
    const show = this.enabled && !!v;
    if (show !== this.shown) {
      this.shown = show;
      this.scene.activeCameras = show ? [this.main, this.camera] : [this.main];
      this.frame.hidden = !show;
    }
    if (!show || !v) { this.targetId = -1; return; }
    if (id !== this.targetId) {
      this.label.textContent = `📺 ${name}`;
      this.frame.style.setProperty('--c', color);
    }
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    // over the right shoulder, a bit above, looking where they look
    const want = new Vector3(v.x - fx * 3.4 + fz * 0.7, v.y + 1.7, v.z - fz * 3.4 - fx * 0.7);
    const look = new Vector3(v.x + fx * 6, v.y + 0.9 - Math.sin(v.pitch) * 6, v.z + fz * 6);
    const snap = id !== this.targetId;
    this.targetId = id;
    const cam = this.camera;
    if (snap) { cam.position.copyFrom(want); this.target.copyFrom(look); }
    else {
      cam.position.set(damp(cam.position.x, want.x, 7, dt), damp(cam.position.y, want.y, 7, dt), damp(cam.position.z, want.z, 7, dt));
      this.target.set(damp(this.target.x, look.x, 9, dt), damp(this.target.y, look.y, 9, dt), damp(this.target.z, look.z, 9, dt));
    }
    cam.setTarget(this.target);
  }
}
