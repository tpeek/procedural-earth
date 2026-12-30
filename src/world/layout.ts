/** Where everything lies in a kernel's memory: one block that `octaves.ts`, `ground.ts` and
 *  `texels.ts` work in, and their WebAssembly ports alike.
 *
 *  In order: a batch of points, constants for the current sample spacing, the sparse lattice,
 *  the grid of samples that textures are painted from, and the atlas. Values are stored field
 *  by field (all x, then all y…). */
import { GRID } from './texels';

/** Points handled at once: a row of the widest tile, its border, and padding to fours. */
export const BATCH = 136;

/** Smooth intermediate values per point; each entry is where that field starts. */
export const STATE = 24;
export const S = {
  /** Offset to the point's macro coordinates. Until `character`: those coordinates. */
  dx: 0, dy: BATCH, dz: 2 * BATCH,
  h: 3 * BATCH, gx: 4 * BATCH, gy: 5 * BATCH, gz: 6 * BATCH, temperature: 7 * BATCH, precipitation: 8 * BATCH,
  /** Height above the lake's level up to which the ground is salty, metres. */
  salt: 9 * BATCH,
  m: 10 * BATCH,
  /** Until `character`: the raw noise it is made from. */
  rugged: 11 * BATCH,
  low: 12 * BATCH, lakeCover: 13 * BATCH, lava: 14 * BATCH, ah: 15 * BATCH, am: 16 * BATCH, weight: 17 * BATCH,
  mid: 18 * BATCH, high: 19 * BATCH, cut: 20 * BATCH, vale: 21 * BATCH,
  /** Until `character`: how steep the flank of a volcano is here. */
  bold: 22 * BATCH,
  /** 1 on plains and low hills, 0 in mountains and along shores. */
  calm: 23 * BATCH,
} as const;

/** The atlas cell a point lies in, and how far across it. */
export const CELL = { cell: 0, u: BATCH, v: 2 * BATCH, size: 3 * BATCH } as const;

/** What `land` finds for each point, besides what the state already holds. */
export const OUT = {
  /** Visible surface: water where wet, ground elsewhere. */
  surface: 0,
  height: BATCH, waterLevel: 2 * BATCH,
  /** 1 or 0. */
  wet: 3 * BATCH,
  riparian: 4 * BATCH, riverCover: 5 * BATCH, dunes: 6 * BATCH,
  salt: 7 * BATCH,
  /** Bare sand or gravel beside a river, or white water on it. */
  strand: 8 * BATCH, size: 9 * BATCH,
} as const;

export const DETAIL_OCTAVES = 16;
export const WARP_OCTAVES = 8;

/** One entry of the plan per octave, in doubles. The first two hold integers. */
export const STEP = {
  flags: 0, seed: 1, gullySeed: 2,
  matrix: 2, w: 11, ridged: 12, roll: 13, pull: 14, grad: 15, keepR: 16, keep: 17, keepN: 18, mid: 19, high: 20, fade: 21,
  cell: 22, soft: 23, boldA: 24, boldB: 25, stray: 26, gather: 27, depth: 28, vale: 29, steer: 30,
  /** How much slower hills and mountains fade on calm ground. */
  mixHills: 31, mixPeaks: 32,
  size: 33,
} as const;
/** Which parts of an octave to run. */
export const FLAG = { noise: 1, gradient: 2, gullies: 4 } as const;
/** One entry per warp octave, in doubles. The first holds the seed. */
export const WARP = { seed: 0, freq: 1, x: 2, y: 3, z: 4, strain: 5, low: 6, size: 7 } as const;

/** Constants of `land`, in doubles. */
export const LAND = {
  radius: 0, spacing: 1,
  /** Strength of rock benches, and of beaches and cliffs, at this spacing. */
  bench: 2, coast: 3,
  size: 4,
} as const;
export const DUNES = 3;
/** One entry per scale of dunes and of meanders. The first slot holds the seed. */
export const DUNE = { seed: 0, freq: 1, lambda: 2, amp: 3, bend: 4, size: 5 } as const;
export const MEANDERS = 2;
export const MEANDER = { seed: 0, freq: 1, lambda: 2, size: 3 } as const;

/** Nodes in a row of the sparse lattice, at most; even. */
export const NODE_ROW = 38;
export const NODE_ROWS = 37;
/** Samples per node. */
export const NODE_STEP = 4;

const state = 3 * BATCH;
const cells = state + STATE * BATCH;
const out = cells + CELL.size;
const plan = out + OUT.size;
const warp = plan + (DETAIL_OCTAVES + 1) * STEP.size;
const land = warp + (WARP_OCTAVES + 1) * WARP.size;
const dunes = land + LAND.size;
const meanders = dunes + DUNES * DUNE.size;
const planEnd = meanders + MEANDERS * MEANDER.size;
const columns = planEnd + (planEnd & 1);
const nodes = columns + STATE * NODE_ROW;
/** Where each block starts, in doubles. */
export const AT = {
  /** Unit directions: x, y, z. */
  dir: 0,
  state, cells, out,
  /** Constants for one sample spacing, up to `planEnd`. */
  plan,
  /** Warp octaves, then one more entry for the regional noise. */
  warp,
  land, dunes, meanders, planEnd,
  /** One row of the lattice, already interpolated between rows. */
  columns,
  /** The lattice: row, then field, then node. */
  nodes,
  size: nodes + NODE_ROWS * STATE * NODE_ROW,
} as const;

/** In bytes from here on: the grid of samples, then the atlas, whose size depends on the world. */
export const GRID_START = AT.size * 8;
export const ATLAS_START = GRID_START + GRID.bytes;
