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
import { CH, CHANNELS, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas } from './atlas/format';
import { BALL, NEAR, type AtlasMemory } from './atlasMemory';
import { AT, BATCH, CELL, DUNE, DUNES, LAND, MEANDER, MEANDERS, OUT, S } from './layout';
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

/** Landform details and water for points [from, to), whose octaves are done. */
export function land(F: Float64Array, ints: Int32Array, atlas: AtlasMemory, from: number, to: number, dunes: number, meanders: number): void {
  const { lake, reach, rivers: rv, balls, near: flags, P } = atlas;
  const st = AT.state;
  const R = F[AT.land + LAND.radius];
  const spacing = F[AT.land + LAND.spacing];
  const benches = F[AT.land + LAND.bench];
  const coast = F[AT.land + LAND.coast];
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
      let past = Infinity;
      let bz = 0;
      let bw = 1;
      let firm = 0;
      let cut = 0;
      let lift = 0;
      for (let b = -1; b < 3; b++) {
        for (let a = -1; a < 3; a++) {
          const id = reach[cell + b * P + a];
          if (id < 0) continue;
          const c = id * BALL.size;
          if (h < -8 && balls[c + BALL.high] < 10) continue;
          const bx = qx - balls[c + BALL.x];
          const by = qy - balls[c + BALL.y];
          const bq = qz - balls[c + BALL.z];
          const widest = balls[c + BALL.half] * vary;
          const deepest = Math.max(h - balls[c + BALL.low], balls[c + BALL.high] - h) + 20;
          const side = Math.max((1500 + 9 * widest) * open + widest, spacing * 1.4, deepest / (steep * (1 - SOFT)));
          const bound = (widest + side) / R + balls[c + BALL.radius];
          if (bx * bx + by * by + bq * bq > bound * bound) continue;
          let best = Infinity;
          let z = 0;
          let w = 0;
          let o = id * RIVER_STRIDE;
          for (let s = 0; s < RIVER_POINTS - 1; s++, o += 5) {
            const ax = rv[o];
            const ay = rv[o + 1];
            const az = rv[o + 2];
            const ex = rv[o + 5] - ax;
            const ey = rv[o + 6] - ay;
            const ez = rv[o + 7] - az;
            const px = qx - ax;
            const py = qy - ay;
            const pz = qz - az;
            let t = (px * ex + py * ey + pz * ez) / (ex * ex + ey * ey + ez * ez + 1e-18);
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const rx = px - ex * t;
            const ry = py - ey * t;
            const rz = pz - ez * t;
            const d2 = rx * rx + ry * ry + rz * rz;
            if (d2 < best) {
              best = d2;
              z = rv[o + 3] + (rv[o + 8] - rv[o + 3]) * t;
              w = rv[o + 4] + (rv[o + 9] - rv[o + 4]) * t;
            }
          }
          w *= vary;
          const off = Math.sqrt(best) * R - w;
          // Mouths run out into the sea. High above it, rivers bridge what lies too low.
          const solid = Math.max(smoothstep(-8, 0, h), smoothstep(10, 60, z));
          if (off < past) {
            past = off;
            bz = z;
            bw = w;
            firm = solid;
          }
          // Lakes swallow the channel; only a river standing clear of one keeps its banks.
          if (wet && z <= level + 4) continue;
          const away = Math.max(0, off);
          const t = smoothstep(0, (1500 + 9 * w) * open + w, away);
          const above = h - (z + 1.6 + 0.0035 * away);
          // Valleys are as wide as they must be for sides that ground can hold.
          const rise = Math.abs(above) * (above > 0 ? t * (0.35 + 0.65 * t) : t);
          const hold = 0.5 + steep * away;
          const over = Math.max(0, SOFT * hold - Math.abs(rise - hold));
          const moved = Math.abs(above) - (Math.min(rise, hold) - (over * over) / (4 * SOFT * hold));
          if (above > 0) cut = Math.max(cut, moved);
          else lift = Math.max(lift, moved * solid);
        }
      }
      const d = past + bw;
      const valley = (1500 + 9 * bw) * open + bw;
      if (firm > 0) {
        if (!wet || bz > level + 4) {
          // Resolved only once several samples span it; anything less breaks into dashes.
          const narrow = smoothstep(spacing * 1.7, spacing * 0.9, bw);
          if (past > 0) {
            h += lift - cut;
            if (!wet) level = Math.max(level, Math.min(bz, h - 0.5));
            wet = h < level;
          } else {
            const r = d / bw;
            const bed = bz - (2.2 + 0.018 * bw) * (1 - r * r);
            h += ((narrow > 0.5 ? bz + 1.6 : bed) - h) * firm;
            level = bz * firm;
            wet = h < level;
          }
          // Sub-sample channels tint the ground instead of vanishing or aliasing.
          const reachPx = Math.max(bw, spacing * 0.75);
          riverCover = narrow * Math.min(1, (bw * 1.5) / spacing) * smoothstep(reachPx * 1.4, reachPx * 0.5, d);
        }
        // Seen from afar the green ribbon is widened to a sample but thinned to match.
        const ribbon = valley * 0.85;
        const shown = Math.max(ribbon, spacing * 1.3);
        riparian = Math.max(riparian, (1 - smoothstep(shown * 0.15, shown, d)) * Math.min(1, (ribbon / shown) * 1.25) * firm);
      }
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
  }
}

/** Where each field of the sample grid comes from. */
export const SOURCE: { readonly [K in keyof typeof FIELD]: number } = {
  height: AT.out + OUT.height, waterLevel: AT.out + OUT.waterLevel, wet: AT.out + OUT.wet,
  temperature: AT.state + S.temperature, precipitation: AT.state + S.precipitation, mountain: AT.state + S.m,
  riparian: AT.out + OUT.riparian, riverCover: AT.out + OUT.riverCover, lava: AT.state + S.lava, dunes: AT.out + OUT.dunes, salt: AT.out + OUT.salt,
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
