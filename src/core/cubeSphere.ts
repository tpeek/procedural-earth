/** Equiangular cube-sphere shared by the atlas grid and the terrain quadtree.
 *  Face coordinates (s, t) run from -1 to 1. */
import { atan, tan } from './exact';
import type { Vec3 } from './math';

export interface Face {
  n: Vec3;
  u: Vec3;
  v: Vec3;
}

/** Every face satisfies u × v = n, so (s, t) winds counter-clockwise seen from outside. */
export const FACES: readonly Face[] = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];

/** Half the angle that a face spans. */
export const HALF_FACE = Math.PI / 4;

/** tan(s·45°), exact at ±1 so neighbouring faces share bit-identical edges. */
export function warpCoord(s: number): number {
  if (s === 1) return 1;
  if (s === -1) return -1;
  return tan(s * HALF_FACE);
}

export function faceToDir(face: number, s: number, t: number, out: Vec3 = [0, 0, 0]): Vec3 {
  return warpedToDir(face, warpCoord(s), warpCoord(t), out);
}

/** The same from coordinates already passed through `warpCoord`, for whole grids at once. */
export function warpedToDir(face: number, a: number, b: number, out: Vec3): Vec3 {
  const f = FACES[face];
  const x = f.n[0] + f.u[0] * a + f.v[0] * b;
  const y = f.n[1] + f.u[1] * a + f.v[1] * b;
  const z = f.n[2] + f.u[2] * a + f.v[2] * b;
  const l = 1 / Math.sqrt(x * x + y * y + z * z);
  out[0] = x * l;
  out[1] = y * l;
  out[2] = z * l;
  return out;
}

export interface FaceCoord {
  face: number;
  s: number;
  t: number;
}

export function dirToFace(x: number, y: number, z: number, out: FaceCoord): FaceCoord {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let a: number;
  let b: number;
  if (ax >= ay && ax >= az) {
    out.face = x > 0 ? 0 : 1;
    a = (x > 0 ? -z : z) / ax;
    b = y / ax;
  } else if (ay >= az) {
    out.face = y > 0 ? 2 : 3;
    a = x / ay;
    b = (y > 0 ? -z : z) / ay;
  } else {
    out.face = z > 0 ? 4 : 5;
    a = (z > 0 ? x : -x) / az;
    b = y / az;
  }
  out.s = atan(a) / HALF_FACE;
  out.t = atan(b) / HALF_FACE;
  return out;
}
