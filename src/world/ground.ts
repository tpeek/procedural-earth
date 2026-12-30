/** Terrain synthesis on either side of the noise: what the atlas says about a point before
 *  the octaves run, and landforms and water after.
 *
 *  This file is the reference, in plain TypeScript. `groundWasm.ts` is the same arithmetic in
 *  WebAssembly, two points at a time. The two must agree to the last bit, so change them
 *  together and use only operations that every machine rounds alike (see `octaves.ts`).
 *  `tests/ground.test.ts` compares them. Volcanoes are the exception: they need powers, touch
 *  few points, and run from here for both. */
import { pow } from '../core/exact';
import { smoothstep } from '../core/math';
import { subSeed } from '../core/rng';
import { CH, CHANNELS, KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas } from './atlas/format';
import { BALL, NEAR, type AtlasMemory } from './atlasMemory';
import { AT, BATCH, CELL, DUNE, DUNES, LAND, MEANDER, MEANDERS, OUT, S } from './layout';
import { BEND, beltOf, BRAID, C, course, ledge, STEP as LEDGE } from './meander';
import { gnoise, N } from './noise';
import { FIELD, GRID_WIDTH, type Grid } from './texels';

/** Height of one rock bench, metres. */
export const BENCH = 135;

/** Fills the plan's constants for `land`. Offsets count from the start of the plan.
 *  Returns how many scales of dunes and of meanders the spacing can carry. */
export function planGround(radius: number, worldSeed: number, spacing: number, data: Float64Array, ints: Int32Array): { dunes: number; meanders: number } {
  const seed = subSeed(worldSeed, 'region') | 0;
  const land = AT.land - AT.plan;
  data[land + LAND.radius] = radius;
  data[land + LAND.spacing] = spacing;
  data[land + LAND.bench] = smoothstep(6000, 1500, spacing);
  data[land + LAND.coast] = smoothstep(4000, 1000, spacing);

  let dunes = 0;
  for (let lambda = 1700, amp = 62; dunes < DUNES; dunes++, lambda *= 0.23, amp *= 0.17) {
    const w = smoothstep(3, 6, lambda / spacing);
    if (w <= 0) break;
    const o = AT.dunes - AT.plan + dunes * DUNE.size;
    ints[(o + DUNE.seed) * 2] = seed + 91 + dunes;
    data[o + DUNE.freq] = radius / (lambda * 5);
    data[o + DUNE.lambda] = lambda;
    data[o + DUNE.amp] = w * amp;
    data[o + DUNE.bend] = dunes === 0 ? 0.8 : 0;
  }
  let meanders = 0;
  for (let lambda = 12_500; meanders < MEANDERS; meanders++, lambda *= 0.29) {
    if (lambda < spacing * 3) break;
    const o = AT.meanders - AT.plan + meanders * MEANDER.size;
    ints[(o + MEANDER.seed) * 2] = seed + 311 + meanders;
    data[o + MEANDER.freq] = radius / lambda;
    data[o + MEANDER.lambda] = lambda;
  }
  return { dunes, meanders };
}

const across = new Float64Array(4);
const down = new Float64Array(4);
/** `cubic`, into an array that is used again. */
function weigh(t: number, out: Float64Array): void {
  out[0] = t * (-0.5 + t * (1 - 0.5 * t));
  out[1] = 1 + t * t * (-2.5 + 1.5 * t);
  out[2] = t * (0.5 + t * (2 - 1.5 * t));
  out[3] = t * t * (-0.5 + 0.5 * t);
}

/** Reads the atlas at the first points, whose cells are known: height and slope of the land at
 *  large, climate, and how much of the surroundings is lake. */
export function survey(F: Float64Array, atlas: AtlasMemory, count: number): void {
  const { fields, lake, P } = atlas;
  const st = AT.state;
  let [o00, o10, o01, o11, b00, b10, b01, b11] = [0, 0, 0, 0, 0, 0, 0, 0];
  const between = (c: number) => fields[o00 + c] * b00 + fields[o10 + c] * b10 + fields[o01 + c] * b01 + fields[o11 + c] * b11;
  for (let i = 0; i < count; i++) {
    const cell = F[AT.cells + CELL.cell + i];
    const u = F[AT.cells + CELL.u + i];
    const v = F[AT.cells + CELL.v + i];
    weigh(u, across);
    weigh(v, down);
    const [cx0, cx1, cx2, cx3] = [across[0], across[1], across[2], across[3]];
    let E = 0;
    let M = 0;
    for (let b = 0; b < 4; b++) {
      const row = (cell + (b - 1) * P - 1) * CHANNELS;
      E += down[b] * (cx0 * fields[row] + cx1 * fields[row + CHANNELS] + cx2 * fields[row + 2 * CHANNELS] + cx3 * fields[row + 3 * CHANNELS]);
      M += down[b] * (cx0 * fields[row + 1] + cx1 * fields[row + CHANNELS + 1] + cx2 * fields[row + 2 * CHANNELS + 1] + cx3 * fields[row + 3 * CHANNELS + 1]);
    }
    b00 = (1 - u) * (1 - v);
    b10 = u * (1 - v);
    b01 = (1 - u) * v;
    b11 = u * v;
    o00 = cell * CHANNELS;
    o10 = o00 + CHANNELS;
    o01 = o00 + P * CHANNELS;
    o11 = o01 + CHANNELS;
    const l00 = lake[cell];
    const l10 = lake[cell + 1];
    const l01 = lake[cell + P];
    const l11 = lake[cell + P + 1];
    const lakeCover = (l00 !== NO_LAKE ? b00 : 0) + (l10 !== NO_LAKE ? b10 : 0) + (l01 !== NO_LAKE ? b01 : 0) + (l11 !== NO_LAKE ? b11 : 0);
    F[st + S.h + i] = E;
    // Lake basins are floored with sediment, so relief dies away toward them.
    F[st + S.m + i] = (M < 0 ? 0 : M > 1.25 ? 1.25 : M) * (1 - 0.88 * smoothstep(0, 0.7, lakeCover));
    F[st + S.lakeCover + i] = lakeCover;
    F[st + S.temperature + i] = between(CH.temperature);
    const precipitation = between(CH.precipitation);
    F[st + S.precipitation + i] = precipitation < 0 ? 0 : precipitation;
    F[st + S.salt + i] = between(CH.salt);
    F[st + S.gx + i] = between(CH.gradX);
    F[st + S.gy + i] = between(CH.gradY);
    F[st + S.gz + i] = between(CH.gradZ);
    F[st + S.lava + i] = 0;
    F[st + S.bold + i] = 0;
  }
}

/** Raises the volcanoes listed around one point. Runs between `survey` and `character`. */
export function raiseVolcanoes(F: Float64Array, { volcanoAt, volcanoes: V, R: AR }: Atlas, radius: number, i: number): void {
  const st = AT.state;
  const P = AR + 3;
  const cell = F[AT.cells + CELL.cell + i];
  const wx = F[st + S.dx + i];
  const wy = F[st + S.dy + i];
  const wz = F[st + S.dz + i];
  const nearest = cell + (F[AT.cells + CELL.u + i] > 0.5 ? 1 : 0) + (F[AT.cells + CELL.v + i] > 0.5 ? P : 0);
  for (let k = 0; k < 2; k++) {
    const vi = volcanoAt[cell * 2 + k];
    const vj = volcanoAt[nearest * 2 + k];
    for (let q = 0; q < 2; q++) {
      const id = q === 0 ? vi : vj;
      if (id < 0 || (q === 1 && (vj === vi || vj === volcanoAt[cell * 2 + 1 - k]))) continue;
      const o = id * 6;
      const dx = wx - V[o];
      const dy = wy - V[o + 1];
      const dz = wz - V[o + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) * radius;
      const vr = V[o + 3];
      if (d >= vr) continue;
      const r = d / vr;
      const H = V[o + 4];
      const youth = V[o + 5];
      const t = 1 - r;
      const cone = pow(t, 2.3);
      const rim = 0.018 + 0.014 * (1 - youth);
      const crater = r < rim * 2 ? (1 - smoothstep(rim * 0.5, rim * 1.5, r)) * H * 0.075 : 0;
      F[st + S.h + i] += H * cone - crater;
      const slope = (-2.3 * H * pow(t, 1.3)) / vr / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-12);
      F[st + S.gx + i] += dx * slope;
      F[st + S.gy + i] += dy * slope;
      F[st + S.gz + i] += dz * slope;
      F[st + S.lava + i] = Math.max(F[st + S.lava + i], youth * smoothstep(0.55, 0.12, r));
      F[st + S.bold + i] = Math.max(F[st + S.bold + i], (2.3 * H * pow(t, 1.3)) / vr);
    }
  }
}

/** Turns `bold` into how calm the ground is: 1 on plains and low hills, 0 in the mountains.
 *  Shores do not count as calm, because large hills are what gives them bays and islands. */
export const CALM = 1.9;
/** On calm ground the largest hills give up this share of their height. The next sizes lose less
 *  and the small ones gain (`mixHills` and `mixPeaks` in `octaves.ts`). While the largest hills
 *  set the slope that gullies follow, gullies ran straight away from every summit, and each hill
 *  looked like the same flower. */
export const YIELD = { hills: 0.7, peaks: 0.4 } as const;

/** Salt flats are the flattest ground there is: hills keep only what is left of this share. */
export const LEVELLED = 0.95;

/** How much of their bends rivers lose in the mountains. */
export const TAME = 0.45;
/** Steepest side a river usually cuts or builds, as a slope, and how gently it runs out into
 *  the ground above, from 0 (a sharp edge) to 1. */
export const STEEP = 0.8;
export const SOFT = 0.5;

/** Sets the first points up for the octaves: amplitudes from regional character. */
export function character(F: Float64Array, count: number): void {
  const st = AT.state;
  for (let i = 0; i < count; i++) {
    const h = F[st + S.h + i];
    const m = F[st + S.m + i];
    const lava = F[st + S.lava + i];
    const flank = F[st + S.bold + i];
    // Some landscapes are rugged, some worn smooth.
    const rugged = smoothstep(-0.45, 0.5, F[st + S.rugged + i]);
    const land = smoothstep(-700, 120, h);
    const dry = smoothstep(0.7, 0.15, F[st + S.precipitation + i]);
    // Steep country, whether folded or volcanic, tells gullies to ignore faint slopes.
    const bold = 0.16 + 0.84 * Math.min(1, m * 2.2 + flank * 8);
    const calm = Math.min(1, (1 - bold) * CALM) * smoothstep(-20, 40, h) * (1 - smoothstep(0, 0.3, F[st + S.lakeCover + i]));
    F[st + S.calm + i] = calm;
    F[st + S.ah + i] = ((14 + 150 * rugged * rugged + 420 * m) * (0.35 + 0.65 * land) + 190 * (1 - land)) * (1 - 0.75 * smoothstep(0, 0.7, F[st + S.lakeCover + i])) * (1 - YIELD.hills * calm) * (1 - LEVELLED * smoothstep(0, 8, F[st + S.salt + i]));
    F[st + S.am + i] = 1750 * m * (0.25 + 0.75 * land) * (1 - YIELD.peaks * calm);
    F[st + S.weight + i] = 1;
    F[st + S.mid + i] = 0;
    F[st + S.high + i] = 0;
    F[st + S.vale + i] = 0;
    F[st + S.cut + i] = (0.34 + 0.8 * Math.min(1, m * 1.4) + 0.3 * lava) * (0.1 + 0.9 * smoothstep(-60, 40, h)) * (0.8 + 0.3 * dry);
    F[st + S.dx + i] -= F[i];
    F[st + S.dy + i] -= F[BATCH + i];
    F[st + S.dz + i] -= F[2 * BATCH + i];
    // Carving removes mass; give it back up front so ranges keep their height.
    F[st + S.h + i] = h + 740 * m * land;
    F[st + S.rugged + i] = rugged;
    F[st + S.bold + i] = bold;
  }
}

/** Noise that frays the edges of deltas. */
export const FRAY = { freq: 900, fine: 2700, seed: 811 } as const;
/** Up to this height, metres, banks give way to the shore of a sea or lake. */
export const SHORE = 9;
/** How ragged the edge of a waterfall is, metres. */
export const RAGGED = 22;
/** Height of a river's banks above its water, metres. */
export const BANK = 1.6;
/** Width over which banks slope down to the water, metres, and the spacings between which that
 *  begins to show. As a step from one sample to the next, a diagonal bank would be a staircase. */
export const BRIM = { width: 6, from: 4, full: 1.5 } as const;

/** How far a point lies downstream of a knot. */
function planeAt(rv: Float32Array, o: number, x: number, y: number, z: number): number {
  return (x - rv[o]) * rv[o + KNOT.tx] + (y - rv[o + 1]) * rv[o + KNOT.ty] + (z - rv[o + 2]) * rv[o + KNOT.tz];
}

/** A point beside a river: what the river is like there and where the point lies from its axis,
 *  in metres; then where it lies from the water. */
const river = {
  half: 0, left: 0, beyond: 0, loose: 0, split: 0, phase: 0,
  /** Distance past the nearest bank, negative on the river, and half the width between banks. */
  past: 0, width: 0,
  /** Distance from the middle toward the outside of the bend, and how sharp the bend is. */
  mid: 0, bend: 0,
  /** How much the river is split here, and height of its bars above the water. */
  braid: 0, bars: 0,
};
/** The river with the nearest bank. */
const near = { past: 0, level: 0, half: 1, mid: 0, bend: 0, braid: 0, bars: 0, firm: 0, built: 0, rush: 0 };

/** Seed of the noise that lays out bars, and how wide it leaves the threads of water. */
export const BARS = 71;
export const THREAD = 0.1;
/** Places to try along the river before closing in on the nearest, in bends. */
export const TRY = { from: -0.6, step: 0.2, count: 7, close: 3 } as const;

/** Finds the nearest place on the river's winding course. */
function findBank(r: typeof river, vary: number, spacing: number): void {
  const w = r.half;
  const y = r.left / w;
  let phase = r.phase;
  let best = Infinity;
  let bend = 0;
  let aside = y;
  if (r.loose > 0) {
    for (let k = 0; k < TRY.count; k++) {
      const p = r.phase + TRY.from + k * TRY.step;
      course(p, r.loose);
      const dx = (C.along - r.phase) * BEND.length;
      const dy = C.across * r.loose * BEND.swing - y;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        phase = p;
      }
    }
    for (let k = 0; ; k++) {
      course(phase, r.loose);
      const dx = (C.along - r.phase) * BEND.length;
      const dy = C.across * r.loose * BEND.swing - y;
      const tx = C.dAlong * BEND.length;
      const ty = C.dAcross * r.loose * BEND.swing;
      const tt = tx * tx + ty * ty + 1e-9;
      if (k === TRY.close) {
        // Positive toward the outside of the bend.
        aside = ((dx * ty - dy * tx) / Math.sqrt(tt)) * (C.across < 0 ? -1 : 1);
        bend = Math.min(1, C.turn * C.size) * r.loose;
        break;
      }
      const move = (dx * tx + dy * ty) / tt;
      phase -= Math.max(-0.12, Math.min(0.12, move));
    }
  }
  // Water is drawn to the outside of a bend and leaves the inside to sand.
  const wide = w * vary * (1 + BRAID * r.split) * (1 - 0.1 * bend);
  const mid = aside * w - 0.25 * bend * wide;
  r.width = wide;
  r.mid = mid;
  r.bend = bend;
  r.past = Math.sqrt(mid * mid + r.beyond * r.beyond) - wide;
  r.braid = 0;
  r.bars = 0;
  if (r.split > 0) {
    // Two sets of threads that part and meet again, with bars between them, strung out along
    // the flow.
    const shown = smoothstep(1.2, 3.5, (1.6 * w) / spacing);
    // Turned, so that the grain of the noise does not line up with the banks.
    const u = phase * 1.7;
    const v = aside * 0.62;
    const a = gnoise(0.8 * u - 0.6 * v, 0.6 * u + 0.8 * v, 3.7, BARS);
    const b = gnoise(1.4 * u - 1.8 * v, 1.8 * u + 1.4 * v, 9.2 + 0.4 * a, BARS + 1);
    r.braid = Math.min(1, r.split * 1.5);
    r.bars = Math.min(2, (Math.min(Math.abs(a), 1.3 * Math.abs(b)) - THREAD) * 13) * shown;
  }
}

/** Landform details and water for points [from, to), whose octaves are done. */
export function land(F: Float64Array, ints: Int32Array, atlas: AtlasMemory, from: number, to: number, dunes: number, meanders: number): void {
  const { lake, first, passing, rivers: rv, balls, near: flags, P } = atlas;
  const st = AT.state;
  const R = F[AT.land + LAND.radius];
  const spacing = F[AT.land + LAND.spacing];
  const benches = F[AT.land + LAND.bench];
  const coast = F[AT.land + LAND.coast];
  const brim = BRIM.width * smoothstep(BRIM.from, BRIM.full, spacing);
  for (let i = from; i < to; i++) {
    const wx = F[i] + F[st + S.dx + i];
    const wy = F[BATCH + i] + F[st + S.dy + i];
    const wz = F[2 * BATCH + i] + F[st + S.dz + i];
    const m = F[st + S.m + i];
    const rugged = F[st + S.rugged + i];
    const low = F[st + S.low + i];
    const mid = F[st + S.mid + i];
    const lakeCover = F[st + S.lakeCover + i];
    let h = F[st + S.h + i];
    const cell = atlas.cellOf(wx, wy, wz);
    const lakeLevel = lakeCover > 0 ? Math.max(lake[cell], lake[cell + 1], lake[cell + P], lake[cell + P + 1]) : NO_LAKE;

    // Salt lies on the dry bed of a lake that has shrunk, thinning out as the ground rises.
    const rise = F[st + S.salt + i];
    const brine = lakeLevel !== NO_LAKE ? smoothstep(0.5, 4, rise) : 0;
    const salt = brine > 0 ? smoothstep(rise, rise * 0.4, h - lakeLevel) * brine : 0;

    // Arid plateaus weather into benches; the hard beds stand out as steps.
    const arid = smoothstep(0.42, 0.14, F[st + S.precipitation + i]) * smoothstep(2, 10, F[st + S.temperature + i] - 0.0062 * h);
    if (arid > 0 && h > 60) {
      const amount = arid * smoothstep(0.1, 0.45, m) * smoothstep(0.35, 0.75, rugged) * benches * 0.72;
      if (amount > 0) {
        const q = h / BENCH + 0.35 * low;
        const b = Math.floor(q);
        h += amount * (b + smoothstep(0.52, 0.86, q - b) - q) * BENCH;
      }
    }

    // Sand seas: transverse dunes on several scales, with steeper lee faces.
    let sand = 0;
    if (arid > 0.4 && m < 0.35 && h > 5) {
      sand = smoothstep(0.4, 0.9, arid) * smoothstep(0.35, 0.12, m) * smoothstep(0.02, 0.3, low + 0.25 * mid - 0.35 * rugged + 0.12) * (1 - salt);
      if (sand > 0) {
        let height = 0;
        for (let k = 0, o: number = AT.dunes; k < dunes; k++, o += DUNE.size) {
          const f = F[o + DUNE.freq];
          const n = gnoise(wx * f, wy * f, wz * f, ints[o * 2]);
          const p = ((wx * 0.62 + wy * 0.35 + wz * 0.7) * R) / F[o + DUNE.lambda] + n * 2.6 + mid * F[o + DUNE.bend];
          const t = p - Math.floor(p);
          const shape = t < 0.72 ? smoothstep(0, 0.72, t) : 1 - smoothstep(0.72, 1, t);
          height += F[o + DUNE.amp] * shape * (0.55 + 0.6 * n);
        }
        h += sand * height;
      }
    }

    // Shorelines: gentle coasts gain beaches, rugged ones gain cliffs.
    if (coast > 0 && h > -30 && h < 60) {
      const soft = smoothstep(0.55, 0.25, rugged) * smoothstep(0.5, 0.2, m);
      if (h > -12 && h < 14) h *= 1 - 0.72 * soft * coast * (1 - smoothstep(0, 1, Math.abs(h) / 14));
      const cliff = smoothstep(0.55, 0.9, rugged) * coast;
      if (h > 0) h += cliff * 26 * smoothstep(0.4, 5, h) * smoothstep(60, 15, h);
    }

    // Standing and running water.
    let level = 0;
    let wet = h < 0;
    let riparian = 0;
    let riverCover = 0;
    let strand = 0;
    if (lakeLevel !== NO_LAKE) {
      const drop = 1 - smoothstep(0.15, 0.6, lakeCover);
      // Water may not simply stop at the edge of its last macro cell. Where the ground
      // out there lies lower than the lake, a natural sill is raised to hold it in.
      const sill = lakeLevel + 34 * (0.62 - lakeCover) + 9 * mid;
      if (lakeCover < 0.62 && h < sill) h += (sill - h) * smoothstep(0, 0.3, lakeCover) * smoothstep(0.62, 0.42, lakeCover);
      const local = lakeCover > 0.24 ? lakeLevel - drop * 40 : NO_LAKE;
      if (h < local) {
        level = local;
        wet = true;
      } else if (lakeLevel > 0 && h < lakeLevel + 400) level = Math.max(level, Math.min(local, h - 0.5));
      // Nothing grows beside brine.
      riparian = Math.max(riparian, smoothstep(24, 0, h - local) * (1 - drop) * 0.8 * (1 - brine));
    }
    if (flags[cell] & NEAR.river) {
      // Meanders: bends too small for the macro grid, tighter where the land is flat.
      let mx = wx;
      let my = wy;
      let mz = wz;
      const loose = 1 - TAME * Math.min(1, m * 1.6);
      for (let k = 0, o: number = AT.meanders; k < meanders; k++, o += MEANDER.size) {
        const f = F[o + MEANDER.freq];
        gnoise(wx * f, wy * f, wz * f, ints[o * 2]);
        const a = (0.085 * loose * F[o + MEANDER.lambda]) / R;
        mx += a * N.x;
        my += a * N.y;
        mz += a * N.z;
      }
      const wl = 1 / Math.sqrt(mx * mx + my * my + mz * mz);
      const qx = mx * wl;
      const qy = my * wl;
      const qz = mz * wl;
      const vary = 1 + 0.45 * mid;
      const open = 1.15 - 0.75 * Math.min(1, m);
      // Harder and softer rock, spurs and gullies keep the sides from looking planed.
      const steep = STEEP * Math.min(1.2, Math.max(0.5, 0.92 + 0.6 * mid - 0.12 * F[st + S.vale + i]));
      // The reach with the nearest bank holds the water. Every reach around shapes the ground:
      // the deepest cut and the highest bank win, so valleys meet without a step.
      near.past = Infinity;
      near.firm = 0;
      let cut = 0;
      let lift = 0;
      /** Land that rivers have built into the sea. It is there whichever river is nearest. */
      let raised = 0;
      let green = 0;
      for (let n = first[cell]; n < first[cell + 1]; n++) {
        const id = passing[n];
        const c = id * BALL.size;
        if (h < -8 && balls[c + BALL.high] < 10 && balls[c + BALL.built] === 0) continue;
        const bx = qx - balls[c + BALL.x];
        const by = qy - balls[c + BALL.y];
        const bq = qz - balls[c + BALL.z];
        const widest = balls[c + BALL.half] * vary;
        const belt = Math.max(widest, balls[c + BALL.belt]);
        const deepest = Math.max(h - balls[c + BALL.low], balls[c + BALL.high] - h) + 20;
        const side = Math.max((1500 + 9 * widest) * open + widest, spacing * 1.4, deepest / (steep * (1 - SOFT)));
        const bound = (belt + side) / R + balls[c + BALL.radius];
        if (bx * bx + by * by + bq * bq > bound * bound) continue;

        // The stretch of the axis that runs past here. Every knot has a plane across the river.
        // The axis is a smooth curve through the knots, along their directions.
        let best = Infinity;
        let o = id * RIVER_STRIDE;
        let from = o;
        let t = 0;
        let beyond = 0;
        let far = 1;
        let rx = 0;
        let ry = 0;
        let rz = 0;
        let weights = 0;
        let levels = 0;
        let behind = planeAt(rv, o, qx, qy, qz);
        for (let s = 0; s < RIVER_POINTS - 1; s++, o += KNOT.size) {
          const e = o + KNOT.size;
          const ahead = planeAt(rv, e, qx, qy, qz);
          const u = behind <= 0 ? 0 : ahead >= 0 ? 1 : behind / (behind - ahead);
          const ex = rv[e] - rv[o];
          const ey = rv[e + 1] - rv[o + 1];
          const ez = rv[e + 2] - rv[o + 2];
          const chord = Math.sqrt(ex * ex + ey * ey + ez * ez);
          const g0 = u * (1 - u) * (1 - u);
          const g1 = u * u * (1 - u);
          const g = u - g0 + g1;
          const x = qx - rv[o] - ex * g - (g0 * rv[o + KNOT.tx] - g1 * rv[e + KNOT.tx]) * chord;
          const y = qy - rv[o + 1] - ey * g - (g0 * rv[o + KNOT.ty] - g1 * rv[e + KNOT.ty]) * chord;
          const z = qz - rv[o + 2] - ez * g - (g0 * rv[o + KNOT.tz] - g1 * rv[e + KNOT.tz]) * chord;
          const d2 = x * x + y * y + z * z;
          const d4 = d2 * d2 + 1e-24;
          const weight = 1 / (d4 * d4);
          weights += weight;
          levels += weight * (rv[o + KNOT.level] + (rv[e + KNOT.level] - rv[o + KNOT.level]) * u);
          if (d2 < best) {
            best = d2;
            from = o;
            t = u;
            beyond = behind <= 0 ? -behind : ahead >= 0 ? ahead : 0;
            far = chord;
            rx = x;
            ry = y;
            rz = z;
          }
          behind = ahead;
        }
        const e = from + KNOT.size;
        const ax = rv[from + KNOT.tx];
        const ay = rv[from + KNOT.ty];
        const az = rv[from + KNOT.tz];
        const tx = ax + (rv[e + KNOT.tx] - ax) * t;
        const ty = ay + (rv[e + KNOT.ty] - ay) * t;
        const tz = az + (rv[e + KNOT.tz] - az) * t;
        const left = (rx * (qy * tz - qz * ty) + ry * (qz * tx - qx * tz) + rz * (qx * ty - qy * tx)) / Math.sqrt(tx * tx + ty * ty + tz * tz + 1e-18);
        const at = (slot: number) => rv[from + slot] + (rv[e + slot] - rv[from + slot]) * t;
        river.half = at(KNOT.half);
        river.left = left * R;
        river.beyond = beyond * R;
        river.loose = at(KNOT.loose);
        river.split = at(KNOT.split);
        river.phase = at(KNOT.phase);
        const z = at(KNOT.level);
        let rush = Math.abs(rv[e + KNOT.level] - rv[from + KNOT.level]) / (far * R);
        const built = at(KNOT.built);
        /** How firm its land in the sea is: least at the tip of an arm, and there least at the sides. */
        let settled = 0;

        // Rivers run freely within a belt around the axis. All of it is level.
        let plain = beltOf(river.half, river.loose, river.split, built);
        if (built > 0) {
          // Currents and storms fray the edges of a delta.
          const fray = gnoise(qx * FRAY.freq, qy * FRAY.freq, qz * FRAY.freq, FRAY.seed) + 0.5 * gnoise(qx * FRAY.fine, qy * FRAY.fine, qz * FRAY.fine, FRAY.seed);
          plain *= 1 + built * fray;
          const aside = river.left / plain;
          settled = Math.max(0, Math.min(1, 2.5 * built * (1 + 0.2 * fray) - 0.9 * Math.min(1, aside * aside)));
        }
        const w = river.half * vary;
        const out = Math.sqrt(best) * R - Math.max(w, plain);
        const away = Math.max(0, out);
        // Falls: the river cuts a gorge below each, with its own shape: hollow in the middle.
        let run = z;
        // Two stretches of a bend can be equally far away, at different levels: the sides of
        // the valley pass smoothly from one to the other.
        let floor = z + (levels / weights - z) * smoothstep(0, 900, away);
        const fall = at(KNOT.fall);
        if (fall > 0) {
          const cross = river.left / w;
          ledge(z + rush * (w * (0.7 * Math.min(4, cross * cross) + 1.6 * mid) + RAGGED * F[st + S.high + i]));
          const drop = fall * (LEDGE.level - z);
          run = z + Math.min(0, drop);
          rush *= 1 + fall * (LEDGE.steep - 1);
          floor += Math.min(0, drop) * (1 - smoothstep(0, 120 + 2 * w, away));
        }
        // Mouths run out into the sea. High above it, rivers bridge what lies too low.
        const solid = Math.max(smoothstep(-8, 0, h), smoothstep(10, 60, z), settled);
        // Seen from afar the green ribbon is widened to a sample but thinned to match.
        const ribbon = ((1500 + 9 * w) * open + w) * 0.85;
        const shown = Math.max(ribbon, spacing * 1.3);
        green = Math.max(green, (1 - smoothstep(shown * 0.15, shown, away + w)) * Math.min(1, (ribbon / shown) * 1.25) * solid);
        if (out < near.past) {
          findBank(river, vary, spacing);
          const past = Math.max(river.past, out);
          if (past < near.past) {
            near.past = past;
            near.level = run;
            near.half = river.width;
            near.mid = river.mid;
            near.bend = river.bend;
            near.braid = river.braid;
            near.bars = river.bars;
            near.firm = solid;
            near.built = built;
            near.rush = rush;
          }
        }
        // Lakes swallow the channel; only a river standing clear of one keeps its banks.
        if (wet && z <= level + 4 && built === 0) continue;
        const u = smoothstep(0, (1500 + 9 * w) * open + w, away);
        const above = h - (floor + BANK + 0.0035 * away);
        // Valleys are as wide as they must be for sides that ground can hold.
        const rise = Math.abs(above) * (above > 0 ? u * (0.35 + 0.65 * u) : u);
        const hold = 0.5 + steep * away;
        const over = Math.max(0, SOFT * hold - Math.abs(rise - hold));
        let moved = Math.abs(above) - (Math.min(rise, hold) - (over * over) / (4 * SOFT * hold));
        // What a river builds into the sea slopes gently.
        if (above <= 0 && built > 0) moved += (Math.abs(above) * (1 - u) * (1 - u) - moved) * settled;
        if (above > 0) cut = Math.max(cut, moved);
        else {
          lift = Math.max(lift, moved * solid);
          if (built > 0) raised = Math.max(raised, moved * settled);
        }
      }
      if (raised > 0) {
        h += raised;
        wet = h < level;
      }
      const { past, level: bz, half: bw, firm } = near;
      if (firm > 0) {
        if (!wet || bz > level + 4 || near.built > 0) {
          // Resolved only once several samples span it; anything less breaks into dashes.
          const narrow = smoothstep(spacing * 1.7, spacing * 0.9, bw);
          // How far toward the outside of the bend, in half widths.
          const r = near.mid / bw;
          if (past > 0) {
            // Banks run down to the sea or a lake where the river is not right beside it.
            const dry = Math.max(smoothstep(0, SHORE, h - level), smoothstep(500, 60, past));
            const more = lift - raised;
            h += more - Math.min(more, SHORE) * (1 - dry) - cut;
            // Sand builds up on the inside of bends, from under water to the height of the bank.
            const bar = r < 0 ? near.bend * bw * 1.3 : 0;
            const slope = Math.max(bar, brim);
            if (past < slope && h > bz) {
              h += (bz + 0.15 - h) * (1 - smoothstep(0, slope, past)) * firm;
              if (past < bar) strand = smoothstep(bar, bar * 0.7, past) * (1 - narrow);
            }
            // Farther off, the ground answers to the sea again.
            if (!wet && past < bw + 3 * spacing) level = Math.max(level, Math.min(bz, h - 0.05));
            wet = h < level;
          } else {
            const deep = (2.2 + 0.018 * bw) * (1 - r * r) * (1 + 0.6 * near.bend * r);
            // Where a river hardly splits, its bars stay under water. A rim of land right at the
            // bank would be thinner than a sample and break into dashes.
            const rise = near.braid * near.bars * smoothstep(0.1, 0.35, near.braid) - (1 - near.braid) * deep;
            const bed = bz + rise;
            const change = (narrow > 0.5 ? bz + BANK : bed) - h;
            // Into land that rivers have built, the channel only cuts.
            h += (raised > 0 ? Math.min(0, change) : change) * firm;
            level = bz * firm;
            wet = h < level;
            strand = wet ? smoothstep(0.02, 0.25, near.rush) : smoothstep(1.7, 1.1, rise) * (1 - narrow);
          }
          // Sub-sample channels tint the ground instead of vanishing or aliasing.
          const reachPx = Math.max(bw, spacing * 0.75);
          riverCover = narrow * Math.min(1, (bw * 1.5) / spacing) * smoothstep(reachPx * 1.4, reachPx * 0.5, past + bw);
        }
      }
      riparian = Math.max(riparian, green);
    }

    const o = AT.out + i;
    F[o + OUT.surface] = wet ? level : h;
    F[o + OUT.height] = h;
    F[o + OUT.waterLevel] = level;
    F[o + OUT.wet] = wet ? 1 : 0;
    F[o + OUT.riparian] = riparian;
    F[o + OUT.riverCover] = riverCover;
    F[o + OUT.dunes] = sand;
    F[o + OUT.salt] = salt;
    F[o + OUT.strand] = strand;
  }
}

/** Where each field of the sample grid comes from. */
export const SOURCE: { readonly [K in keyof typeof FIELD]: number } = {
  height: AT.out + OUT.height, waterLevel: AT.out + OUT.waterLevel, wet: AT.out + OUT.wet,
  temperature: AT.state + S.temperature, precipitation: AT.state + S.precipitation, mountain: AT.state + S.m,
  riparian: AT.out + OUT.riparian, riverCover: AT.out + OUT.riverCover, lava: AT.state + S.lava, dunes: AT.out + OUT.dunes, salt: AT.out + OUT.salt, strand: AT.out + OUT.strand,
  vale: AT.state + S.vale, varLow: AT.state + S.low, varMid: AT.state + S.mid, varHigh: AT.state + S.high,
};
const NAMES = Object.keys(SOURCE) as (keyof typeof SOURCE)[];

/** Copies `count` finished points, `from` and on, into a row of the sample grid. */
export function record(F: Float64Array, grid: Grid, from: number, count: number, row: number): void {
  const o = row * GRID_WIDTH;
  for (let i = 0; i < count; i++) grid.surface[o + i] = F[AT.out + OUT.surface + from + i];
  for (const name of NAMES) {
    const to = grid.field[name];
    const source = SOURCE[name] + from;
    for (let i = 0; i < count; i++) to[o + i] = F[source + i];
  }
}
