/** Owns the camera state: user intent, inertia, flights and terrain clearance. */
import { latLonToDir, wrapAngle } from '../core/geo';
import { clamp, length, scale, type Vec3 } from '../core/math';
import {
  clampState, computePose, holdAnchor, maxTilt, naturalFov, naturalTilt, pickTerrain, screenRay,
  type CameraPose, type CameraState, type Lens,
} from './cameraModel';
import { Flight } from './flight';

export interface HeldKeys {
  east: number;
  north: number;
  turn: number;
  tilt: number;
  zoom: number;
  fast: boolean;
}

export class Navigator {
  readonly state: CameraState;
  pose: CameraPose;
  lens: Lens = { tanHalfFov: 0.35, aspect: 1.6 };
  readonly keys: HeldKeys = { east: 0, north: 0, turn: 0, tilt: 0, zoom: 0, fast: false };
  flight: Flight | null = null;
  /** Called when the user takes over from a flight or automatic mode. */
  onIntervene: () => void = () => {};

  private focusHeight = 0;
  private lift = 0;
  private autoTilt = true;
  private logTarget: number;
  private zoomAnchor: { x: number; y: number; point: Vec3 } | null = null;
  private drag: { point: Vec3 | null; x: number; y: number } | null = null;
  private readonly glide = { lat: 0, lon: 0 };
  private readonly keyVel = { x: 0, y: 0, turn: 0, tilt: 0, zoom: 0 };
  private dragSamples: { t: number; lat: number; lon: number }[] = [];

  constructor(initial: CameraState, private readonly radius: number, private readonly heightAt: (d: Vec3) => number) {
    this.state = { ...initial };
    this.logTarget = Math.log(initial.range);
    this.autoTilt = Math.abs(initial.tilt - naturalTilt(initial.range)) < 0.03;
    this.pose = computePose(this.state, radius);
  }

  get fov(): number {
    return naturalFov(this.state.range);
  }

  get altitude(): number {
    return length(this.pose.eye) - this.radius;
  }

  /** Height of the eye over the ground directly beneath it. */
  get clearance(): number {
    const r = length(this.pose.eye);
    return r - this.radius - this.heightAt(scale(this.pose.eye, 1 / r));
  }

  pick(x: number, y: number): Vec3 | null {
    return pickTerrain(this.pose.eye, screenRay(this.pose, this.lens, x, y), this.radius, this.heightAt);
  }

  private intervene(): void {
    if (this.flight) {
      this.flight = null;
      this.logTarget = Math.log(this.state.range);
    }
    this.onIntervene();
  }

  beginDrag(x: number, y: number, now: number): void {
    this.intervene();
    this.zoomAnchor = null;
    this.logTarget = Math.log(this.state.range);
    this.glide.lat = this.glide.lon = 0;
    this.drag = { point: this.pick(x, y), x, y };
    this.dragSamples = [{ t: now, lat: this.state.lat, lon: this.state.lon }];
  }

  moveDrag(x: number, y: number, now: number): void {
    const d = this.drag;
    if (!d) return;
    const held = d.point && holdAnchor(this.state, this.radius + this.focusHeight, this.lift, this.lens, x, y, d.point);
    if (!held) {
      // Off the globe: fall back to a steady rate so the drag never sticks.
      this.pan(-(x - d.x) * this.lens.aspect, -(y - d.y));
      d.point = null;
    }
    d.x = x;
    d.y = y;
    this.dragSamples.push({ t: now, lat: this.state.lat, lon: this.state.lon });
    while (this.dragSamples.length > 2 && now - this.dragSamples[0].t > 90) this.dragSamples.shift();
  }

  endDrag(now: number): void {
    const a = this.dragSamples[0];
    const b = this.dragSamples[this.dragSamples.length - 1];
    if (this.drag && a && b && now - b.t < 60 && b.t - a.t > 8) {
      const dt = (b.t - a.t) / 1000;
      this.glide.lat = (b.lat - a.lat) / dt;
      this.glide.lon = wrapAngle(b.lon - a.lon) / dt;
    }
    this.drag = null;
    this.dragSamples = [];
  }

  /** Moves the focus by a fraction of the view, in screen axes. */
  private pan(dx: number, dy: number): void {
    const reach = Math.min(this.state.range, this.radius * 1.1) * this.lens.tanHalfFov;
    const c = Math.cos(this.state.heading);
    const s = Math.sin(this.state.heading);
    const e = dx * c + dy * s;
    const n = -dx * s + dy * c;
    this.state.lat += (n * reach) / this.radius;
    this.state.lon += (e * reach) / this.radius / Math.max(0.08, Math.cos(this.state.lat));
    clampState(this.state);
  }

  orbitBy(dHeading: number, dTilt: number): void {
    this.intervene();
    this.state.heading = wrapAngle(this.state.heading + dHeading);
    if (Math.abs(dTilt) > 1e-6) {
      this.autoTilt = false;
      this.state.tilt = clamp(this.state.tilt + dTilt, 0, maxTilt(this.state.range));
    }
  }

  /** Zooms by a factor on range, keeping the ground under the cursor in place. */
  zoomBy(factor: number, x = 0, y = 0): void {
    this.intervene();
    this.logTarget = clamp(this.logTarget + Math.log(factor), Math.log(6), Math.log(6e7));
    this.glide.lat = this.glide.lon = 0;
    const same = this.zoomAnchor && Math.hypot(this.zoomAnchor.x - x, this.zoomAnchor.y - y) < 0.01;
    if (!same) {
      const point = this.pick(x, y);
      this.zoomAnchor = point ? { x, y, point } : null;
    }
  }

  flyTo(to: CameraState, pace = 1): Flight {
    this.zoomAnchor = null;
    this.drag = null;
    this.glide.lat = this.glide.lon = 0;
    this.autoTilt = false;
    const target = { ...to };
    clampState(target);
    this.flight = new Flight({ ...this.state }, target, this.radius, pace);
    return this.flight;
  }

  faceNorth(): void {
    this.flyTo({ ...this.state, heading: 0 }, 1.6);
  }

  /** Used by ambient modes that steer the camera directly. */
  nudge(dHeading: number, dRangeLog: number, dLat: number, dLon: number): void {
    this.state.heading = wrapAngle(this.state.heading + dHeading);
    this.state.range *= Math.exp(dRangeLog);
    this.logTarget = Math.log(this.state.range);
    this.state.lat += dLat;
    this.state.lon += dLon;
    clampState(this.state);
  }

  update(dt: number): void {
    const s = this.state;
    if (this.flight) {
      this.flight.step(dt, s);
      this.logTarget = Math.log(s.range);
      if (this.flight.done) this.flight = null;
    } else {
      this.applyKeys(dt);
      const log = Math.log(s.range);
      const gap = this.logTarget - log;
      if (Math.abs(gap) > 1e-5) {
        s.range = Math.exp(log + gap * (1 - Math.exp(-dt * 7.5)));
        if (this.autoTilt) this.easeTilt(dt * 3);
        this.settle(dt);
        const a = this.zoomAnchor;
        if (a) holdAnchor(s, this.radius + this.focusHeight, this.lift, this.lens, a.x, a.y, a.point);
      } else this.zoomAnchor = null;
      if (this.autoTilt) this.easeTilt(dt);
      if (s.range > 4e6) this.autoTilt = true;
      if (!this.drag && (this.glide.lat || this.glide.lon)) {
        s.lat += this.glide.lat * dt;
        s.lon += this.glide.lon * dt;
        const k = Math.exp(-dt * 3.4);
        this.glide.lat *= k;
        this.glide.lon *= k;
        if (Math.abs(this.glide.lat) + Math.abs(this.glide.lon) < 1e-10) this.glide.lat = this.glide.lon = 0;
      }
    }
    clampState(s);
    this.settle(dt);
    this.pose = computePose(s, this.radius + this.focusHeight, this.lift);
  }

  private easeTilt(dt: number): void {
    const t = naturalTilt(this.state.range);
    this.state.tilt += (t - this.state.tilt) * (1 - Math.exp(-dt * 2.6));
  }

  private applyKeys(dt: number): void {
    const k = this.keys;
    const v = this.keyVel;
    const e = 1 - Math.exp(-dt * 6);
    const boost = k.fast ? 3 : 1;
    v.x += (k.east * boost - v.x) * e;
    v.y += (k.north * boost - v.y) * e;
    v.turn += (k.turn - v.turn) * e;
    v.tilt += (k.tilt - v.tilt) * e;
    v.zoom += (k.zoom * boost - v.zoom) * e;
    const active = k.east || k.north || k.turn || k.tilt || k.zoom;
    if (active) this.intervene();
    if (Math.abs(v.x) + Math.abs(v.y) > 1e-3) this.pan(v.x * dt * 1.1, v.y * dt * 1.1);
    if (Math.abs(v.turn) > 1e-3) this.state.heading = wrapAngle(this.state.heading + v.turn * dt * 0.9);
    if (Math.abs(v.tilt) > 1e-3) {
      this.autoTilt = false;
      this.state.tilt += v.tilt * dt * 0.7;
    }
    if (Math.abs(v.zoom) > 1e-3) {
      this.zoomAnchor = null;
      this.logTarget -= v.zoom * dt * 1.5;
    }
  }

  /** Follows the ground under the focus and keeps the eye out of hillsides. */
  private settle(dt: number): void {
    const s = this.state;
    const ground = this.heightAt(latLonToDir(s.lat, s.lon));
    this.focusHeight += (ground - this.focusHeight) * (1 - Math.exp(-dt * 5));
    const pose = computePose(s, this.radius + this.focusHeight, this.lift);
    const r = length(pose.eye);
    const under = this.heightAt(scale(pose.eye, 1 / r));
    const need = Math.max(2, Math.min(60, s.range * 0.05));
    const short = need - (r - this.radius - under);
    if (short > 0) this.lift += short;
    else if (this.lift > 0) this.lift = Math.max(0, this.lift - Math.min(-short, this.lift * (1 - Math.exp(-dt * 1.5))));
  }

  /** Skips smoothing, for starts and jumps. */
  snap(): void {
    for (let i = 0; i < 4; i++) this.settle(10);
    if (this.autoTilt) this.state.tilt = naturalTilt(this.state.range);
    this.pose = computePose(this.state, this.radius + this.focusHeight, this.lift);
  }
}
