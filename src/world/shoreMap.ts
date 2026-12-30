/** The water around a place: how far each spot is from the shore, which way that lies, and how open
 *  the water is to waves. Breakers follow the shore, which a tile cannot see beyond its own edge. */
import { asin, log } from '../core/exact';
import { enuBasis } from '../core/geo';
import { saturate, type Vec3 } from '../core/math';
import { prevailingWind } from './atlas/climate';
import { BATCH, OUT } from './layout';
import type { Terrain } from './terrain';
import { toHalf } from './texels';

/** Texels along a side, and those looked at beyond each edge. */
export const SHORE_TEXELS = 128;
const MARGIN = 16;
const WIDE = SHORE_TEXELS + 2 * MARGIN;
/** Half the width in metres that each of the two maps covers: one for the beach at hand, one for the
 *  coast in sight. */
export const SHORE_REACH = [512, 3072] as const;
/** No distance to the shore counts for more than this, metres. */
export const FAR = 500;

/** How open the water is gets worked out at this many places along a side of the map. */
const NODES = 5;
const DIRECTIONS = 8;
/** Distances in metres at which open water is looked for. */
const LOOK = [300, 600, 1200, 2400, 4800, 9600, 19_200, 38_400];

export interface ShoreMap {
  /** Unit vector to the middle, and the directions of its rows and columns. */
  center: Vec3;
  x: Vec3;
  y: Vec3;
  /** Half floats, four per texel: metres to the shore, below zero on land; the direction in which
   *  they grow, along x and y; and how open the water is, 0..1. */
  data: Uint16Array;
  /** Whether there is a shore on it, and any water. */
  shore: boolean;
  wet: boolean;
}

/** Fills in the distances of all texels from those next to the shore, where they are known. Every
 *  sweep carries them farther along one diagonal (Zhao's fast sweeping). */
export function sweepDistances(d: Float32Array, wide: number, step: number): void {
  const known = d.map((v) => (v < Infinity ? 1 : 0));
  for (let pass = 0; pass < 8; pass++) {
    const right = (pass & 1) === 0;
    const down = (pass & 2) === 0;
    for (let m = 0; m < wide; m++) {
      const j = down ? m : wide - 1 - m;
      for (let n = 0; n < wide; n++) {
        const i = right ? n : wide - 1 - n;
        const o = j * wide + i;
        if (known[o]) continue;
        const a = Math.min(i > 0 ? d[o - 1] : Infinity, i < wide - 1 ? d[o + 1] : Infinity);
        const b = Math.min(j > 0 ? d[o - wide] : Infinity, j < wide - 1 ? d[o + wide] : Infinity);
        const least = Math.min(a, b);
        if (least === Infinity) continue;
        const gap = Math.abs(a - b);
        d[o] = Math.min(d[o], gap >= step ? least + step : (a + b + Math.sqrt(2 * step * step - gap * gap)) / 2);
      }
    }
  }
}

/** How open the water is for a way of len metres to the far shore: 0 on a pond, 1 on the ocean. */
export const openness = (len: number): number => saturate(log(Math.max(1, len / 400)) / log(38_400 / 400));

/** How open the water is at NODES² places across the map. Waves come from where the wind does, and
 *  weaker ones from everywhere else. */
function exposures(terrain: Terrain, at: Vec3, x: Vec3, y: Vec3, reach: number): Float32Array {
  const R = terrain.radius;
  const lat = (asin(Math.min(1, Math.max(-1, at[1]))) * 180) / Math.PI;
  const { u, v } = prevailingWind(lat);
  const wind = Math.max(1e-6, Math.sqrt(u * u + v * v));
  const total = NODES * NODES * DIRECTIONS * LOOK.length;
  const wet = new Uint8Array(total);
  const { out } = terrain.kernel;
  for (let from = 0; from < total; from += BATCH) {
    const count = Math.min(BATCH, total - from);
    for (let k = 0; k < count; k++) {
      const n = from + k;
      const far = LOOK[n % LOOK.length];
      const turn = Math.floor(n / LOOK.length) % DIRECTIONS;
      const node = Math.floor(n / (LOOK.length * DIRECTIONS));
      const [cx, cy] = COMPASS[turn];
      const a = (((node % NODES) / (NODES - 1)) * 2 - 1) * (reach / R) + cx * (far / R);
      const b = ((Math.floor(node / NODES) / (NODES - 1)) * 2 - 1) * (reach / R) + cy * (far / R);
      const s = 1 / Math.sqrt(1 + a * a + b * b);
      terrain.place(k, (at[0] + x[0] * a + y[0] * b) * s, (at[1] + x[1] * a + y[1] * b) * s, (at[2] + x[2] * a + y[2] * b) * s);
    }
    terrain.begin(count, LOOK[0], 0);
    terrain.carve(0, count, LOOK[0], 0);
    terrain.land(0, count, LOOK[0]);
    for (let k = 0; k < count; k++) wet[from + k] = out[OUT.wet + k] > 0 ? 1 : 0;
  }
  const open = new Float32Array(NODES * NODES);
  for (let node = 0; node < open.length; node++) {
    for (let turn = 0; turn < DIRECTIONS; turn++) {
      const o = (node * DIRECTIONS + turn) * LOOK.length;
      // A place on land counts as part of the shore it is next to.
      let k = wet[o] ? 0 : 1;
      while (k < LOOK.length && wet[o + k]) k++;
      const len = k > 0 && wet[o + k - 1] ? LOOK[k - 1] : 0;
      const [cx, cy] = COMPASS[turn];
      const upwind = -(cx * u + cy * v) / wind;
      open[node] = Math.max(open[node], openness(len) * (0.6 + 0.4 * upwind));
    }
  }
  return open;
}
const D = Math.SQRT1_2;
const COMPASS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const;

/** @param at unit vector to where the middle should be
 *  @param reach half the width of the map, metres */
export function mapShore(terrain: Terrain, at: Vec3, reach: number): ShoreMap {
  const R = terrain.radius;
  const step = (2 * reach) / SHORE_TEXELS;
  const { east: x, north: y } = enuBasis(at);
  const { out } = terrain.kernel;
  /** Height above the water, or its depth below zero. */
  const height = new Float32Array(WIDE * WIDE);
  const level = new Float32Array(WIDE * WIDE);
  const wet = new Uint8Array(WIDE * WIDE);
  for (let from = 0; from < WIDE * WIDE; from += BATCH) {
    const count = Math.min(BATCH, WIDE * WIDE - from);
    for (let k = 0; k < count; k++) {
      const a = (((from + k) % WIDE) - MARGIN + 0.5 - SHORE_TEXELS / 2) * (step / R);
      const b = (Math.floor((from + k) / WIDE) - MARGIN + 0.5 - SHORE_TEXELS / 2) * (step / R);
      const s = 1 / Math.sqrt(1 + a * a + b * b);
      terrain.place(k, (at[0] + x[0] * a + y[0] * b) * s, (at[1] + x[1] * a + y[1] * b) * s, (at[2] + x[2] * a + y[2] * b) * s);
    }
    terrain.begin(count, step, 0);
    terrain.carve(0, count, step, 0);
    terrain.land(0, count, step);
    for (let k = 0; k < count; k++) {
      wet[from + k] = out[OUT.wet + k] > 0 ? 1 : 0;
      height[from + k] = out[OUT.height + k];
      level[from + k] = out[OUT.waterLevel + k];
    }
  }

  // Next to the shore, it lies where the ground passes through the water's surface.
  const distance = new Float32Array(WIDE * WIDE).fill(Infinity);
  let shore = false;
  let any = false;
  const toward = (o: number, other: number): number => {
    if (wet[o] === wet[other]) return Infinity;
    const water = wet[o] ? level[o] : level[other];
    const here = Math.abs(height[o] - water);
    const there = Math.abs(height[other] - water);
    return step * Math.min(0.98, Math.max(0.02, here / Math.max(1e-6, here + there)));
  };
  for (let j = 1; j < WIDE - 1; j++) {
    for (let i = 1; i < WIDE - 1; i++) {
      const o = j * WIDE + i;
      if (wet[o]) any = true;
      const a = Math.min(toward(o, o - 1), toward(o, o + 1));
      const b = Math.min(toward(o, o - WIDE), toward(o, o + WIDE));
      if (a === Infinity && b === Infinity) continue;
      distance[o] = 1 / Math.sqrt(1 / (a * a) + 1 / (b * b));
      shore = true;
    }
  }
  if (shore) sweepDistances(distance, WIDE, step);
  const signed = distance.map((d, o) => (wet[o] ? 1 : -1) * Math.min(FAR, d));

  const open = any ? exposures(terrain, at, x, y, reach) : new Float32Array(NODES * NODES);
  const data = new Uint16Array(SHORE_TEXELS * SHORE_TEXELS * 4);
  for (let j = 0, t = 0; j < SHORE_TEXELS; j++) {
    for (let i = 0; i < SHORE_TEXELS; i++, t += 4) {
      const o = (j + MARGIN) * WIDE + i + MARGIN;
      // A little smoother than measured, as waves do not follow every stone.
      const row = (r: number) => signed[r - 1] + 2 * signed[r] + signed[r + 1];
      data[t] = toHalf((row(o - WIDE) + 2 * row(o) + row(o + WIDE)) / 16);
      const n = 3;
      const gx = signed[o + n] + signed[o + n + n * WIDE] + signed[o + n - n * WIDE] - signed[o - n] - signed[o - n + n * WIDE] - signed[o - n - n * WIDE];
      const gy = signed[o + n * WIDE] + signed[o + n * WIDE + n] + signed[o + n * WIDE - n] - signed[o - n * WIDE] - signed[o - n * WIDE + n] - signed[o - n * WIDE - n];
      const l = Math.max(1e-3 * step, Math.sqrt(gx * gx + gy * gy));
      data[t + 1] = toHalf(gx / l);
      data[t + 2] = toHalf(gy / l);
      const a = ((i + 0.5) / SHORE_TEXELS) * (NODES - 1);
      const b = ((j + 0.5) / SHORE_TEXELS) * (NODES - 1);
      const p = Math.min(NODES - 2, Math.floor(a));
      const q = Math.min(NODES - 2, Math.floor(b));
      const at = (di: number, dj: number) => open[(q + dj) * NODES + p + di];
      const [fa, fb] = [a - p, b - q];
      data[t + 3] = toHalf((at(0, 0) * (1 - fa) + at(1, 0) * fa) * (1 - fb) + (at(0, 1) * (1 - fa) + at(1, 1) * fa) * fb);
    }
  }
  return { center: [...at], x, y, data, shore, wet: any };
}
