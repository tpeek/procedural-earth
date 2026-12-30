/** Plants the trees of one tile. They follow the ground's own colouring: where it paints forest,
 *  trees stand close, and each takes the tint of the ground under it. So the woods seen from
 *  the air and the trees that replace them on the way down are the same woods.
 *
 *  Trees belong to tiles of one level. Finer tiles divide the ground under them, but the trees
 *  stay with their ancestor, and none has to be planted twice. */
import { smoothstep, type Vec3 } from '../core/math';
import { mix32, Rng } from '../core/rng';
import { humidityIndex } from './atlas/climate';
import { LAPSE } from './surface';
import { GRID_WIDTH, type Grid } from './texels';
import type { TileKey } from './tileBuilder';

/** The level of the tiles that carry trees; about 600 m wide. */
export const TREE_LEVEL = 14;
/** Trees per tile edge where the forest is closed, some 7.5 m apart. */
const ROWS = 80;
export const MAX_TREES = ROWS * ROWS;

export const KIND = { broadleaf: 0, conifer: 1, rainforest: 2, acacia: 3, palm: 4 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];
export const KINDS = 5;
/** Ways in which trees of a kind differ, by shape and by the direction they face; the look of a tree
 *  packs this with its kind. */
export const VARIANTS = 32;

/** Shortest and tallest, in metres. */
const HEIGHT: readonly (readonly [number, number])[] = [[11, 21], [10, 24], [19, 36], [5, 9.5], [8, 14]];
/** Leaf colour of a tree that stands alone, 8-bit sRGB. In a wood the ground's tint replaces it. */
const LEAVES: readonly (readonly [number, number, number])[] = [[70, 92, 42], [44, 66, 44], [46, 82, 34], [92, 104, 50], [84, 108, 48]];

export interface Trees {
  /** Foot of each tree relative to the tile's centre, and its height, in metres. */
  place: Float32Array;
  /** Tint in 8-bit sRGB, then kind × VARIANTS + variant. */
  look: Uint8Array;
}

/** The order in which cells are planted. Seen from afar only the first trees are drawn, so any
 *  first part of it must cover the tile evenly. */
const ORDER = (() => {
  const order = Uint16Array.from({ length: MAX_TREES }, (_, i) => i);
  const rng = new Rng(0x7ee5);
  for (let i = MAX_TREES - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
})();

const place = new Float32Array(MAX_TREES * 4);
const look = new Uint8Array(MAX_TREES * 4);

/** Plants the tile whose samples and colours are in `grid`. `texels` is its width in samples. */
export function plantTrees(grid: Grid, key: TileKey, texels: number, center: Vec3, radius: number, seed: number): Trees | null {
  const { x: X, y: Y, z: Z, surface, field, color } = grid;
  const home = mix32(mix32(mix32(seed ^ key.ix) ^ Math.imul(key.iy, 0x9e3779b1)) ^ key.face);
  let count = 0;
  for (let k = 0; k < MAX_TREES; k++) {
    const cell = ORDER[k];
    // Four numbers per cell, whatever became of the cells before it.
    let bits = mix32(home + cell);
    const chance = () => (bits = mix32(bits + 0x6d2b79f5)) / 4294967296;
    const u = (((cell % ROWS) + 0.08 + 0.84 * chance()) / ROWS) * texels;
    const v = ((Math.floor(cell / ROWS) + 0.08 + 0.84 * chance()) / ROWS) * texels;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const texel = ((v - j < 0.5 ? j : j + 1) * (texels + 1) + (u - i < 0.5 ? i : i + 1)) * 4;
    // The ground's texture family says how wooded it is: see `woodland` in surface.ts.
    const family = color[texel + 3] / 255;
    const cover = smoothstep(0.21, 0.06, family);
    const luck = chance();
    if (luck > cover && family > 0.56) continue;

    const o = (j + 1) * GRID_WIDTH + i + 1;
    if (field.wet[o] + field.wet[o + 1] + field.wet[o + GRID_WIDTH] + field.wet[o + GRID_WIDTH + 1] > 0) continue;
    const near = field.waterLevel[o] > 0 || field.height[o] < 60 ? field.height[o] - field.waterLevel[o] : 1e3;
    if (near < 1) continue;
    const t = field.temperature[o] - LAPSE * Math.max(0, field.height[o]);
    const summer = t - 8 * smoothstep(6, 24, field.temperature[o]);
    const damp = humidityIndex(field.precipitation[o], t) + 0.42 * field.riparian[o] * smoothstep(3, 14, t);
    let beach = false;
    if (luck > cover) {
      // Lone trees in grassland, in loose groups, and palms along warm shores.
      const group = smoothstep(-0.1, 0.5, field.varHigh[o] + 0.6 * field.varMid[o]);
      const lone = 0.09 * smoothstep(0.2, 0.45, damp) * smoothstep(-2, 6, summer) * smoothstep(0.5, 0.4, family) * (0.15 + 0.85 * group);
      const shore = 0.14 * smoothstep(20, 23, t) * smoothstep(6, 2.5, near) * smoothstep(0.3, 0.45, damp) * group * group;
      if (luck > lone + shore) continue;
      beach = luck > lone;
    }

    const pick = chance();
    let kind: Kind = KIND.broadleaf;
    if (beach || (t > 19.5 && pick < 0.65 * smoothstep(8, 3, near))) kind = KIND.palm;
    else if (pick < Math.max(smoothstep(9, 3, t), 0.1 * smoothstep(17, 12, t))) kind = KIND.conifer;
    else if (pick < smoothstep(17, 21, t)) kind = damp > 0.55 + 0.14 * pick && cover > 0.3 ? KIND.rainforest : damp < 0.6 || cover < 0.3 ? KIND.acacia : KIND.broadleaf;

    const [low, high] = HEIGHT[kind];
    const size = chance();
    // Few trees tower over the rest, and all stay small near the treeline and in thin woods.
    const tall = low + (high - low) * (0.75 * size + 0.25 * size * size * size);
    const height = tall * (0.4 + 0.6 * smoothstep(-5, 3, summer)) * (0.72 + 0.28 * cover);

    const a = u - i;
    const b = v - j;
    const blend = (F: Float64Array) => (F[o] * (1 - a) + F[o + 1] * a) * (1 - b) + (F[o + GRID_WIDTH] * (1 - a) + F[o + GRID_WIDTH + 1] * a) * b;
    const r = radius + blend(surface);
    const p = count * 4;
    place[p] = blend(X) * r - center[0];
    place[p + 1] = blend(Y) * r - center[1];
    place[p + 2] = blend(Z) * r - center[2];
    place[p + 3] = height;
    for (let c = 0; c < 3; c++) look[p + c] = Math.round(LEAVES[kind][c] + (color[texel + c] - LEAVES[kind][c]) * cover * 0.75);
    look[p + 3] = kind * VARIANTS + (bits >>> 27);
    count++;
  }
  return count ? { place: place.slice(0, count * 4), look: look.slice(0, count * 4) } : null;
}
