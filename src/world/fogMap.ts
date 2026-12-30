/** Where fog can lie around a place: the floors of valleys and how deep fog fills them. Worked out
 *  from the ground itself, so that the same valley has the same fog from wherever it is seen. */
import { enuBasis } from '../core/geo';
import { smoothstep, type Vec3 } from '../core/math';
import { subSeed } from '../core/rng';
import { BATCH, OUT, S } from './layout';
import { fbm } from './noise';
import { LAPSE } from './surface';
import type { Terrain } from './terrain';
import { fogDepth } from './weather';

/** Texels along a side, and half the width they cover, in metres. */
export const FOG_TEXELS = 128;
export const FOG_REACH = 48_000;
const STEP = (2 * FOG_REACH) / FOG_TEXELS;
/** Texels that a floor is looked for to each side, and those over which it is then smoothed. */
const LOOK = 3;
const EVEN = 2;
const MARGIN = LOOK + 2 * EVEN;
const WIDE = FOG_TEXELS + 2 * MARGIN;

export interface FogMap {
  /** Unit vector to the middle, and the directions of its rows and columns. */
  center: Vec3;
  x: Vec3;
  y: Vec3;
  /** Two numbers per texel: height of the floor and depth of the fog at its thickest, in metres. */
  data: Float32Array;
  /** No fog lies higher than this, metres. */
  top: number;
}

/** For every texel of a WIDE² field, what `take` makes of its neighbours up to n away in one direction. */
function sweep(from: Float32Array, stride: number, n: number, take: (a: number, b: number) => number, share: number): Float32Array {
  const to = new Float32Array(from.length);
  const other = stride === 1 ? WIDE : 1;
  for (let j = 0; j < WIDE; j++) {
    for (let i = 0; i < WIDE; i++) {
      const o = j * other;
      let v = from[o + i * stride];
      for (let k = 1; k <= n; k++) v = take(take(v, from[o + Math.max(0, i - k) * stride]), from[o + Math.min(WIDE - 1, i + k) * stride]);
      to[o + i * stride] = v * share;
    }
  }
  return to;
}
const lowest = (f: Float32Array, n: number) => sweep(sweep(f, 1, n, Math.min, 1), WIDE, n, Math.min, 1);
const mean = (f: Float32Array, n: number) => {
  const share = 1 / (2 * n + 1);
  return sweep(sweep(f, 1, n, (a, b) => a + b, share), WIDE, n, (a, b) => a + b, share);
};
const smooth = (f: Float32Array) => mean(mean(f, EVEN), EVEN);

/** @param at unit vector to where the middle should be */
export function mapFog(terrain: Terrain, at: Vec3): FogMap {
  const { radius: R, atlas } = terrain;
  const { east: x, north: y } = enuBasis(at);
  const ground = new Float32Array(WIDE * WIDE);
  const rain = new Float32Array(WIDE * WIDE);
  const warmth = new Float32Array(WIDE * WIDE);
  const water = new Float32Array(WIDE * WIDE);
  const sea = new Float32Array(WIDE * WIDE);
  const { state, out } = terrain.kernel;
  for (let from = 0; from < WIDE * WIDE; from += BATCH) {
    const count = Math.min(BATCH, WIDE * WIDE - from);
    for (let k = 0; k < count; k++) {
      const u = (((from + k) % WIDE) - MARGIN + 0.5 - FOG_TEXELS / 2) * (STEP / R);
      const v = (Math.floor((from + k) / WIDE) - MARGIN + 0.5 - FOG_TEXELS / 2) * (STEP / R);
      const s = 1 / Math.sqrt(1 + u * u + v * v);
      terrain.place(k, (at[0] + x[0] * u + y[0] * v) * s, (at[1] + x[1] * u + y[1] * v) * s, (at[2] + x[2] * u + y[2] * v) * s);
    }
    terrain.begin(count, STEP, 0);
    terrain.carve(0, count, STEP, 0);
    terrain.land(0, count, STEP);
    for (let k = 0; k < count; k++) {
      const i = from + k;
      const wet = out[OUT.wet + k] > 0;
      ground[i] = out[OUT.surface + k];
      sea[i] = wet && out[OUT.waterLevel + k] < 1 ? 1 : 0;
      water[i] = wet || out[OUT.riverCover + k] > 0 ? 1 : 0;
      rain[i] = state[S.precipitation + k];
      warmth[i] = state[S.temperature + k];
    }
  }
  const floor = smooth(lowest(ground, LOOK));
  const around = smooth(mean(ground, LOOK));
  const shore = smooth(sea);
  const damp = smooth(water);
  const seed = subSeed(atlas.config.seed, 'fog');
  const data = new Float32Array(FOG_TEXELS * FOG_TEXELS * 2);
  let top = -Infinity;
  for (let j = 0; j < FOG_TEXELS; j++) {
    for (let i = 0; i < FOG_TEXELS; i++) {
      const o = (j + MARGIN) * WIDE + i + MARGIN;
      const u = ((i + 0.5) * STEP - FOG_REACH) / R;
      const v = ((j + 0.5) * STEP - FOG_REACH) / R;
      // Not every region has a foggy morning. Whether this one does varies over some 500 km.
      const mood = fbm(at[0] + x[0] * u + y[0] * v, at[1] + x[1] * u + y[1] * v, at[2] + x[2] * u + y[2] * v, 11, 2, 0.5, seed);
      const depth = fogDepth(around[o] - floor[o], rain[o], warmth[o] - LAPSE * Math.max(0, floor[o]), Math.min(1, 3 * damp[o]))
        * (0.25 + 0.75 * smoothstep(-0.3, 0.2, mood)) * (1 - smoothstep(0.25, 0.8, shore[o]));
      const t = (j * FOG_TEXELS + i) * 2;
      data[t] = floor[o];
      data[t + 1] = depth;
      if (depth > 1) top = Math.max(top, floor[o] + depth);
    }
  }
  return { center: [...at], x, y, data, top };
}
