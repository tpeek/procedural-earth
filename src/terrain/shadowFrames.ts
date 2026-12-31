/** Where the shadow maps lie, when one is out of date, and which tiles go into it. The maps are
 *  nested squares around the point below the camera, each twice as wide as the one before.
 *
 *  All of a map's coordinates are flat: x and y on the plane that touches the planet near the
 *  camera, height straight up from it. The sun's rays are parallel lines there, and the ground
 *  curves away below the plane by itself, so shadows are right across hundreds of kilometres
 *  without any special care. The y axis points to the sun, so that a ray runs along a column. */
import { addScaled, cross, DEG, dot, length, scale, sub, type Vec3 } from '../core/math';
import type { TileNode } from './quadtree';

/** The shaders have room for this many maps. */
export const MAX_SHADOW_MAPS = 9;
/** Half the width of the smallest map, in metres. */
export const SMALLEST = 512;
/** The largest map there may be, as a power of two times the smallest: 2100 km to each side. */
export const LARGEST = 12;
/** The part of a map that is used. The rest is left for the camera to move. */
export const USABLE = 0.96;
/** The sun's angular radius. A little more than the real 0.27° makes up for coarse maps. */
const SUN_RADIUS = 0.35 * DEG;
/** Movement of the sun, in radians, after which a map is out of date. On wide maps, whose texels
 *  are larger than such a step moves a shadow, it may be a few times as much. */
const SUN_STEP = 0.02 * DEG;
const sunStep = (power: number) => SUN_STEP * Math.min(5, Math.max(1, 2 ** (power - 4)));
/** Movement of the camera, as a share of a map's half width, that asks for a new one. */
export const DRIFT = 0.1;

/** How far from the camera the maps' plane may touch the planet, as a share of the planet's radius.
 *  Farther off, the ground below the camera would stand like a wall on that plane. */
const LEAN = 0.08;
/** A map this many times over its limits shows another place. */
const ELSEWHERE = 5;

export interface ShadowFrame {
  /** The map reaches `SMALLEST * 2 ** power` metres to each side. */
  readonly power: number;
  readonly half: number;
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly up: Vec3;
  readonly sun: Vec3;
  /** Middle of the map in x and y, on whole texels, so that shadows do not crawl as it moves. */
  readonly middle: [number, number];
  /** Rise per metre of the rays from the lower and from the upper edge of the sun. */
  readonly rise: [number, number];
}

/** The smallest map worth having at a height above ground: its texels cover some four pixels. */
export function finestPower(height: number, now: number): number {
  const want = Math.log2(Math.max(1, (0.7 * height) / SMALLEST));
  // Keep what there is until it is clearly wrong, or hovering at a limit would swap maps forever.
  if (want <= now + 0.15 && want > now - 1.15) return now;
  return Math.min(LARGEST, Math.ceil(want));
}

/** Where the plane of new maps touches the planet: where it did so far, if that is still near the
 *  point below the camera. */
export function anchorFor(now: Vec3 | null, foot: Vec3, power: number): Vec3 {
  const far = Math.min(8 * SMALLEST * 2 ** power, LEAN * length(foot));
  return now && length(sub(foot, now)) <= far ? now : foot;
}

export function makeFrame(power: number, texels: number, origin: Vec3, foot: Vec3, sun: Vec3): ShadowFrame {
  const half = SMALLEST * 2 ** power;
  const up = scale(origin, 1 / length(origin));
  const sinE = dot(sun, up);
  let y = addScaled(sun, up, -sinE);
  // With the sun overhead any direction will do.
  if (length(y) < 0.01) y = cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  y = scale(y, 1 / length(y));
  const x = cross(y, up);
  const texel = (2 * half) / texels;
  const rel = sub(foot, origin);
  const snap = (v: number) => Math.round(v / texel) * texel;
  const e = Math.asin(Math.min(1, Math.max(-1, sinE)));
  const rise = (a: number) => Math.tan(Math.min(88 * DEG, Math.max(-88 * DEG, a)));
  return {
    power, half, origin, x, y, up, sun, middle: [snap(dot(rel, x)), snap(dot(rel, y))],
    rise: [rise(e - SUN_RADIUS), rise(e + SUN_RADIUS)],
  };
}

/** How far the sun has climbed since the map was made, as a share of its own width. The shader
 *  lets shadows glide by it, or they would move in small steps whenever a map is made anew. */
export function climbed(f: ShadowFrame, sun: Vec3): number {
  const width = f.rise[1] - f.rise[0];
  if (width < 1e-6) return 0;
  const slope = (s: Vec3) => Math.tan(Math.min(88 * DEG, Math.max(-88 * DEG, Math.asin(Math.min(1, Math.max(-1, dot(s, f.up)))))));
  return Math.min(1, Math.max(-1, (slope(sun) - slope(f.sun)) / width));
}

/** How far the camera has left the middle of a map: 1 or more means that it needs a new one. */
function drifted(f: ShadowFrame, foot: Vec3): number {
  const rel = sub(foot, f.origin);
  const off = Math.max(Math.abs(dot(rel, f.x) - f.middle[0]), Math.abs(dot(rel, f.y) - f.middle[1]));
  // Across the plane alone, the far side of the planet would count as near.
  return Math.max(off / (DRIFT * f.half), length(rel) / (2 * LEAN * length(foot)));
}

/** How badly a map needs to be made anew: 1 or more means it does. */
export function staleness(f: ShadowFrame, foot: Vec3, sun: Vec3): number {
  return Math.max(drifted(f, foot), length(sub(sun, f.sun)) / sunStep(f.power));
}

/** Whether a map shows another place, as after a long flight, and is of no use at all here. */
export function elsewhere(f: ShadowFrame, foot: Vec3): boolean {
  return drifted(f, foot) >= ELSEWHERE;
}

/** Loaded tiles that together cover the map, no finer than its texels deserve. A tile that is
 *  only partly covered by finer ones comes before them, so that they can be drawn over it. */
export function tilesFor(f: ShadowFrame, texels: number, quads: number, roots: readonly TileNode[], radius: number, out: TileNode[]): void {
  out.length = 0;
  const texel = (2 * f.half) / texels;
  const visit = (n: TileNode): void => {
    if (!n.slot) return;
    const rel = sub(n.center, f.origin);
    const reach = f.half + n.boundRadius;
    if (Math.abs(dot(rel, f.x) - f.middle[0]) > reach || Math.abs(dot(rel, f.y) - f.middle[1]) > reach) return;
    // The far side of the planet lies under the same plane.
    if (dot(n.center, f.up) < 0.25 * radius - n.boundRadius) return;
    const kids = n.children && n.size / quads > texel * 1.01 ? n.children : null;
    if (!kids?.every((k) => k.slot)) out.push(n);
    if (kids) for (const k of kids) visit(k);
  };
  for (const r of roots) visit(r);
}
