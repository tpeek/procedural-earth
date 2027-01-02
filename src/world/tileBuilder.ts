/** Builds everything the GPU needs for one terrain tile. Pure and worker-friendly. */
import { warpCoord, warpedToDir } from '../core/cubeSphere';
import type { Vec3 } from '../core/math';
import { subSeed } from '../core/rng';
import { AT, BATCH, NODE_ROW, NODE_STEP, OUT, STATE } from './layout';
import { splitOctave } from './octaves';
import type { Terrain } from './terrain';
import { DRY, GRID_WIDTH, mipSize, toHalf } from './texels';
import { plantTrees, TREE_LEVEL, type Trees } from './trees';
import { bloomOf, plantUndergrowth, UNDERGROWTH_LEVEL } from './undergrowth';

export interface TileKey {
  face: number;
  level: number;
  ix: number;
  iy: number;
}

export interface TileOptions {
  /** Texture texels per tile edge; a power of two. */
  texels: number;
  /** Mesh quads per tile edge; divides `texels`. */
  quads: number;
}

export interface TileData {
  key: TileKey;
  /** Tile centre in planet-fixed metres; vertices are relative to it. */
  center: Vec3;
  boundRadius: number;
  minHeight: number;
  /** No open water on it, nor right beside it. */
  dry: boolean;
  maxHeight: number;
  /** xyz per vertex, main grid then skirt. */
  position: Float32Array;
  /** Offset to the parent's surface at the same vertex. */
  morph: Float32Array;
  /** Surface elevation on the mesh grid, for picking and collision. */
  heights: Float32Array;
  /** Triangles, with each square split along the ground's own grain. */
  index: Uint16Array;
  /** sRGB albedo + texture family. This and the next hold every mipmap level, largest first. */
  color: Uint8Array;
  /** Half floats: slope along T, slope along B, height above water, clarity. */
  data: Uint16Array;
  /** The trees on it, for tiles of the level that carries them. */
  trees: Trees | null;
  /** Shrubs, ferns, reeds, fallen trunks and rocks, for the finest tiles. */
  undergrowth: Trees | null;
  /** How many flowers grow in its meadows, 0..1. Only the finest tiles say so. */
  bloom: number;
}

/** Edge length of a tile measured along the ground, metres. */
export function tileSize(radius: number, level: number): number {
  return (radius * Math.PI) / 2 / 2 ** level;
}

/** Which diagonal splits each square of a height grid: 0 for (0,0)–(1,1), 1 for the other.
 *  A fixed choice turns every crest that runs the other way into a row of teeth. The
 *  true height mid-square is estimated from a quadratic through the enclosing 2×2 block
 *  and the closer diagonal wins. Blocks never straddle a tile's quarters, so a child
 *  can repeat its parent's choices exactly. */
function chooseDiagonals(h: ArrayLike<number>, V: number, stride: number, out: Uint8Array): void {
  const Q = (V - 1) / stride;
  for (let j = 0; j < Q; j++) {
    for (let i = 0; i < Q; i++) {
      const a = i & 1;
      const b = j & 1;
      let mid = 0;
      for (let q = 0; q < 3; q++) {
        const wy = MID[b ? 2 - q : q];
        const row = (j - b + q) * stride * V;
        for (let p = 0; p < 3; p++) mid += wy * MID[a ? 2 - p : p] * h[row + (i - a + p) * stride];
      }
      const o = j * stride * V + i * stride;
      const down = stride * V;
      const straight = (h[o] + h[o + down + stride]) / 2;
      const cross = (h[o + stride] + h[o + down]) / 2;
      out[j * Q + i] = Math.abs(cross - mid) < Math.abs(straight - mid) ? 1 : 0;
    }
  }
}
/** Quadratic interpolation weights halfway between the first two of three samples. */
const MID = [0.375, 0.75, -0.125];

const d: Vec3 = [0, 0, 0];

/** Shortest wavelength left to the nodes of the sparse lattice, in node widths. Gullies are several times
 *  finer than the octave that steers them, so too low a value saws teeth into sharp
 *  crests on steep volcanoes. */
const NODE_WAVES = 32;
/** Coarsest level at which every macro field is smooth across a node. */
const NODE_LEVEL = 7;

export function buildTile(terrain: Terrain, key: TileKey, opt: TileOptions): TileData {
  const { face, level, ix, iy } = key;
  const T = opt.texels;
  const Q = opt.quads;
  const R = terrain.radius;
  const n = 2 ** level;
  const spacing = tileSize(R, level) / T;
  const W = T + 3;
  if (W + 3 > BATCH) throw new Error(`Tiles of ${T} texels do not fit the kernel's batch`);
  if (W > GRID_WIDTH) throw new Error(`Tiles of ${T} texels do not fit the kernel's grid`);
  const { grid } = terrain.kernel;
  const { x: X, y: Y, z: Z, surface: hs } = grid;

  // Dyadic face coordinates make shared samples bit-identical between tiles and levels.
  const coord = (i: number, base: number) => -1 + (2 * (base + i / T)) / n;
  let minH = Infinity;
  let maxH = -Infinity;
  const { out } = terrain.kernel;

  // Deep tiles are small next to most octaves. Those octaves are evaluated on a sparse
  // lattice and interpolated; only the fine ones run per sample. The lattice is shared
  // with neighbouring tiles, and along an edge the interpolant uses edge nodes alone,
  // so borders still agree exactly.
  const sparse = level >= NODE_LEVEL;
  const NQ = T / NODE_STEP + 5;
  const from = sparse ? splitOctave(spacing * NODE_STEP * NODE_WAVES) : 0;
  const F = terrain.kernel.f64;
  const node = (j: number, field: number) => AT.nodes + (j * STATE + field) * NODE_ROW;
  if (sparse) {
    for (let j = 0; j < NQ; j++) {
      const t = warpCoord(coord((j - 2) * NODE_STEP, iy));
      for (let i = 0; i < NQ; i++) {
        warpedToDir(face, warpCoord(coord((i - 2) * NODE_STEP, ix)), t, d);
        terrain.place(i, d[0], d[1], d[2]);
      }
      terrain.begin(NQ, spacing, from);
      for (let q = 0; q < STATE; q++) F.copyWithin(node(j, q), AT.state + q * BATCH, AT.state + q * BATCH + NQ);
    }
  }

  const across = Float64Array.from({ length: W }, (_, i) => warpCoord(coord(i - 1, ix)));
  // The lattice hands over four samples per node, starting two before the first we need.
  const pad = sparse ? 3 : 0;
  for (let j = 0; j < W; j++) {
    const t = warpCoord(coord(j - 1, iy));
    for (let i = 0; i < W; i++) {
      warpedToDir(face, across[i], t, d);
      const o = j * GRID_WIDTH + i;
      X[o] = d[0];
      Y[o] = d[1];
      Z[o] = d[2];
      terrain.place(pad + i, d[0], d[1], d[2]);
    }
    if (sparse) {
      const gy = (j - 1) / NODE_STEP + 2;
      const j1 = Math.floor(gy);
      terrain.kernel.interpolate(j1 - 1, gy - j1, Math.ceil((W + pad) / NODE_STEP));
      // Points go through in pairs, so the first needs a companion.
      const o = j * GRID_WIDTH;
      terrain.place(pad - 1, X[o], Y[o], Z[o]);
      terrain.carve(pad - 1, pad + W, spacing, from);
    } else {
      terrain.begin(W, spacing, 0);
      terrain.carve(0, W, spacing, 0);
    }
    terrain.land(pad, pad + W, spacing);
    terrain.kernel.record(pad, W, j);
    for (let o = j * GRID_WIDTH; o < j * GRID_WIDTH + W; o++) {
      if (hs[o] < minH) minH = hs[o];
      if (hs[o] > maxH) maxH = hs[o];
    }
  }

  const TW = T + 1;
  terrain.kernel.paint({ face, radius: R, spacing, width: TW });
  terrain.kernel.shrink(TW);
  const color = grid.color.slice(0, mipSize(TW));
  const data = grid.data.slice(0, mipSize(TW));

  // Mesh: a decimated copy of the sample grid plus a skirt that hides any crack
  // while neighbouring levels are still streaming in.
  const step = T / Q;
  const meshSpacing = spacing * step;
  const V = Q + 1;
  const ring = 4 * Q;
  const heights = new Float32Array(V * V);
  const position = new Float32Array((V * V + ring) * 3);
  const morph = new Float32Array((V * V + ring) * 3);
  const c = (T / 2 + 1) * GRID_WIDTH + T / 2 + 1;
  const midH = (minH + maxH) / 2;
  const center: Vec3 = [X[c] * (R + midH), Y[c] * (R + midH), Z[c] * (R + midH)];
  const trees = level === TREE_LEVEL ? plantTrees(grid, key, T, center, R, subSeed(terrain.atlas.config.seed, 'trees')) : null;
  let bound = 0;
  /** Puts row `j` of the mesh into the batch, every `every` vertices. */
  const placeRow = (j: number, every: number) => {
    for (let i = 0; i < V; i += every) {
      const o = (j * step + 1) * GRID_WIDTH + i * step + 1;
      terrain.place(i / every, X[o], Y[o], Z[o]);
    }
  };
  for (let j = 0; j < V; j++) {
    // The mesh is coarser than the texture. Detail it cannot carry would alias into
    // ragged crests, so vertices use heights filtered for their own spacing. Where
    // a vertex falls on a node, most of the work is already done.
    if (step > 1) {
      placeRow(j, 1);
      if (sparse && step % NODE_STEP === 0) {
        const hop = step / NODE_STEP;
        for (let q = 0; q < STATE; q++) {
          const o = node(j * hop + 2, q) + 2;
          for (let i = 0; i < V; i++) F[AT.state + q * BATCH + i] = F[o + i * hop];
        }
        terrain.carve(0, V, meshSpacing, from);
      } else {
        terrain.begin(V, meshSpacing, 0);
        terrain.carve(0, V, meshSpacing, 0);
      }
      terrain.land(0, V, meshSpacing);
    }
    for (let i = 0; i < V; i++) {
      const o = (j * step + 1) * GRID_WIDTH + i * step + 1;
      let h = hs[o];
      if (step > 1) {
        h = out[OUT.surface + i];
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
      const p = (j * V + i) * 3;
      heights[j * V + i] = h;
      const x = X[o] * (R + h) - center[0];
      const y = Y[o] * (R + h) - center[1];
      const z = Z[o] * (R + h) - center[2];
      position[p] = x;
      position[p + 1] = y;
      position[p + 2] = z;
      bound = Math.max(bound, x * x + y * y + z * z);
    }
  }

  if (level > 0) {
    // Heights the parent tile shows at the vertices both grids share.
    // Same steps as the parent's own vertices, so the two agree to the last bit.
    const parentSparse = level - 1 >= NODE_LEVEL && step % NODE_STEP === 0;
    const parentFrom = parentSparse ? splitOctave(spacing * 2 * NODE_STEP * NODE_WAVES) : 0;
    const even = new Float64Array(V * V * 3);
    const evenH = new Float32Array(V * V);
    for (let j = 0; j < V; j += 2) {
      const count = Q / 2 + 1;
      placeRow(j, 2);
      terrain.begin(count, parentSparse ? spacing * 2 : meshSpacing * 2, parentFrom);
      terrain.carve(0, count, meshSpacing * 2, parentFrom);
      terrain.land(0, count, meshSpacing * 2);
      for (let i = 0; i < V; i += 2) {
        const o = (j * step + 1) * GRID_WIDTH + i * step + 1;
        const h = R + out[OUT.surface + i / 2];
        evenH[j * V + i] = h - R;
        const p = (j * V + i) * 3;
        even[p] = X[o] * h - center[0];
        even[p + 1] = Y[o] * h - center[1];
        even[p + 2] = Z[o] * h - center[2];
      }
    }
    const parentSplit = new Uint8Array((Q * Q) / 4);
    chooseDiagonals(evenH, V, 2, parentSplit);
    for (let j = 0; j < V; j++) {
      for (let i = 0; i < V; i++) {
        // Odd vertices land on parent edges; odd-odd ones on whichever diagonal it drew.
        const flip = i & j & 1 ? parentSplit[(((j - 1) / 2) * Q) / 2 + (i - 1) / 2] : 0;
        const a = (j - (j & 1)) * V + (flip ? i + 1 : i - (i & 1));
        const b = (j + (j & 1)) * V + (flip ? i - 1 : i + (i & 1));
        const p = (j * V + i) * 3;
        for (let k = 0; k < 3; k++) morph[p + k] = (even[a * 3 + k] + even[b * 3 + k]) / 2 - position[p + k];
      }
    }
  }

  const drop = Math.max(6, tileSize(R, level) * 0.018);
  let sk = V * V;
  const skirt = (i: number, j: number) => {
    const p = (j * V + i) * 3;
    const o = (j * step + 1) * GRID_WIDTH + i * step + 1;
    position[sk * 3] = position[p] - X[o] * drop;
    position[sk * 3 + 1] = position[p + 1] - Y[o] * drop;
    position[sk * 3 + 2] = position[p + 2] - Z[o] * drop;
    for (let k = 0; k < 3; k++) morph[sk * 3 + k] = morph[p + k];
    sk++;
  };
  for (let i = 0; i < Q; i++) skirt(i, 0);
  for (let j = 0; j < Q; j++) skirt(Q, j);
  for (let i = Q; i > 0; i--) skirt(i, Q);
  for (let j = Q; j > 0; j--) skirt(0, j);

  const split = new Uint8Array(Q * Q);
  chooseDiagonals(heights, V, 1, split);
  const undergrowth = level === UNDERGROWTH_LEVEL
    ? plantUndergrowth(grid, { quads: Q, position, split, center }, key, T, subSeed(terrain.atlas.config.seed, 'undergrowth')) : null;
  return {
    index: buildTileIndex(Q, split), key, center, boundRadius: Math.sqrt(bound), minHeight: minH, maxHeight: maxH,
    dry: isDry(data, TW * TW, spacing), position, morph, heights, color, data, trees, undergrowth,
    bloom: level === UNDERGROWTH_LEVEL ? bloomOf(grid, T) : 0,
  };
}

/** Whether no texel lies in or beside open water: all others are marked with the same height above it. */
function isDry(data: Uint16Array, texels: number, spacing: number): boolean {
  const mark = toHalf(spacing * DRY);
  for (let k = 2; k < texels * 4; k += 4) if (data[k] !== mark) return false;
  return true;
}

/** Triangles for a tile's grid and skirt. */
function buildTileIndex(Q: number, split: Uint8Array): Uint16Array {
  const V = Q + 1;
  const ring = 4 * Q;
  const index = new Uint16Array(Q * Q * 6 + ring * 6);
  let k = 0;
  for (let j = 0; j < Q; j++) {
    for (let i = 0; i < Q; i++) {
      const a = j * V + i;
      const flip = split[j * Q + i];
      index[k++] = a;
      index[k++] = a + 1;
      index[k++] = flip ? a + V : a + V + 1;
      index[k++] = flip ? a + 1 : a;
      index[k++] = a + V + 1;
      index[k++] = a + V;
    }
  }
  const edge: number[] = [];
  for (let i = 0; i < Q; i++) edge.push(i);
  for (let j = 0; j < Q; j++) edge.push(j * V + Q);
  for (let i = Q; i > 0; i--) edge.push(Q * V + i);
  for (let j = Q; j > 0; j--) edge.push(j * V);
  for (let e = 0; e < ring; e++) {
    const a = edge[e];
    const b = edge[(e + 1) % ring];
    const sa = V * V + e;
    const sb = V * V + ((e + 1) % ring);
    index[k++] = a;
    index[k++] = sa;
    index[k++] = b;
    index[k++] = b;
    index[k++] = sa;
    index[k++] = sb;
  }
  return index;
}

/** Texture coordinates shared by every tile with the same mesh resolution. */
export function buildTileUv(Q: number): Float32Array {
  const V = Q + 1;
  const uv = new Float32Array((V * V + 4 * Q) * 2);
  let k = 0;
  const put = (i: number, j: number) => {
    uv[k++] = i / Q;
    uv[k++] = j / Q;
  };
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) put(i, j);
  for (let i = 0; i < Q; i++) put(i, 0);
  for (let j = 0; j < Q; j++) put(Q, j);
  for (let i = Q; i > 0; i--) put(i, Q);
  for (let j = Q; j > 0; j--) put(0, j);
  return uv;
}
