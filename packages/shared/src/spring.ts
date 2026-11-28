/**
 * Damped springs for procedural animation. Unlike tweens they react to a new
 * target immediately (no waiting for a curve to finish), which is what makes
 * motion feel snappy instead of mushy.
 *
 * freq: oscillations per second (higher = tighter)
 * zeta: damping ratio (1 = critical, <1 = overshoot/bounce)
 */
export class Spring {
  x: number;
  v = 0;
  target: number;
  freq: number;
  zeta: number;

  constructor(freq: number, zeta: number, initial = 0) {
    this.freq = freq;
    this.zeta = zeta;
    this.x = initial;
    this.target = initial;
  }

  update(dt: number): number {
    const w = this.freq * 2 * Math.PI;
    // substep for stability at low frame rates
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = w * w * (this.target - this.x) - 2 * this.zeta * w * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }

  impulse(dv: number) { this.v += dv; }
  snap(x: number) { this.x = x; this.target = x; this.v = 0; }
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Frame-rate independent exponential approach. */
export const damp = (a: number, b: number, lambda: number, dt: number) => lerp(a, b, 1 - Math.exp(-lambda * dt));
