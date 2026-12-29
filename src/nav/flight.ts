/** Smooth long-distance travel after van Wijk & Nuij (2003): the path rises just high
 *  enough to keep the destination comprehensible, at constant perceived speed. */
import { dirToLatLon, latLonToDir, wrapAngle } from '../core/geo';
import { angleBetween, clamp, lerp, slerpDir, smoothstep, type Vec3 } from '../core/math';
import type { CameraState } from './cameraModel';

const RHO = 1.35;

export class Flight {
  private readonly a: Vec3;
  private readonly b: Vec3;
  private readonly u1: number;
  private readonly S: number;
  private readonly r0: number;
  readonly duration: number;
  elapsed = 0;

  constructor(readonly from: CameraState, readonly to: CameraState, radius: number, pace = 1) {
    this.a = latLonToDir(from.lat, from.lon);
    this.b = latLonToDir(to.lat, to.lon);
    this.u1 = Math.max(1e-3, angleBetween(this.a, this.b) * radius);
    const w0 = from.range;
    const w1 = to.range;
    const p2 = RHO * RHO;
    const p4 = p2 * p2;
    const near = this.u1 < 1e-3 * Math.min(w0, w1);
    if (near) {
      this.r0 = NaN;
      this.S = Math.abs(Math.log(w1 / w0)) / RHO;
    } else {
      const d = w1 * w1 - w0 * w0;
      const b0 = (d + p4 * this.u1 * this.u1) / (2 * w0 * p2 * this.u1);
      const b1 = (d - p4 * this.u1 * this.u1) / (2 * w1 * p2 * this.u1);
      this.r0 = -Math.asinh(b0);
      this.S = (-Math.asinh(b1) - this.r0) / RHO;
    }
    this.duration = clamp((1.5 + this.S * 1.15) / pace, 1.1, 40);
  }

  get done(): boolean {
    return this.elapsed >= this.duration;
  }

  /** Advances and writes the interpolated camera into `out`. */
  step(dt: number, out: CameraState): void {
    this.elapsed = Math.min(this.duration, this.elapsed + dt);
    this.sample(this.elapsed / this.duration, out);
  }

  sample(t: number, out: CameraState): void {
    // Quintic ease: zero velocity and acceleration at both ends.
    const e = t * t * t * (t * (t * 6 - 15) + 10);
    const s = e * this.S;
    const w0 = this.from.range;
    let f = e;
    if (Number.isNaN(this.r0)) {
      out.range = w0 * Math.exp(Math.sign(this.to.range - w0) * RHO * s);
    } else {
      const c0 = Math.cosh(this.r0);
      out.range = (w0 * c0) / Math.cosh(RHO * s + this.r0);
      f = ((w0 / (RHO * RHO)) * (c0 * Math.tanh(RHO * s + this.r0) - Math.sinh(this.r0))) / this.u1;
    }
    if (e >= 1) {
      Object.assign(out, this.to);
      return;
    }
    const p = dirToLatLon(slerpDir(this.a, this.b, clamp(f, 0, 1)));
    out.lat = p.lat;
    out.lon = p.lon;
    out.heading = this.from.heading + wrapAngle(this.to.heading - this.from.heading) * smoothstep(0.1, 0.95, t);
    // Level out for the cruise, then tilt into the destination.
    const cruise = Math.min(this.from.tilt, this.to.tilt) * 0.7;
    const leave = smoothstep(0, 0.35, t);
    const arrive = smoothstep(0.5, 1, t);
    out.tilt = lerp(lerp(this.from.tilt, cruise, leave), this.to.tilt, arrive);
  }
}
