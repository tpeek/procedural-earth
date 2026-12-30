/** Fills a tile's two textures: slope, colour and water for every texel.
 *
 *  This file and `surface.ts` are the reference, in plain TypeScript. `texelsWasm.ts` is the
 *  same arithmetic in WebAssembly, two texels at a time. The two must agree to the last bit,
 *  so change them together and use only operations that every machine rounds alike (see
 *  `octaves.ts`). `tests/texels.test.ts` compares them.
 *
 *  Samples lie in a grid one wider than the texture on every side, so that slopes at the
 *  border use the same ground as the neighbouring tile. */
import { log, pow } from '../core/exact';
import { FACES } from '../core/cubeSphere';
import { shadeSurface } from './surface';
import type { TerrainSample } from './terrain';

/** Samples from one row of the grid to the next, whatever the tile's size; even. */
export const GRID_WIDTH = 132;
const PLANE = GRID_WIDTH * GRID_WIDTH;
/** What is kept of each sample besides its direction and surface height. */
export const FIELD = {
  height: 0, waterLevel: 1, wet: 2, temperature: 3, precipitation: 4, mountain: 5, riparian: 6, riverCover: 7, lava: 8,
  dunes: 9, vale: 10, varLow: 11, varMid: 12, varHigh: 13, salt: 14, strand: 15,
} as const;
const FIELDS = 16;

export interface Level {
  /** Where the level starts in the array that holds all of them. */
  start: number;
  /** Texels per row and column. */
  width: number;
}

/** The mipmap levels of a square texture with four numbers per texel, largest first. */
export function mipLevels(width: number): Level[] {
  const levels: Level[] = [];
  for (let w = width, start = 0; w >= 1; start += w * w * 4, w >>= 1) levels.push({ start, width: w });
  return levels;
}

/** Numbers in all levels together. */
export const mipSize = (width: number): number => mipLevels(width).reduce((n, l) => n + l.width * l.width * 4, 0);

/** Two texels are written at a time, so an odd row spills one texel past its end. */
const TEXELS = mipSize(GRID_WIDTH - 2) / 4 + 2;
const SRGB_STEPS = 4096;

/** Where each block starts, in bytes from the start of the grid. */
const fields = 4 * PLANE * 8;
const job = fields + FIELDS * PLANE * 4;
const data = job + 24 * 8;
const color = data + TEXELS * 8;
const srgb = color + TEXELS * 4;
export const GRID = {
  x: 0, y: PLANE * 8, z: 2 * PLANE * 8,
  /** Visible surface height. */
  surface: 3 * PLANE * 8,
  /** One plane of 32-bit floats per field. */
  fields, plane: PLANE * 4,
  /** Constants of the tile being painted, for the port. */
  job, data, color,
  /** 8-bit sRGB by linear brightness. */
  srgb,
  bytes: Math.ceil((srgb + SRGB_STEPS + 1) / 16) * 16,
} as const;

/** The grid inside a kernel's memory. */
export class Grid {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  readonly surface: Float64Array;
  readonly field: { readonly [K in keyof typeof FIELD]: Float32Array };
  readonly job: Float64Array;
  /** Results, row after row without gaps, then their mipmaps. */
  readonly color: Uint8Array;
  readonly data: Uint16Array;
  readonly srgb: Uint8Array;

  constructor(memory: ArrayBuffer, start: number) {
    const plane = (offset: number) => new Float64Array(memory, start + offset, PLANE);
    this.x = plane(GRID.x);
    this.y = plane(GRID.y);
    this.z = plane(GRID.z);
    this.surface = plane(GRID.surface);
    const names = Object.keys(FIELD) as (keyof typeof FIELD)[];
    this.field = Object.fromEntries(names.map((k) => [k, new Float32Array(memory, start + GRID.fields + FIELD[k] * GRID.plane, PLANE)])) as Grid['field'];
    this.job = new Float64Array(memory, start + GRID.job, 24);
    this.color = new Uint8Array(memory, start + GRID.color, TEXELS * 4);
    this.data = new Uint16Array(memory, start + GRID.data, TEXELS * 4);
    this.srgb = new Uint8Array(memory, start + GRID.srgb, SRGB_STEPS + 1);
    for (let i = 0; i <= SRGB_STEPS; i++) {
      const c = i / SRGB_STEPS;
      this.srgb[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1 / 2.4) - 0.055));
    }
  }
}

export interface PaintJob {
  face: number;
  radius: number;
  /** Metres between samples. */
  spacing: number;
  /** Texels per row and column of the result; one more than the tile's nominal size. */
  width: number;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** Bits of a half float, rounded toward zero. */
export function toHalf(v: number): number {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 112;
  if (e <= 0) return e < -10 ? sign : sign | (((x & 0x7fffff) | 0x800000) >>> (14 - e));
  if (e >= 31) return sign | 0x7bff;
  return sign | (e << 10) | ((x >>> 13) & 0x3ff);
}

/** The value of the lowest mantissa bit of a half float, by its sign and exponent. */
const UNIT = Float64Array.from({ length: 64 }, (_, i) => (i & 32 ? -1 : 1) * 2 ** (Math.max(1, i & 31) - 25));
/** The number that the bits of a finite half float stand for. */
export const fromHalf = (h: number): number => UNIT[h >> 10] * ((h & 0x3ff) + (h & 0x7c00 ? 1024 : 0));

/** Relief at orbital scales is subpixel; a little exaggeration keeps ranges legible. */
export function reliefBoost(spacing: number): number {
  const t = Math.min(1, Math.max(0, (log(spacing) / Math.LN2 - 8) / 6));
  return 1 + 2.4 * t * t * (3 - 2 * t);
}

/** Height above water given to texels away from any shore, as a share of the spacing, and
 *  the least that dry ground beside water gets. */
export const DRY = 0.25;
export const MARGIN = 0.03;

const sample: TerrainSample = {
  height: 0, waterLevel: 0, wet: false, surface: 0, temperature: 0, precipitation: 0, mountain: 0,
  riparian: 0, riverCover: 0, vale: 0, lava: 0, dunes: 0, salt: 0, strand: 0, varLow: 0, varMid: 0, varHigh: 0,
};

export function paintTexels(g: Grid, { face, radius: R, spacing, width }: PaintJob): void {
  const W = GRID_WIDTH;
  const { x: X, y: Y, z: Z, surface: H, field, color, data, srgb } = g;
  const { height, waterLevel, wet } = field;
  const [ex, ey, ez] = FACES[face].u;
  const boost = reliefBoost(spacing);
  const toSrgb = (c: number) => srgb[c <= 0 ? 0 : c >= 1 ? SRGB_STEPS : (c * SRGB_STEPS) | 0];
  const s = sample;
  for (let j = 0, k = 0; j < width; j++) {
    for (let i = 0; i < width; i++, k += 4) {
      const o = (j + 1) * W + i + 1;
      const ux = X[o];
      const uy = Y[o];
      const uz = Z[o];
      // Tangent frame: face u-axis projected onto the sphere, then up × T.
      const du = ex * ux + ey * uy + ez * uz;
      let tx = ex - du * ux;
      let ty = ey - du * uy;
      let tz = ez - du * uz;
      const tl = 1 / Math.sqrt(tx * tx + ty * ty + tz * tz);
      tx *= tl;
      ty *= tl;
      tz *= tl;
      const bx = uy * tz - uz * ty;
      const by = uz * tx - ux * tz;
      const bz = ux * ty - uy * tx;
      // Solve the 2×2 system for the height gradient along (T, B).
      const l = o - 1;
      const r = o + 1;
      const dn = o - W;
      const up = o + W;
      const ax = (X[r] - X[l]) * R;
      const ay = (Y[r] - Y[l]) * R;
      const az = (Z[r] - Z[l]) * R;
      const cx = (X[up] - X[dn]) * R;
      const cy = (Y[up] - Y[dn]) * R;
      const cz = (Z[up] - Z[dn]) * R;
      const a1 = ax * tx + ay * ty + az * tz;
      const b1 = ax * bx + ay * by + az * bz;
      const a2 = cx * tx + cy * ty + cz * tz;
      const b2 = cx * bx + cy * by + cz * bz;
      const h1 = H[r] - H[l];
      const h2 = H[up] - H[dn];
      const det = 1 / (a1 * b2 - a2 * b1);
      const gT = (h1 * b2 - h2 * b1) * det;
      const gB = (a1 * h2 - a2 * h1) * det;
      const slope = Math.sqrt(gT * gT + gB * gB);

      s.height = height[o];
      s.waterLevel = waterLevel[o];
      s.wet = wet[o] === 1;
      s.surface = H[o];
      s.temperature = field.temperature[o];
      s.precipitation = field.precipitation[o];
      s.mountain = field.mountain[o];
      s.riparian = field.riparian[o];
      s.riverCover = field.riverCover[o];
      s.lava = field.lava[o];
      s.dunes = field.dunes[o];
      s.salt = field.salt[o];
      s.strand = field.strand[o];
      s.varLow = field.varLow[o];
      s.varMid = field.varMid[o];
      s.varHigh = field.varHigh[o];
      s.vale = field.vale[o];
      const c = shadeSurface(s, slope, spacing);
      color[k] = toSrgb(c.r);
      color[k + 1] = toSrgb(c.g);
      color[k + 2] = toSrgb(c.b);
      color[k + 3] = Math.floor(255 * Math.min(1, Math.max(0, c.texture)) + 0.5);
      data[k] = toHalf(gT * boost);
      data[k + 1] = toHalf(gB * boost);
      // Only samples beside open water carry a true height above it, which keeps
      // shorelines smooth. The rest hold a constant: the shader finds shores from this
      // value's screen-space rate of change, so any other variation reads as water.
      let depth = spacing * DRY;
      if (s.wet && !c.frozenSea) depth = Math.min(s.height - s.waterLevel, -0.01);
      else if (wet[l] + wet[r] + wet[dn] + wet[up] + wet[dn - 1] + wet[dn + 1] + wet[up - 1] + wet[up + 1] > 0) {
        depth = Math.min(depth, Math.max(s.height - s.waterLevel, spacing * MARGIN));
      }
      data[k + 2] = toHalf(Math.max(-9000, Math.min(9000, depth)));
      data[k + 3] = toHalf(c.clarity);
    }
  }
}
