/** Where the shadow maps of the trees lie, when one is out of date, and which trees go into it.
 *  They are nested squares around the ground below the camera, each four times as wide as the one
 *  before, and look along the sun's rays: x and y lie across the rays, z points to the sun. */
import { addScaled, cross, DEG, dot, length, scale, sub, type Vec3 } from '../../core/math';

/** The shaders have room for this many. */
export const SQUARES = 4;
/** Half the width of the smallest square, in metres. */
export const SMALLEST = 64;
/** The most squares in use at a time. */
export const IN_USE = 3;
/** How far a square serves places along the rays, in half widths. */
export const DEPTH = 2;
/** Added to depths, so that all that are stored are positive. */
export const LIFT = 1.2;
/** The part of a square that is used, and how much of it the camera may use up by moving. */
export const USABLE = 0.96;
export const DRIFT = 0.1;
/** Movement of the sun, in radians, after which the smallest square is out of date. It moves the
 *  tip of a shadow by a few centimetres. */
const SUN_STEP = 0.02 * DEG;
/** Movement of the camera, as a share of the distance at which trees end, after which so many trees
 *  have come or gone that their shadows are out of date. */
const COME_AND_GO = 0.004;
/** Tallest tree, and the longest shadow worth drawing, in metres. */
const TALLEST = 40;
const LONGEST = 600;

export interface TreeFrame {
  readonly index: number;
  readonly half: number;
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly sun: Vec3;
  /** Middle of the square along x, y and the rays; x and y on whole texels. */
  readonly middle: Vec3;
  /** Sine of the sun's height. */
  readonly rise: number;
}

export const halfWidth = (index: number) => SMALLEST * 4 ** index;

/** The smallest square worth having at a height above ground. */
export function finestSquare(height: number, now: number): number {
  const want = Math.log2(Math.max(1, (0.7 * height) / SMALLEST)) / 2;
  // Keep what there is until it is clearly wrong, or hovering at a limit would swap them forever.
  if (want >= now - 0.08 && want <= now + 1.08) return now;
  return Math.min(SQUARES - 1, Math.floor(want));
}

export function treeFrame(index: number, texels: number, origin: Vec3, foot: Vec3, sun: Vec3): TreeFrame {
  const half = halfWidth(index);
  const up = scale(origin, 1 / length(origin));
  const rise = dot(sun, up);
  let y = addScaled(up, sun, -rise);
  // With the sun overhead any direction will do.
  if (length(y) < 0.01) y = cross(sun, Math.abs(sun[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  y = scale(y, 1 / length(y));
  const x = cross(y, sun);
  const rel = sub(foot, origin);
  const texel = (2 * half) / texels;
  const snap = (v: number) => Math.round(v / texel) * texel;
  return { index, half, origin, x, y, sun, rise, middle: [snap(dot(rel, x)), snap(dot(rel, y)), dot(rel, sun)] };
}

/** How badly a map needs to be made anew: 1 or more means it does. */
export function outdated(f: TreeFrame, foot: Vec3, sun: Vec3): number {
  const rel = sub(foot, f.origin);
  const off = Math.max(Math.abs(dot(rel, f.x) - f.middle[0]), Math.abs(dot(rel, f.y) - f.middle[1]), Math.abs(dot(rel, f.sun) - f.middle[2]) / DEPTH);
  return Math.max(off / (DRIFT * f.half), length(sub(sun, f.sun)) / (SUN_STEP * 2 ** f.index));
}

/** The same for the trees on it, of which there are more the closer the camera is.
 *  @param far distance at which trees end */
export function thinned(from: Vec3, eye: Vec3, far: number): number {
  return length(sub(eye, from)) / (COME_AND_GO * far);
}

/** Whether trees within `radius` of a place may throw a shadow on the square. */
export function reaches(f: TreeFrame, center: Vec3, radius: number): boolean {
  const rel = sub(center, f.origin);
  const r = radius + TALLEST;
  if (Math.abs(dot(rel, f.x) - f.middle[0]) > f.half + r || Math.abs(dot(rel, f.y) - f.middle[1]) > f.half + r) return false;
  const z = dot(rel, f.sun) - f.middle[2];
  return z > -DEPTH * f.half - r && z < DEPTH * f.half + r + Math.min(LONGEST, TALLEST / Math.max(0.01, f.rise));
}
