/** Places the shrubs, ferns and rocks of one tile. Like the trees they follow the ground's own
 *  colouring and climate. They are small, so they belong to the finest tiles, and stand exactly on
 *  the triangles that are drawn there: a few centimetres of error would show. */
import { hypot } from '../core/exact';
import { smoothstep } from '../core/math';
import { mix32, Rng } from '../core/rng';
import { humidityIndex } from './atlas/climate';
import { LAPSE } from './surface';
import { GRID_WIDTH, type Grid } from './texels';
import type { TileKey } from './tileBuilder';
import { type Trees, VARIANTS } from './trees';

/** The level of the tiles that carry undergrowth; about 76 m wide. */
export const UNDERGROWTH_LEVEL = 17;
/** Places per tile edge, some 2.7 m apart. */
const ROWS = 28;
export const MAX_UNDERGROWTH = ROWS * ROWS;

export const COVER = { bush: 0, heath: 1, scrub: 2, fern: 3, boulder: 4, crag: 5 } as const;
export type Cover = (typeof COVER)[keyof typeof COVER];
export const COVERS = 6;
/** From this kind on they are stone. */
export const FIRST_ROCK = COVER.boulder;

/** Shortest and tallest, in metres. */
const HEIGHT: readonly (readonly [number, number])[] = [[0.7, 2.3], [0.22, 0.65], [0.4, 1.4], [0.45, 1.05], [0.25, 1.9], [0.3, 2.4]];
/** Leaf and rock colours, 8-bit sRGB. They are mixed with the colour of the ground. */
const TINT: readonly (readonly [number, number, number])[] = [[70, 88, 44], [66, 72, 40], [84, 84, 56], [58, 84, 36], [140, 130, 118], [130, 116, 102]];

/** A fixed random order, so that any first part covers the tile evenly. */
const ORDER = (() => {
  const order = Uint16Array.from({ length: MAX_UNDERGROWTH }, (_, i) => i);
  const rng = new Rng(0x5a17);
  for (let i = MAX_UNDERGROWTH - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
})();

const place = new Float32Array(MAX_UNDERGROWTH * 4);
const look = new Uint8Array(MAX_UNDERGROWTH * 4);

/** Smooth noise in 0..1 over places of the whole face, so that groups do not end at a tile's edge. */
function clumps(seed: number, x: number, y: number, wide: number): number {
  const gx = x / wide;
  const gy = y / wide;
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const u = smoothstep(0, 1, gx - i);
  const v = smoothstep(0, 1, gy - j);
  const at = (a: number, b: number) => mix32(mix32(seed ^ a) ^ Math.imul(b, 0x9e3779b1)) / 4294967296;
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

export interface TileMesh {
  /** Squares along the tile's side. */
  quads: number;
  /** xyz per vertex, relative to the tile's centre. */
  position: Float32Array;
  /** Which diagonal splits each square. */
  split: Uint8Array;
}

/** Fills the tile whose samples and colours are in `grid`. `texels` is its width in samples. */
export function plantUndergrowth(grid: Grid, mesh: TileMesh, key: TileKey, texels: number, seed: number): Trees | null {
  const { field, surface, color } = grid;
  const { quads: Q, position: P, split } = mesh;
  const V = Q + 1;
  const face = mix32(seed ^ key.face);
  const home = mix32(mix32(face ^ key.ix) ^ Math.imul(key.iy, 0x9e3779b1));
  // Rise over run between samples, from the mesh's own size.
  const spacing = hypot(P[3 * Q] - P[0], P[3 * Q + 1] - P[1], P[3 * Q + 2] - P[2]) / texels;
  let count = 0;
  for (let k = 0; k < MAX_UNDERGROWTH; k++) {
    const cell = ORDER[k];
    let bits = mix32(home + cell);
    const chance = () => (bits = mix32(bits + 0x6d2b79f5)) / 4294967296;
    const column = cell % ROWS;
    const row = Math.floor(cell / ROWS);
    const x = (column + 0.05 + 0.9 * chance()) / ROWS;
    const y = (row + 0.05 + 0.9 * chance()) / ROWS;
    const luck = chance();
    const i = Math.floor(x * texels);
    const j = Math.floor(y * texels);
    const texel = (j * (texels + 1) + i) * 4;
    const family = color[texel + 3] / 255;
    // Firn and salt are bare.
    if (family > 0.9) continue;
    const o = (j + 1) * GRID_WIDTH + i + 1;
    if (field.wet[o] + field.wet[o + 1] + field.wet[o + GRID_WIDTH] + field.wet[o + GRID_WIDTH + 1] > 0) continue;
    const near = field.waterLevel[o] > 0 || field.height[o] < 60 ? field.height[o] - field.waterLevel[o] : 1e3;
    if (near < 0.25) continue;
    const t = field.temperature[o] - LAPSE * Math.max(0, field.height[o]);
    const summer = t - 8 * smoothstep(6, 24, field.temperature[o]);
    const damp = humidityIndex(field.precipitation[o], t) + 0.42 * field.riparian[o] * smoothstep(3, 14, t);
    const slope = hypot(surface[o + 1] - surface[o - 1], surface[o + GRID_WIDTH] - surface[o - GRID_WIDTH]) / (2 * spacing);

    const X = key.ix * ROWS + column;
    const Y = key.iy * ROWS + row;
    const group = clumps(face, X, Y, 9) * 0.6 + clumps(face + 1, X, Y, 3.7) * 0.4;
    const crowd = smoothstep(0.42, 0.68, group);

    // How likely each kind is here.
    const wood = smoothstep(0.21, 0.08, family);
    const meadow = smoothstep(0.42, 0.3, family) * (1 - wood);
    const grows = smoothstep(0.7, 0.58, family) * smoothstep(1.1, 0.6, slope);
    const sand = field.dunes[o];
    const fern = wood * smoothstep(0.55, 0.85, damp) * smoothstep(2, 7, t) * (0.12 + 0.75 * crowd);
    const bush = smoothstep(-1, 5, summer) * smoothstep(0.24, 0.42, damp) * (0.2 * wood * (0.3 + crowd) + meadow * (0.004 + 0.3 * crowd * crowd * smoothstep(0.25, 0.6, damp)));
    const heath = grows * smoothstep(-9, -4, summer) * (smoothstep(4, -1, summer) * (0.1 + 0.6 * crowd) + 0.1 * wood * smoothstep(9, 3, t));
    const dry = smoothstep(0.42, 0.24, damp) * smoothstep(0.035, 0.13, damp + 0.05 * field.vale[o]) * smoothstep(0, 5, t);
    const scrub = grows * dry * (1 - 0.85 * sand) * (1 - 0.75 * meadow) * (0.05 + 0.42 * smoothstep(0.3, 0.62, group));
    // Stones break off where rock shows and roll to the foot of steep slopes; ice sheets left some.
    const bare = smoothstep(0.52, 0.74, family) * (1 - sand);
    const strewn = clumps(face + 2, X, Y, 6);
    const stone = (1 - sand) * smoothstep(0.75, 0.45, field.salt[o]) * (0.42 * bare * smoothstep(0.35, 0.75, strewn) + (0.02 + 0.2 * smoothstep(0.25, 0.7, slope)) * smoothstep(0.6, 0.85, strewn) + 0.03 * smoothstep(3, -3, t) * smoothstep(0.5, 0.8, strewn));

    let kind: Cover;
    if (luck < stone) kind = chance() < 0.3 + 0.5 * smoothstep(0.15, 0.7, slope) + 0.2 * smoothstep(0.3, 0.1, damp) ? COVER.crag : COVER.boulder;
    else if (luck < stone + fern) kind = COVER.fern;
    else if (luck < stone + fern + bush) kind = COVER.bush;
    else if (luck < stone + fern + bush + heath) kind = COVER.heath;
    else if (luck < stone + fern + bush + heath + scrub) kind = COVER.scrub;
    else continue;

    const [low, high] = HEIGHT[kind];
    const size = chance();
    // Many small ones and few large, above all among rocks.
    const steep = kind >= FIRST_ROCK ? size * size * size * size * size : 0.6 * size + 0.4 * size * size * size;
    const height = (low + (high - low) * steep) * (kind === COVER.bush ? 0.75 + 0.35 * crowd : kind === COVER.scrub ? 0.7 + 0.6 * smoothstep(0.1, 0.3, damp) : 1);

    // On the triangle that lies there.
    const gx = x * Q;
    const gy = y * Q;
    const a = Math.min(Q - 1, Math.floor(gx));
    const b = Math.min(Q - 1, Math.floor(gy));
    const u = gx - a;
    const v = gy - b;
    const c = (b * V + a) * 3;
    const flip = split[b * Q + a] > 0;
    const p = count * 4;
    for (let q = 0; q < 3; q++) {
      const [p00, p10, p01, p11] = [P[c + q], P[c + 3 + q], P[c + V * 3 + q], P[c + V * 3 + 3 + q]];
      place[p + q] = flip
        ? u + v < 1 ? p00 + u * (p10 - p00) + v * (p01 - p00) : p11 + (1 - u) * (p01 - p11) + (1 - v) * (p10 - p11)
        : u > v ? p00 + u * (p10 - p00) + v * (p11 - p10) : p00 + v * (p01 - p00) + u * (p11 - p01);
    }
    place[p + 3] = height;
    const share = kind >= FIRST_ROCK ? 0.55 : kind === COVER.fern ? 0.2 : kind === COVER.bush ? 0.35 : 0.25;
    const shade = kind >= FIRST_ROCK ? 0.8 + 0.4 * chance() : 0.85 + 0.3 * chance();
    for (let q = 0; q < 3; q++) look[p + q] = Math.min(255, Math.round((TINT[kind][q] + (color[texel + q] - TINT[kind][q]) * share) * shade));
    look[p + 3] = kind * VARIANTS + (bits >>> 27);
    count++;
  }
  return count ? { place: place.slice(0, count * 4), look: look.slice(0, count * 4) } : null;
}
