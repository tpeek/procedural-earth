/** Geographic conventions: planet-fixed frame, +Y is the north pole,
 *  longitude 0 lies on +Z and increases eastward toward +X. */
import { asin, atan2, cos, hypot, sin } from './exact';
import { clamp, cross, normalize, type Vec3 } from './math';

export function latLonToDir(lat: number, lon: number): Vec3 {
  const c = cos(lat);
  return [c * sin(lon), sin(lat), c * cos(lon)];
}

export function dirToLatLon(d: Vec3): { lat: number; lon: number } {
  return { lat: asin(clamp(d[1], -1, 1)), lon: atan2(d[0], d[2]) };
}

/** Local east/north/up basis at a unit direction. Falls back gracefully at the poles. */
export function enuBasis(up: Vec3): { east: Vec3; north: Vec3; up: Vec3 } {
  const horizontal = hypot(up[0], up[2]);
  const east: Vec3 = horizontal < 1e-12 ? [1, 0, 0] : normalize([up[2], 0, -up[0]]);
  const north = cross(up, east);
  return { east, north, up };
}

export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}
