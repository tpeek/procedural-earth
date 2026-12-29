/** Scalar helpers plus a tiny double-precision vector toolkit.
 *  three.js vectors are used only at the rendering boundary. */
import { atan2, cos, exp, sin } from './exact';

export type Vec3 = [number, number, number];

export const DEG = Math.PI / 180;

export const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
export const saturate = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = saturate((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}
/** Interpolation weights for the four values around a gap, a fraction `t` across it. */
export const cubic = (t: number): [number, number, number, number] => [
  t * (-0.5 + t * (1 - 0.5 * t)), 1 + t * t * (-2.5 + 1.5 * t), t * (0.5 + t * (2 - 1.5 * t)), t * t * (-0.5 + 0.5 * t),
];
/** Gaussian-like bump, 1 at `center`, ~0 beyond `width`. */
export function bump(x: number, center: number, width: number): number {
  const t = (x - center) / width;
  return exp(-t * t * 2.5);
}

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const addScaled = (a: Vec3, b: Vec3, s: number): Vec3 => [
  a[0] + b[0] * s,
  a[1] + b[1] * s,
  a[2] + b[2] * s,
];
export const length = (a: Vec3) => Math.sqrt(dot(a, a));
export function normalize(a: Vec3): Vec3 {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
/** Rodrigues rotation of v around unit axis k. */
export function rotate(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = cos(angle);
  const s = sin(angle);
  const kv = cross(k, v);
  const kd = dot(k, v) * (1 - c);
  return [
    v[0] * c + kv[0] * s + k[0] * kd,
    v[1] * c + kv[1] * s + k[1] * kd,
    v[2] * c + kv[2] * s + k[2] * kd,
  ];
}
/** Great-circle angle, stable for tiny and near-antipodal separations. */
export function angleBetween(a: Vec3, b: Vec3): number {
  return atan2(length(cross(a, b)), dot(a, b));
}
/** Great-circle interpolation between unit vectors. */
export function slerpDir(a: Vec3, b: Vec3, t: number): Vec3 {
  const w = angleBetween(a, b);
  if (w < 1e-9) return normalize([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]);
  const s = sin(w);
  const ka = sin((1 - t) * w) / s;
  const kb = sin(t * w) / s;
  return normalize([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]);
}
