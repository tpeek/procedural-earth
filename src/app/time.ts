/** Planetary time: where the sun stands over a rotating, tilted planet. */
import { latLonToDir, wrapAngle } from '../core/geo';
import { smoothstep, type Vec3 } from '../core/math';

const AXIAL_TILT = (23.4 * Math.PI) / 180;

export class PlanetClock {
  /** Hours at longitude 0, 0..24. */
  hours = 12;
  /** 0..1 through the year; 0.25 is the northern summer solstice. */
  season = 0.12;
  /** Simulated seconds per real second. */
  rate = 30;
  paused = false;
  /** Total simulated seconds, for cloud drift. */
  elapsed = 0;
  private slew: { from: number; delta: number; t: number; duration: number } | null = null;

  update(dt: number): void {
    const sim = this.paused ? 0 : dt * this.rate;
    this.elapsed += sim;
    this.hours = (this.hours + sim / 3600 + 24) % 24;
    if (this.slew) {
      const s = this.slew;
      s.t = Math.min(s.duration, s.t + dt);
      this.hours = (s.from + s.delta * smoothstep(0, 1, s.t / s.duration) + 48) % 24;
      if (s.t >= s.duration) this.slew = null;
    }
  }

  get sunDirection(): Vec3 {
    const dec = AXIAL_TILT * Math.sin(this.season * 2 * Math.PI);
    return latLonToDir(dec, wrapAngle(((12 - this.hours) / 12) * Math.PI));
  }

  localHours(lon: number): number {
    return (this.hours + (lon / Math.PI) * 12 + 48) % 24;
  }

  setLocal(lon: number, local: number): void {
    this.slew = null;
    this.hours = (local - (lon / Math.PI) * 12 + 48) % 24;
  }

  /** Turns the planet so a place has the given local time on arrival. */
  slewTo(lon: number, local: number, duration: number): void {
    const target = (local - (lon / Math.PI) * 12 + 48) % 24;
    let delta = target - this.hours;
    if (delta > 12) delta -= 24;
    if (delta < -12) delta += 24;
    this.slew = { from: this.hours, delta, t: 0, duration };
  }
}
