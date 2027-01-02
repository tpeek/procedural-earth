/** Places the shrubs, ferns, reeds, fallen trunks and rocks of one tile. Like the trees they follow
 *  the ground's own colouring and climate. They are small, so they belong to the finest tiles, and
 *  stand exactly on the triangles that are drawn there: a few centimetres of error would show. */
import { cos, hypot, sin } from '../core/exact';
import { add, cross, dot, normalize, scale, smoothstep, sub, type Vec3 } from '../core/math';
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

/** A byte holds kind and variant, so eight is as many as there can be. */
export const COVER = { bush: 0, heath: 1, scrub: 2, fern: 3, reed: 4, boulder: 5, crag: 6, log: 7 } as const;
export type Cover = (typeof COVER)[keyof typeof COVER];
export const COVERS = 8;
export const isRock = (kind: number) => kind === COVER.boulder || kind === COVER.crag;

/** Shortest and tallest, in metres. */
const HEIGHT: readonly (readonly [number, number])[] = [[0.7, 2.3], [0.22, 0.65], [0.4, 1.4], [0.45, 1.05], [1.3, 2.7], [0.25, 1.9], [0.3, 2.4], [1, 2.3]];
/** Leaf and rock colours, 8-bit sRGB. They are mixed with the colour of the ground. */
const TINT: readonly (readonly [number, number, number])[] = [[70, 88, 44], [66, 72, 40], [84, 84, 56], [58, 84, 36], [80, 96, 52], [140, 130, 118], [130, 116, 102], [74, 90, 38]];
/** Reeds of last year, and those of cold or dry places. */
const STRAW = [140, 124, 84] as const;

/** Depth down to which reeds stand in water, and height above it up to which they stand on land. */
export const REEDS = { deep: 0.6, high: 0.45 } as const;
/** From the middle of a fallen trunk to its ends, for one a metre high at the root. */
export const LOG_HALF = 2.2;
/** How far the ground may fall away or rise below the ends of a trunk, in metres. */
const LOG_GAP = 0.22;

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

/** The directions a plant can face: cosine and sine, as the shaders work them out from its look. */
const FACING = Array.from({ length: VARIANTS / 2 }, (_, k) => [cos((k / (VARIANTS / 2)) * 2 * Math.PI), sin((k / (VARIANTS / 2)) * 2 * Math.PI)] as const);

export interface TileMesh {
  /** Squares along the tile's side. */
  quads: number;
  /** xyz per vertex, relative to the tile's centre. */
  position: Float32Array;
  /** Which diagonal splits each square. */
  split: Uint8Array;
  /** The tile's centre, from the planet's. */
  center: Vec3;
}

/** How many flowers the climate lets a meadow bear on this tile, 0..1. Most grow where summers are mild
 *  and there is some rain: on mountain pastures and in temperate grassland. */
export function bloomOf({ field }: Grid, texels: number): number {
  const o = (texels / 2 + 1) * (GRID_WIDTH + 1);
  const t = field.temperature[o] - LAPSE * Math.max(0, field.height[o]);
  const damp = humidityIndex(field.precipitation[o], t);
  const mild = smoothstep(-7, 0, t) * (0.3 + 0.7 * smoothstep(25, 17, t));
  return mild * smoothstep(0.14, 0.36, damp) * (1 - 0.5 * smoothstep(0.8, 1.3, damp));
}

/** Fills the tile whose samples and colours are in `grid`. `texels` is its width in samples. */
export function plantUndergrowth(grid: Grid, mesh: TileMesh, key: TileKey, texels: number, seed: number): Trees | null {
  const { field, surface, color } = grid;
  const { quads: Q, position: P, split, center } = mesh;
  const V = Q + 1;
  /** The place at (x, y) of the tile, 0..1, on the triangle that lies there. */
  const stand = (x: number, y: number): Vec3 => {
    const gx = x * Q;
    const gy = y * Q;
    const a = Math.min(Q - 1, Math.floor(gx));
    const b = Math.min(Q - 1, Math.floor(gy));
    const u = gx - a;
    const v = gy - b;
    const c = (b * V + a) * 3;
    const flip = split[b * Q + a] > 0;
    const at = (q: number) => {
      const [p00, p10, p01, p11] = [P[c + q], P[c + 3 + q], P[c + V * 3 + q], P[c + V * 3 + 3 + q]];
      return flip
        ? u + v < 1 ? p00 + u * (p10 - p00) + v * (p01 - p00) : p11 + (1 - u) * (p01 - p11) + (1 - v) * (p10 - p11)
        : u > v ? p00 + u * (p10 - p00) + v * (p11 - p10) : p00 + v * (p01 - p00) + u * (p11 - p01);
    };
    return [at(0), at(1), at(2)];
  };
  // Along the tile's sides, and the way the shaders turn plants.
  const up = normalize(center);
  const sideX = sub([P[3 * Q], P[3 * Q + 1], P[3 * Q + 2]], [P[0], P[1], P[2]]);
  const sideY = sub([P[3 * Q * V], P[3 * Q * V + 1], P[3 * Q * V + 2]], [P[0], P[1], P[2]]);
  const east = normalize(cross([0, 1, 0], up));
  const north = cross(up, east);
  const acrossX = cross(sideY, up);
  const acrossY = cross(up, sideX);
  /** The facing from `first` on in which a trunk lies best on the ground, or -1 if none will do. */
  const bed = (x: number, y: number, half: number, first: number): number => {
    const level = dot(stand(x, y), up);
    let best = -1;
    let least = LOG_GAP;
    for (let k = 0; k < FACING.length && least > LOG_GAP / 2; k++) {
      const way = (first + k) % FACING.length;
      const along = add(scale(east, FACING[way][0] * half), scale(north, FACING[way][1] * half));
      const dx = dot(along, acrossX) / dot(sideX, acrossX);
      const dy = dot(along, acrossY) / dot(sideY, acrossY);
      if (Math.min(x - Math.abs(dx), y - Math.abs(dy)) < 0 || Math.max(x + Math.abs(dx), y + Math.abs(dy)) > 1) continue;
      let gap = 0;
      for (const t of [-1, -0.5, 0.5, 1]) gap = Math.max(gap, Math.abs(dot(stand(x + t * dx, y + t * dy), up) - level));
      if (gap < least) [best, least] = [way, gap];
    }
    return best;
  };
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
    const near = field.waterLevel[o] > 0 || field.height[o] < 60 ? field.height[o] - field.waterLevel[o] : 1e3;
    const t = field.temperature[o] - LAPSE * Math.max(0, field.height[o]);
    const summer = t - 8 * smoothstep(6, 24, field.temperature[o]);
    const damp = humidityIndex(field.precipitation[o], t) + 0.42 * field.riparian[o] * smoothstep(3, 14, t);
    const slope = hypot(surface[o + 1] - surface[o - 1], surface[o + GRID_WIDTH] - surface[o - GRID_WIDTH]) / (2 * spacing);

    const X = key.ix * ROWS + column;
    const Y = key.iy * ROWS + row;
    const group = clumps(face, X, Y, 9) * 0.6 + clumps(face + 1, X, Y, 3.7) * 0.4;
    const crowd = smoothstep(0.42, 0.68, group);

    // Reeds line fresh and quiet water, in belts with gaps between them.
    let reed = 0;
    if (near > -REEDS.deep && near < REEDS.high) {
      const fresh = (field.waterLevel[o] > 0.01 ? 1 : smoothstep(0.4, 0.8, field.riparian[o])) * smoothstep(0.35, 0.1, field.salt[o]);
      const quiet = field.wet[o] ? smoothstep(0.35, 0.05, field.strand[o]) : 1;
      const belt = clumps(face + 3, X, Y, 15) * 0.65 + clumps(face + 4, X, Y, 4.3) * 0.35;
      reed = 0.92 * fresh * quiet * smoothstep(-1, 3, t) * smoothstep(0.46, 0.54, belt) * smoothstep(0.7, 0.35, slope);
    }
    const reedy = luck < reed;
    if (!reedy && (near < 0.25 || field.wet[o] + field.wet[o + 1] + field.wet[o + GRID_WIDTH] + field.wet[o + GRID_WIDTH + 1] > 0)) continue;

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

    const fallen = 0.026 * wood * smoothstep(0.25, 0.5, damp) * smoothstep(-2, 3, summer) * (0.5 + crowd);

    let kind: Cover;
    if (reedy) kind = COVER.reed;
    // From the other end, so that trunks take the place of nothing else.
    else if (luck > 1 - fallen && near > 1.2) kind = COVER.log;
    else if (luck < stone) kind = chance() < 0.3 + 0.5 * smoothstep(0.15, 0.7, slope) + 0.2 * smoothstep(0.3, 0.1, damp) ? COVER.crag : COVER.boulder;
    else if (luck < stone + fern) kind = COVER.fern;
    else if (luck < stone + fern + bush) kind = COVER.bush;
    else if (luck < stone + fern + bush + heath) kind = COVER.heath;
    else if (luck < stone + fern + bush + heath + scrub) kind = COVER.scrub;
    else continue;

    const [low, high] = HEIGHT[kind];
    const size = chance();
    // Many small ones and few large, above all among rocks.
    const steep = isRock(kind) ? size * size * size * size * size : kind === COVER.reed ? size : 0.6 * size + 0.4 * size * size * size;
    const height = (low + (high - low) * steep) * (kind === COVER.bush ? 0.75 + 0.35 * crowd : kind === COVER.scrub ? 0.7 + 0.6 * smoothstep(0.1, 0.3, damp) : kind === COVER.reed ? 0.72 + 0.28 * smoothstep(4, 14, t) : 1);
    let turn = -1;
    if (kind === COVER.log) {
      turn = bed(x, y, height * LOG_HALF, bits >>> 28);
      if (turn < 0) continue;
    }

    const p = count * 4;
    place.set(stand(x, y), p);
    place[p + 3] = height;
    const share = isRock(kind) ? 0.55 : kind === COVER.fern ? 0.2 : kind === COVER.bush ? 0.35 : kind === COVER.reed ? 0.08 : 0.25;
    const shade = isRock(kind) ? 0.8 + 0.4 * chance() : 0.85 + 0.3 * chance();
    const straw = kind === COVER.reed ? 0.12 + 0.7 * smoothstep(0.35, 0.7, clumps(face + 6, X, Y, 9)) * smoothstep(20, 6, t) : 0;
    for (let q = 0; q < 3; q++) {
      const tint = TINT[kind][q] + (STRAW[q] - TINT[kind][q]) * straw;
      look[p + q] = Math.min(255, Math.round((tint + (color[texel + q] - tint) * share) * shade));
    }
    let variant = bits >>> 27;
    // Each patch of reeds is of one sort, and a trunk lies the way the ground lets it.
    if (kind === COVER.reed) variant = (variant % FACING.length) + (clumps(face + 5, X, Y, 7) < 0.45 ? FACING.length : 0);
    else if (turn >= 0) variant += turn - (variant % FACING.length);
    look[p + 3] = kind * VARIANTS + variant;
    count++;
  }
  return count ? { place: place.slice(0, count * 4), look: look.slice(0, count * 4) } : null;
}
