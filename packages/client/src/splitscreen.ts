import { Camera, UniversalCamera, Vector3, Viewport, type Scene } from '@babylonjs/core';
import type { Vec3 } from '@party/shared/items.ts';
import { damp } from '@party/shared/spring.ts';
import { WORLD_LAYERS } from './rig.ts';
import type { Seat } from './seat.ts';
import type { buildEnvironment } from './world/environment.ts';

/*
 * Split-screen layout: one renderer, one canvas, one camera viewport + HUD container per local player.
 *  1 view: full screen (exactly the single-player setup)
 *  2 views: top / bottom halves (wide views suit first person better than tall slivers)
 *  3-4 views: 2x2 grid; with 3 players the 4th quadrant is an overview camera of the action
 * HUD containers are positioned over their viewport and scaled down in small views; FOV and
 * viewmodel placement adapt to each viewport's aspect ratio.
 */

type Env = ReturnType<typeof buildEnvironment>;

/** x, y (from the top), w, h as fractions of the screen, by number of views */
const LAYOUTS: Record<number, [number, number, number, number][]> = {
  1: [[0, 0, 1, 1]],
  2: [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]],
  4: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
};
const BASE_FOV = (100 * Math.PI) / 180; // the rig's horizontal first-person FOV
/** vertical FOV of the normal first-person view on a 16:9 screen */
const BASE_VFOV = 2 * Math.atan(Math.tan(BASE_FOV / 2) / (16 / 9));
const MAX_SPLIT_FOV = (115 * Math.PI) / 180;

/** FOV multiplier for a split view: very wide views keep (most of) the 16:9 vertical FOV instead of the horizontal */
function splitFovScale(aspect: number) {
  if (aspect <= 16 / 9) return 1;
  return Math.min(MAX_SPLIT_FOV, 2 * Math.atan(Math.tan(BASE_VFOV / 2) * aspect)) / BASE_FOV;
}

export class SplitScreen {
  private scene: Scene;
  private env: Env;
  private seatsEl: HTMLElement;
  private key = '';
  private overview: UniversalCamera | null = null;
  private overviewLabel: HTMLElement | null = null;
  private overviewTarget = new Vector3();
  private overviewT = 0;
  private overviewOn = false;

  constructor(scene: Scene, env: Env, seatsEl: HTMLElement) {
    this.scene = scene;
    this.env = env;
    this.seatsEl = seatsEl;
  }

  /** Seat viewports, HUD containers and FOV (cheap when nothing changed). `full`: one full-screen view (ceremony, menu). */
  layout(seats: Seat[], full: boolean) {
    const n = full ? 1 : seats.length;
    const W = window.innerWidth, H = window.innerHeight;
    const key = `${n}|${W}x${H}|${seats.map((s) => s.index).join(',')}`;
    if (key === this.key) return;
    this.key = key;
    const rects = LAYOUTS[n === 3 ? 4 : n];
    seats.forEach((s, i) => {
      const r = rects[i];
      s.root.hidden = !r; // ceremony with several players: only the primary's HUD
      if (!r) return;
      const [x, y, w, h] = r;
      s.rig.camera.viewport = new Viewport(x, 1 - y - h, w, h);
      s.split = n > 1;
      s.root.classList.toggle('split', n > 1);
      if (n === 1) {
        s.root.removeAttribute('style');
        s.rig.fovScale = 1;
        s.rig.vmX = s.rig.vmY = 1;
        return;
      }
      const pw = w * W, ph = h * H;
      // shrink the HUD in small views (container units / fixed positions follow the unscaled box)
      const k = Math.max(0.55, Math.min(1, pw / 1280, ph / 760));
      Object.assign(s.root.style, { left: `${x * W}px`, top: `${y * H}px`, width: `${pw / k}px`, height: `${ph / k}px`, transform: `translateZ(0) scale(${k})` });
      const aspect = pw / ph, fs = splitFovScale(aspect);
      s.rig.fovScale = fs;
      const tanH = Math.tan((BASE_FOV * fs) / 2);
      s.rig.vmX = tanH / Math.tan(BASE_FOV / 2);
      s.rig.vmY = tanH / aspect / Math.tan(BASE_VFOV / 2);
    });
    this.overviewOn = n === 3;
    if (n === 3) {
      const cam = this.ensureOverview(), [x, y, w, h] = rects[3];
      cam.viewport = new Viewport(x, 1 - y - h, w, h);
      Object.assign(this.overviewLabel!.style, { left: `${x * W + 10}px`, top: `${(y + h) * H - 40}px` });
    }
    if (this.overviewLabel) this.overviewLabel.hidden = n !== 3;
  }

  /** Cameras to render: `fixed` (one full-screen view, maybe + PiP) or every seat's view. Only reassigned on change. */
  setCameras(seats: Seat[], fixed: Camera[] | null) {
    let want = fixed;
    if (!want) {
      want = seats.map((s) => s.rig.camera);
      if (seats.length === 3) want.push(this.ensureOverview());
      // post-process targets sized to the viewport: each view only shades its own pixels
      for (const c of want) this.env.fitPostToViewport(c);
    }
    const cur = this.scene.activeCameras ?? [];
    if (cur.length !== want.length || want.some((c, i) => cur[i] !== c)) this.scene.activeCameras = want;
  }

  /** 3 players: slow orbit around `target().at` (wide: a whole minigame arena) */
  updateOverview(dt: number, target: () => { at: Vec3; wide: boolean }) {
    const cam = this.overview;
    if (!cam || !this.overviewOn) return;
    const { at, wide } = target();
    this.overviewT += dt;
    const radius = wide ? 36 : 16, height = wide ? 16 : 11;
    const t = this.overviewTarget, k = 1 - Math.exp(-3 * dt);
    t.x += (at.x - t.x) * k;
    t.y += (at.y - t.y) * k;
    t.z += (at.z - t.z) * k;
    const a = this.overviewT * 0.12;
    cam.position.set(t.x + Math.sin(a) * radius, damp(cam.position.y, t.y + height, 4, dt), t.z + Math.cos(a) * radius);
    cam.setTarget(t);
  }

  private ensureOverview(): UniversalCamera {
    if (!this.overview) {
      const cam = new UniversalCamera('overview', new Vector3(0, 20, 0), this.scene);
      cam.inputs.clear();
      cam.minZ = 0.1;
      cam.maxZ = 900;
      cam.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
      cam.fov = 1.35;
      cam.layerMask = WORLD_LAYERS; // world + every figure, no viewmodels
      this.env.addCamera(cam);
      this.overview = cam;
      const label = document.createElement('div');
      label.className = 'seat-label';
      label.textContent = '📺 Übersicht';
      this.seatsEl.after(label);
      this.overviewLabel = label;
    }
    return this.overview;
  }
}
