/** The expensive middle of terrain synthesis: noise, octave by octave, for a batch of points.
 *
 *  This file is the reference, in plain TypeScript. `octavesWasm.ts` is the same arithmetic
 *  in WebAssembly, two points at a time. The two must agree to the last bit: neighbouring
 *  tiles may come from either, and a seed must mean one planet. So change them together,
 *  keep every operation in the same order, and use only + - * / sqrt, floor, abs, min and
 *  max, which every machine rounds alike. `tests/octaves.test.ts` compares them.
 *
 *  Both work on one block of memory, which `layout.ts` describes. */
import { cubic, smoothstep } from '../core/math';
import { subSeed } from '../core/rng';
import type { Atlas } from './atlas/format';
import { AtlasMemory } from './atlasMemory';
import { character, land, planGround, record, survey } from './ground';
import {
  AT, BATCH, CELL, DETAIL_OCTAVES, FLAG, GRID_START, NODE_ROW, NODE_STEP, OUT, S, STATE, STEP, WARP, WARP_OCTAVES,
} from './layout';
import { shrinkTexels } from './mipmaps';
import { gnoise, N, ROT, stripes, STRIPE } from './noise';
import { Grid, paintTexels, type PaintJob } from './texels';

const DETAIL_BASE = 56_000;
const WARP_BASE = 640_000;
/** Kept low enough that the summed strain stays under 1; beyond that the map folds. */
const WARP_STRENGTH = 0.031;
/** Fine detail follows the warp only loosely, or it would look smeared. */
export const DETAIL_FOLLOW = 0.5;
/** Rounds ridge crests; a true kink would tear the gully pattern along the divide. */
export const CREST = 0.011;
/** Share of the ridged response in each detail octave, largest first. */
const RIDGED = [0.12, 0.3, 0.6, 0.85, 1];
const GULLY_OCTAVES = 10;
const GULLY_BASE = 31_000;
const GULLY_DEPTH = 0.105;
/** Gully widths per noise cell: larger cells give longer, straighter ravines. */
const GULLY_CELL = 1.7;
/** How far each generation of gullies turns the next. At full strength they curl like
 *  bark; damped, side ravines join their trunk valley at a natural angle. */
const GULLY_STEER = 0.35;

/** Phase a stripe pattern gains across one noise cell, in turns. */
export const STRIPE_TURNS = 0.92 * GULLY_CELL;

/** Everything that depends on sample spacing but not on the point. */
export interface OctavePlan {
  spacing: number;
  /** Contents of the memory from `plan` to `planEnd`. */
  data: Float64Array;
  /** Octaves with any amplitude left, counting the gully-only one that comes first. */
  steps: number;
  warps: number;
  /** Scales of dunes and of river meanders that the spacing can carry. */
  dunes: number;
  meanders: number;
}

export function makePlan(radius: number, worldSeed: number, spacing: number): OctavePlan {
  const data = new Float64Array(AT.planEnd - AT.plan);
  const ints = new Int32Array(data.buffer);
  const R = radius;
  const seedWarp = subSeed(worldSeed, 'warp') | 0;
  const seedDetail = subSeed(worldSeed, 'detail') | 0;
  const seedGully = subSeed(worldSeed, 'gully') | 0;

  // Octave k samples noise at M_k·p, with M_k a scaled rotation.
  let turn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let steps = 1;
  for (let k = -1; k < DETAIL_OCTAVES; k++) {
    const o = (k + 1) * STEP.size;
    let flags = 0;
    if (k >= 0) {
      const lambda = DETAIL_BASE / 2 ** k;
      const w = smoothstep(2, 4, lambda / spacing);
      if (w <= 0) break;
      steps = k + 2;
      flags |= FLAG.noise;
      if (k < GULLY_OCTAVES) flags |= FLAG.gradient;
      for (let i = 0; i < 9; i++) data[o + STEP.matrix + i] = turn[i] * (R / lambda);
      const next = new Array<number>(9).fill(0);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          for (let l = 0; l < 3; l++) next[i * 3 + j] += ROT[i * 3 + l] * turn[l * 3 + j];
      turn = next;
      // The largest octaves stay rolling: ridged noise that big draws a web of
      // crests around flat cells. Gullies carve their ridgelines instead.
      const ridged = RIDGED[Math.min(k, RIDGED.length - 1)];
      data[o + STEP.w] = w;
      data[o + STEP.ridged] = ridged;
      data[o + STEP.roll] = (1 - ridged) * 1.15;
      data[o + STEP.pull] = ridged * 3.1;
      data[o + STEP.grad] = w / R;
      data[o + STEP.keepR] = ridged * 1.7;
      data[o + STEP.keep] = (1 - ridged) * 0.72;
      data[o + STEP.keepN] = (1 - ridged) * 0.6;
      data[o + STEP.mid] = k < 3 ? w * 0.5 : k < 8 ? w * 0.45 : 0;
      data[o + STEP.high] = k < 8 ? 0 : w * 0.6;
      // Middle scales keep more of their amplitude than a smooth hill would. Below
      // some 50 m that has to stop, or boulder-sized relief turns into sheer pits.
      data[o + STEP.fade] = k < 6 ? 0.45 : k < 10 ? 0.62 : 0.48;
      // On calm ground, heights fall off more slowly from 56 km hills down to those of 7 km.
      // Hills of 7 km and less end up some 40 % higher than elsewhere, larger ones lower.
      data[o + STEP.mixHills] = k < 3 ? 0.3 : 0;
      data[o + STEP.mixPeaks] = k < 3 ? 0.2 : 0;
    }
    if (k < GULLY_OCTAVES) {
      const gl = GULLY_BASE / 2 ** (k + 1);
      const w = smoothstep(2, 4, gl / spacing);
      if (w > 0) flags |= FLAG.gullies;
      data[o + STEP.cell] = R / (gl * GULLY_CELL);
      // Deliberately shorter than a unit vector on gentle ground: the fall line
      // spins around summits and hollows, and stripes must fade out there.
      // Plains slope so little that the same limits would erase their drainage.
      data[o + STEP.soft] = Math.min(0.05, 0.012 + 0.01 * (k + 1));
      data[o + STEP.boldA] = k < 2 ? 1 : 0;
      data[o + STEP.boldB] = k < 2 ? 0 : 1;
      // Valleys wander off the exact fall line, most of all the big ones.
      data[o + STEP.stray] = k < 2 ? 0.6 : 0.12;
      data[o + STEP.gather] = k < 1 ? 0.0009 : 0.004;
      data[o + STEP.depth] = w * gl * GULLY_DEPTH * (k < 0 ? 0.5 : k < 1 ? 0.8 : 1);
      data[o + STEP.vale] = w * (k < 2 ? 0.55 : 0.3);
      data[o + STEP.steer] = (-Math.PI * 2 * 0.92 * GULLY_STEER) / gl;
    }
    ints[(o + STEP.flags) * 2] = flags;
    ints[(o + STEP.flags) * 2 + STEP.seed] = seedDetail + k * 6151;
    ints[(o + STEP.flags) * 2 + STEP.gullySeed] = seedGully + k * 3571;
  }

  const base = AT.warp - AT.plan;
  let warps = 0;
  for (let k = 0, lambda = WARP_BASE; k < WARP_OCTAVES; k++, lambda *= 0.5) {
    const w = smoothstep(2, 4, lambda / spacing);
    if (w <= 0) break;
    warps++;
    const o = base + k * WARP.size;
    ints[(o + WARP.seed) * 2] = seedWarp + k * 7919;
    data[o + WARP.freq] = R / lambda;
    data[o + WARP.x] = 11.7 * k;
    data[o + WARP.y] = -3.1 * k;
    data[o + WARP.z] = 7.9 * k;
    data[o + WARP.strain] = (w * WARP_STRENGTH * lambda) / R;
    data[o + WARP.low] = k < 3 ? 0.8 : 0;
  }
  const region = base + WARP_OCTAVES * WARP.size;
  ints[(region + WARP.seed) * 2] = subSeed(worldSeed, 'region') | 0;
  data[region + WARP.freq] = R / 900_000;
  return { spacing, data, steps, warps, ...planGround(R, worldSeed, spacing, data, ints) };
}

/** First detail octave too fine for a sparse grid whose finest wavelength is given. */
export function splitOctave(minWavelength: number): number {
  let k = 0;
  while (k < DETAIL_OCTAVES && DETAIL_BASE / 2 ** k >= minWavelength) k++;
  return k;
}

/** The heavy arithmetic of a tile, and the memory it works in. */
export abstract class Kernel {
  readonly f64: Float64Array;
  readonly state: Float64Array;
  readonly cells: Float64Array;
  readonly out: Float64Array;
  readonly grid: Grid;
  readonly atlas: AtlasMemory;
  private loaded: OctavePlan | null = null;
  abstract readonly name: 'js' | 'wasm';

  constructor(memory: ArrayBuffer, atlas: Atlas) {
    this.f64 = new Float64Array(memory, 0, AT.size);
    this.state = this.f64.subarray(AT.state, AT.state + STATE * BATCH);
    this.cells = this.f64.subarray(AT.cells, AT.cells + CELL.size);
    this.out = this.f64.subarray(AT.out, AT.out + OUT.size);
    this.grid = new Grid(memory, GRID_START);
    this.atlas = new AtlasMemory(memory, atlas);
  }

  use(plan: OctavePlan): void {
    if (this.loaded === plan) return;
    this.f64.set(plan.data, AT.plan);
    this.loaded = plan;
  }

  /** Macro coordinates, regional noise and the lowest variation of the first points. */
  abstract warp(count: number, octaves: number): void;
  /** Reads the atlas at the first points, once `cells` says where they lie on it. */
  abstract survey(count: number): void;
  /** Turns what `survey` found into the state that the octaves start from. */
  abstract character(count: number): void;
  /** Runs steps [first, end) of the plan on points [from, to). */
  abstract octaves(from: number, to: number, first: number, end: number): void;
  /** Fills the state of a row of samples from the lattice: `gap` counts lattice rows and
   *  `t` is how far past that row the samples lie. Four samples per node, starting on the
   *  second node of the row. */
  abstract interpolate(gap: number, t: number, cells: number): void;
  /** Landforms and water for points [from, to), whose octaves are done. Fills `out`. */
  abstract land(from: number, to: number, dunes: number, meanders: number): void;
  /** Copies finished points to the start of a row of the grid. */
  abstract record(from: number, count: number, row: number): void;
  /** Fills the colour and data textures from the grid. */
  abstract paint(job: PaintJob): void;
  /** Makes the mipmaps of the textures that `paint` left in the grid. */
  abstract shrink(width: number): void;
}

export class JsKernel extends Kernel {
  readonly name = 'js';
  private readonly ints: Int32Array;

  constructor(atlas: Atlas) {
    super(new ArrayBuffer(AtlasMemory.end(atlas)), atlas);
    this.ints = new Int32Array(this.f64.buffer, 0, AT.size * 2);
  }

  warp(count: number, octaves: number): void {
    const F = this.f64;
    const st = this.state;
    const region = AT.warp + WARP_OCTAVES * WARP.size;
    for (let i = 0; i < count; i++) {
      const x = F[i];
      const y = F[BATCH + i];
      const z = F[2 * BATCH + i];
      let wx = x;
      let wy = y;
      let wz = z;
      let low = 0;
      for (let k = 0, o: number = AT.warp; k < octaves; k++, o += WARP.size) {
        const f = F[o + WARP.freq];
        gnoise(x * f + F[o + WARP.x], y * f + F[o + WARP.y], z * f + F[o + WARP.z], this.ints[o * 2]);
        const a = F[o + WARP.strain];
        wx += a * N.x;
        wy += a * N.y;
        wz += a * N.z;
        low += N.v * F[o + WARP.low];
      }
      st[S.dx + i] = wx;
      st[S.dy + i] = wy;
      st[S.dz + i] = wz;
      st[S.low + i] = low;
      const rf = F[region + WARP.freq];
      st[S.rugged + i] = gnoise(x * rf + 5.2, y * rf, z * rf - 8.8, this.ints[region * 2]);
    }
  }

  survey(count: number): void {
    survey(this.f64, this.atlas, count);
  }

  character(count: number): void {
    character(this.f64, count);
  }

  /** Coarse to fine. Each octave adds noise at wavelength λ and then carves gullies at λ/3.6
   *  that follow the fall line of everything larger. The gap matters: gullies steered by
   *  relief of their own size curl and tangle. One noise value feeds both a smooth (hills)
   *  and a ridged (peaks) response. */
  octaves(from: number, to: number, first: number, end: number): void {
    const F = this.f64;
    const st = this.state;
    for (let i = from; i < to; i++) {
      const x = F[i];
      const y = F[BATCH + i];
      const z = F[2 * BATCH + i];
      const fx = x + st[S.dx + i] * DETAIL_FOLLOW;
      const fy = y + st[S.dy + i] * DETAIL_FOLLOW;
      const fz = z + st[S.dz + i] * DETAIL_FOLLOW;
      const cut = st[S.cut + i];
      const stir = st[S.low + i];
      const bold = st[S.bold + i];
      const calm = st[S.calm + i];
      const steepness = 0.62 * Math.min(1, st[S.m + i] * 1.25);
      let h = st[S.h + i];
      let Gx = st[S.gx + i];
      let Gy = st[S.gy + i];
      let Gz = st[S.gz + i];
      let ah = st[S.ah + i];
      let am = st[S.am + i];
      let weight = st[S.weight + i];
      let mid = st[S.mid + i];
      let high = st[S.high + i];
      let vale = st[S.vale + i];
      for (let k = first; k < end; k++) {
        const o = AT.plan + k * STEP.size;
        const flags = this.ints[o * 2];
        if (flags & FLAG.noise) {
          const q = o + STEP.matrix;
          const n = gnoise(F[q] * fx + F[q + 1] * fy + F[q + 2] * fz, F[q + 3] * fx + F[q + 4] * fy + F[q + 5] * fz, F[q + 6] * fx + F[q + 7] * fy + F[q + 8] * fz, this.ints[o * 2 + STEP.seed]);
          const an = Math.sqrt(n * n + CREST);
          const r = Math.max(1 - 1.55 * an, 0);
          const r2 = r * r;
          const roll = F[o + STEP.roll];
          const tall = am * weight;
          h += F[o + STEP.w] * (ah * n + tall * (roll * n + F[o + STEP.ridged] * (r2 - 0.36)));
          if (flags & FLAG.gradient) {
            const g = F[o + STEP.grad] * (ah + tall * (roll - (F[o + STEP.pull] * r * n) / an));
            Gx += g * (F[q] * N.x + F[q + 3] * N.y + F[q + 6] * N.z);
            Gy += g * (F[q + 1] * N.x + F[q + 4] * N.y + F[q + 7] * N.z);
            Gz += g * (F[q + 2] * N.x + F[q + 5] * N.y + F[q + 8] * N.z);
          }
          weight = 0.3 + 0.7 * Math.min(1, F[o + STEP.keepR] * r2 + F[o + STEP.keep] + F[o + STEP.keepN] * n) * weight;
          mid += n * F[o + STEP.mid];
          high += n * F[o + STEP.high];
          ah *= F[o + STEP.fade] + calm * F[o + STEP.mixHills];
          am *= 0.36 + calm * F[o + STEP.mixPeaks];
        }
        if (flags & FLAG.gullies) {
          const rad = Gx * x + Gy * y + Gz * z;
          const tx = Gx - rad * x;
          const ty = Gy - rad * y;
          const tz = Gz - rad * z;
          const s2 = tx * tx + ty * ty + tz * tz;
          const b = F[o + STEP.boldA] + F[o + STEP.boldB] * bold;
          const soft = F[o + STEP.soft] * b;
          const inv = 1 / Math.sqrt(s2 + soft * soft);
          const stray = F[o + STEP.stray] * (stir + mid) * inv;
          const sx = (y * tz - z * ty) * inv + tx * stray;
          const sy = (z * tx - x * tz) * inv + ty * stray;
          const sz = (x * ty - y * tx) * inv + tz * stray;
          const f = F[o + STEP.cell];
          stripes(fx * f, fy * f, fz * f, sx, sy, sz, STRIPE_TURNS, this.ints[o * 2 + STEP.gullySeed]);
          // Active ranges are incised at every scale; elsewhere depth follows slope.
          // Gullies shallow out toward divides, where little water has gathered.
          const steep = Math.sqrt(Math.min(0.8, Math.sqrt(s2))) * 0.75 + steepness;
          const gather = s2 / (s2 + F[o + STEP.gather] * (b * b));
          const a = F[o + STEP.depth] * cut * steep * gather;
          // Carve down from the spur tops so that spurs join their crest line.
          h += a * (STRIPE.c - 0.85);
          vale -= F[o + STEP.vale] * gather * STRIPE.c;
          const turn = F[o + STEP.steer] * a * STRIPE.s;
          Gx += sx * turn;
          Gy += sy * turn;
          Gz += sz * turn;
        }
      }
      st[S.h + i] = h;
      st[S.gx + i] = Gx;
      st[S.gy + i] = Gy;
      st[S.gz + i] = Gz;
      st[S.ah + i] = ah;
      st[S.am + i] = am;
      st[S.weight + i] = weight;
      st[S.mid + i] = mid;
      st[S.high + i] = high;
      st[S.vale + i] = vale;
    }
  }

  interpolate(gap: number, t: number, cells: number): void {
    const F = this.f64;
    const row = STATE * NODE_ROW;
    const o = AT.nodes + gap * row;
    const [v0, v1, v2, v3] = cubic(t);
    for (let q = 0; q < row; q++) F[AT.columns + q] = v0 * F[o + q] + v1 * F[o + row + q] + v2 * F[o + 2 * row + q] + v3 * F[o + 3 * row + q];
    for (let u = 0; u < NODE_STEP; u++) {
      const [w0, w1, w2, w3] = cubic(u / NODE_STEP);
      for (let f = 0; f < STATE; f++) {
        const c = AT.columns + f * NODE_ROW;
        const d = AT.state + f * BATCH + u;
        for (let i = 0; i < cells; i++) F[d + i * NODE_STEP] = w0 * F[c + i] + w1 * F[c + i + 1] + w2 * F[c + i + 2] + w3 * F[c + i + 3];
      }
    }
  }

  land(from: number, to: number, dunes: number, meanders: number): void {
    land(this.f64, this.ints, this.atlas, from, to, dunes, meanders);
  }

  record(from: number, count: number, row: number): void {
    record(this.f64, this.grid, from, count, row);
  }

  paint(job: PaintJob): void {
    paintTexels(this.grid, job);
  }

  shrink(width: number): void {
    shrinkTexels(this.grid, width);
  }
}
