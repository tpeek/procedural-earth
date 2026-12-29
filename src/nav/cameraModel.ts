/** Camera geometry in planet-fixed double precision. The camera is described by the
 *  ground point it looks at, which stays meaningful from orbit down to eye level. */
import { dirToLatLon, enuBasis, latLonToDir, wrapAngle } from '../core/geo';
import { add, addScaled, clamp, cross, dot, length, normalize, scale, smoothstep, type Vec3 } from '../core/math';

export interface CameraState {
  /** Focus point on the ground, radians. */
  lat: number;
  lon: number;
  /** Clockwise from north, radians. */
  heading: number;
  /** 0 looks straight down, π/2 looks at the horizon. */
  tilt: number;
  /** Eye to focus point, metres. */
  range: number;
}

export interface CameraPose {
  eye: Vec3;
  look: Vec3;
  up: Vec3;
  right: Vec3;
}

export interface Lens {
  tanHalfFov: number;
  aspect: number;
}

export const MIN_RANGE = 6;
export const MAX_RANGE = 6e7;
export const ORBIT_RANGE = 1.75e7;
const LAT_LIMIT = (89.6 * Math.PI) / 180;

export function computePose(s: CameraState, focusRadius: number, lift = 0): CameraPose {
  const up = latLonToDir(s.lat, s.lon);
  const { east, north } = enuBasis(up);
  const fwd = add(scale(north, Math.cos(s.heading)), scale(east, Math.sin(s.heading)));
  const ct = Math.cos(s.tilt);
  const st = Math.sin(s.tilt);
  const look = addScaled(scale(fwd, st), up, -ct);
  const camUp = addScaled(scale(fwd, ct), up, st);
  const eye = addScaled(scale(up, focusRadius + lift), look, -s.range);
  return { eye, look, up: camUp, right: cross(look, camUp) };
}

/** Unnormalised-screen ray; ndc spans -1..1 with +y up. */
export function screenRay(p: CameraPose, lens: Lens, x: number, y: number): Vec3 {
  return normalize(addScaled(addScaled(p.look, p.right, x * lens.tanHalfFov * lens.aspect), p.up, y * lens.tanHalfFov));
}

/** Nearest forward intersection with a sphere about the planet centre, or -1. */
export function raySphere(eye: Vec3, dir: Vec3, radius: number): number {
  const b = dot(eye, dir);
  const r = length(eye);
  const c = (r - radius) * (r + radius);
  const disc = b * b - c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  if (c > 0) return b < 0 ? c / (-b + s) : -1;
  return -b + s;
}

/** Marches a ray over the height field. Returns the hit point or null for sky. */
export function pickTerrain(
  eye: Vec3, dir: Vec3, radius: number, heightAt: (d: Vec3) => number, ceiling = 9000,
): Vec3 | null {
  const above = length(eye) - radius;
  let t = above > ceiling ? raySphere(eye, dir, radius + ceiling) : 0;
  if (t < 0) return null;
  let prev = t;
  for (let i = 0; i < 220; i++) {
    const p = addScaled(eye, dir, t);
    const r = length(p);
    const gap = r - radius - heightAt(scale(p, 1 / r));
    if (gap <= Math.max(0.02, t * 1e-6)) {
      let lo = prev;
      let hi = t;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        const q = addScaled(eye, dir, mid);
        const rq = length(q);
        if (rq - radius - heightAt(scale(q, 1 / rq)) > 0) lo = mid;
        else hi = mid;
      }
      return addScaled(eye, dir, hi);
    }
    if (gap > ceiling * 1.2 && dot(p, dir) > 0) return null;
    prev = t;
    t += Math.max(0.5, gap * 0.6, t * 0.0006);
  }
  return null;
}

/** Moves the focus so that `anchor` (a planet-fixed point) sits under a screen position.
 *  Heading, tilt and range are untouched, which keeps the horizon steady. Rotating about
 *  the axis only shifts longitude, so the solve reduces to one unknown: latitude. */
export function holdAnchor(
  s: CameraState, focusRadius: number, lift: number, lens: Lens, x: number, y: number, anchor: Vec3,
): boolean {
  const ar = length(anchor);
  const target = dirToLatLon(scale(anchor, 1 / ar));
  const trial: CameraState = { ...s };
  for (let i = 0; i < 7; i++) {
    const pose = computePose(trial, focusRadius, lift);
    const t = raySphere(pose.eye, screenRay(pose, lens, x, y), ar);
    if (t < 0) return false;
    const hit = dirToLatLon(normalize(addScaled(pose.eye, screenRay(pose, lens, x, y), t)));
    const dLat = target.lat - hit.lat;
    trial.lat = clamp(trial.lat + dLat, -LAT_LIMIT, LAT_LIMIT);
    trial.lon = wrapAngle(trial.lon + wrapAngle(target.lon - hit.lon));
    if (Math.abs(dLat) < 1e-13) break;
  }
  s.lat = trial.lat;
  s.lon = trial.lon;
  return true;
}

/** Steepest useful tilt at a range; keeps the planet in frame from orbit. */
export function maxTilt(range: number): number {
  const t = smoothstep(Math.log(4e5), Math.log(9e6), Math.log(range));
  return ((87.5 + (32 - 87.5) * t) * Math.PI) / 180;
}

/** Tilt eased in while descending, so arriving feels like arriving somewhere. */
export function naturalTilt(range: number): number {
  const l = Math.log10(range);
  return ((58 * smoothstep(5.1, 3.4, l) + 20 * smoothstep(3.2, 1.6, l)) * Math.PI) / 180;
}

/** Vertical field of view, slightly wider near the ground. */
export function naturalFov(range: number): number {
  return 38 + 14 * smoothstep(5.5, 3.3, Math.log10(range));
}

export function clampState(s: CameraState): void {
  s.range = clamp(s.range, MIN_RANGE, MAX_RANGE);
  s.tilt = clamp(s.tilt, 0, maxTilt(s.range));
  s.lat = clamp(s.lat, -LAT_LIMIT, LAT_LIMIT);
  s.lon = wrapAngle(s.lon);
  s.heading = wrapAngle(s.heading);
}
