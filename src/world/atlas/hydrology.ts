/** Drainage: depression filling, flow routing, stream-power erosion, lakes. */
import { fbm } from '../noise';
import { NO_LAKE } from './format';
import type { CubeGrid } from './grid';

export interface Drainage {
  /** Downstream vertex, or -1 for ocean and for lakes without an outlet. */
  receiver: Int32Array;
  /** Land vertices ordered from outlets to headwaters. */
  order: Int32Array;
  orderCount: number;
  /** Elevation after filling every closed depression to its spill level. */
  filled: Float32Array;
}

/** Marks sea: below-zero regions big enough to be an ocean or an inland sea. */
export function findOcean(grid: CubeGrid, z: Float32Array, minCells: number): Uint8Array {
  const ocean = new Uint8Array(grid.count);
  const seen = new Uint8Array(grid.count);
  const stack: number[] = [];
  for (let c = 0; c < grid.count; c++) {
    if (seen[c] || z[c] >= 0) continue;
    const region = [c];
    seen[c] = 1;
    stack.push(c);
    while (stack.length) {
      const a = stack.pop()!;
      for (let k = 0; k < 8; k++) {
        const b = grid.nbr[a * 8 + k];
        if (b < 0) break;
        if (!seen[b] && z[b] < 0) {
          seen[b] = 1;
          region.push(b);
          stack.push(b);
        }
      }
    }
    if (region.length >= minCells) for (const r of region) ocean[r] = 1;
  }
  return ocean;
}

/** Priority-flood (Barnes et al. 2014) growing inland from the coast, and out from lakes without
 *  an outlet, where `ends` holds their level. */
export function computeDrainage(grid: CubeGrid, z: Float32Array, ocean: Uint8Array, ends?: Float32Array): Drainage {
  const n = grid.count;
  const receiver = new Int32Array(n).fill(-1);
  const filled = Float32Array.from(z);
  const order = new Int32Array(n);
  let orderCount = 0;
  const done = new Uint8Array(n);

  // Binary heap over (key, id); ties break on id so routing is fully deterministic.
  const keys = new Float32Array(n + 1);
  const heap = new Int32Array(n + 1);
  let size = 0;
  const less = (ka: number, a: number, kb: number, b: number) => ka < kb || (ka === kb && a < b);
  const push = (key: number, id: number) => {
    let i = size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(key, id, keys[p], heap[p])) break;
      keys[i] = keys[p];
      heap[i] = heap[p];
      i = p;
    }
    keys[i] = key;
    heap[i] = id;
  };
  const pop = (): number => {
    const top = heap[0];
    const key = keys[--size];
    const id = heap[size];
    let i = 0;
    for (;;) {
      let l = i * 2 + 1;
      if (l >= size) break;
      if (l + 1 < size && less(keys[l + 1], heap[l + 1], keys[l], heap[l])) l++;
      if (!less(keys[l], heap[l], key, id)) break;
      keys[i] = keys[l];
      heap[i] = heap[l];
      i = l;
    }
    keys[i] = key;
    heap[i] = id;
    return top;
  };

  const isEnd = (c: number) => ends !== undefined && ends[c] !== NO_LAKE;
  for (let c = 0; c < n; c++) {
    if (isEnd(c)) {
      done[c] = 1;
      filled[c] = ends![c];
      push(filled[c], c);
    }
    if (!ocean[c]) continue;
    done[c] = 1;
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      if (!ocean[b]) {
        push(Math.min(0, z[c]), c);
        break;
      }
    }
  }
  while (size > 0) {
    const c = pop();
    const isOcean = ocean[c] === 1;
    const level = isOcean ? 0 : filled[c];
    if (!isOcean) {
      order[orderCount++] = c;
      // Prefer the steepest already-settled neighbour over the flood parent.
      let best = 0;
      let br = receiver[c];
      for (let k = 0; k < 8 && !isEnd(c); k++) {
        const b = grid.nbr[c * 8 + k];
        if (b < 0) break;
        const zb = ocean[b] ? 0 : filled[b];
        if (!done[b] || zb >= filled[c]) continue;
        const s = (filled[c] - zb) / grid.dist(c, b);
        if (s > best) {
          best = s;
          br = b;
        }
      }
      receiver[c] = br;
    }
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      if (done[b]) continue;
      done[b] = 1;
      receiver[b] = c;
      filled[b] = Math.max(z[b], level + 0.02);
      push(filled[b], b);
    }
  }
  return { receiver, order, orderCount, filled };
}

/** Sums `source` down the drainage tree. */
export function accumulate(grid: CubeGrid, d: Drainage, source: Float32Array): Float32Array {
  const q = new Float32Array(grid.count);
  for (let i = d.orderCount - 1; i >= 0; i--) {
    const c = d.order[i];
    q[c] += source[c];
    const r = d.receiver[c];
    if (r >= 0) q[r] += q[c];
  }
  return q;
}

/** Implicit stream-power erosion (Braun & Willett 2013, n = 1) with uplift and
 *  hillslope diffusion. Carves trunk valleys and dendritic divides into the relief. */
export function erode(
  grid: CubeGrid, z: Float32Array, uplift: Float32Array, steps: number, erodibility: Float32Array,
): void {
  const ones = new Float32Array(grid.count).fill(1);
  const lap = new Float32Array(grid.count);
  const ref = Math.sqrt((4 * Math.PI) / grid.count);
  let ocean = findOcean(grid, z, 60);
  for (let s = 0; s < steps; s++) {
    if (s % 4 === 0) ocean = findOcean(grid, z, 60);
    const d = computeDrainage(grid, z, ocean);
    const area = accumulate(grid, d, ones);
    for (let i = 0; i < d.orderCount; i++) {
      const c = d.order[i];
      const r = d.receiver[c];
      const base = r < 0 ? 0 : ocean[r] ? 0 : z[r];
      const f = (erodibility[c] * Math.sqrt(area[c]) * ref) / grid.dist(c, r);
      const lifted = z[c] + uplift[c] / steps;
      z[c] = base > lifted ? lifted + 0.35 * (base - lifted) : (lifted + f * base) / (1 + f);
    }
    for (let c = 0; c < grid.count; c++) {
      if (ocean[c]) continue;
      let m = 0;
      let w = 0;
      for (let k = 0; k < 8; k++) {
        const b = grid.nbr[c * 8 + k];
        if (b < 0) break;
        if (ocean[b]) continue;
        m += z[b];
        w++;
      }
      lap[c] = w ? m / w - z[c] : 0;
    }
    for (let c = 0; c < grid.count; c++) if (!ocean[c]) z[c] += 0.045 * lap[c];
  }
}

/** Finds the rivers, lets them fill lakes, and lays them out again over the finished ground, so
 *  that they lead into those lakes and out of them. `level` is the water level at every vertex in
 *  or beside a lake, `salt` how many metres above it the ground is salty. `loss` is what a vertex
 *  of open water loses to the air beyond what rain returns, in the units of `runoff`. */
export function routeWater(grid: CubeGrid, z: Float32Array, ocean: Uint8Array, runoff: Float32Array, loss: Float32Array, seed: number) {
  const bare = computeDrainage(grid, z, ocean);
  const { level, salt, ends, open } = fillLakes(grid, z, ocean, bare, accumulate(grid, bare, runoff), loss, seed);
  const drain = computeDrainage(grid, z, ocean, ends);
  const flow = accumulate(grid, drain, runoff);
  for (const { at, lost } of open) take(flow, drain, at, lost);
  return { level, salt, drain, flow };
}

/** Takes water out of a river, from `at` down to its mouth. */
function take(flow: Float32Array, d: Drainage, at: number, amount: number): void {
  for (let c = at; c >= 0; c = d.receiver[c]) flow[c] = Math.max(0, flow[c] - amount);
}

/** Height above a salt lake up to which its dry bed is salty, metres. */
export const SALT_RISE = 12;

/** Puts lakes into depressions that rivers can keep full, and shapes the ground in `z` to match.
 *
 *  Rivers of this coarse grid run in straight lines and right angles. They say how large a lake
 *  is, but must not say where it ends. Water rises from the deepest place on a river until the
 *  lake is large enough, so that every shore is a contour line.
 *
 *  In dry country the air may take all of the water before that. Then the lake stays small and
 *  nothing leaves it: rivers end there (`ends` holds its level), and the bed around it, which a
 *  wetter past had filled, lies dry as a salt flat. Lakes with an outlet are listed in `open`,
 *  with what they lose. */
function fillLakes(
  grid: CubeGrid, z: Float32Array, ocean: Uint8Array, d: Drainage, flow: Float32Array, loss: Float32Array, seed: number,
) {
  const n = grid.count;
  const level = new Float32Array(n).fill(NO_LAKE);
  const ends = new Float32Array(n).fill(NO_LAKE);
  const salt = new Float32Array(n);
  const open: { at: number; lost: number }[] = [];
  const fed = (c: number) => !ocean[c] && d.filled[c] - z[c] > 9 && flow[c] > 60;
  const around = (c: number, visit: (b: number) => void) => {
    for (let k = 0; k < 8 && grid.nbr[c * 8 + k] >= 0; k++) visit(grid.nbr[c * 8 + k]);
  };
  // Valleys one vertex wide would give lakes straight arms, and flat ground square corners.
  const ground = Float32Array.from(z);
  grid.smooth(ground, 2, 0.5);
  for (let c = 0; c < n; c++) ground[c] += 20 * fbm(grid.pos[c * 3], grid.pos[c * 3 + 1], grid.pos[c * 3 + 2], 45, 3, 0.55, seed);

  // A basin is all connected ground below the level at which it spills over.
  const basinOf = new Int32Array(n).fill(-1);
  const basins: { cells: number[]; exits: number[] }[] = [];
  for (let s = 0; s < n; s++) {
    if (basinOf[s] >= 0 || !fed(s)) continue;
    const cells = [s];
    basinOf[s] = basins.length;
    for (const a of cells) {
      around(a, (b) => {
        if (basinOf[b] >= 0 || ocean[b] || d.filled[b] <= z[b] || Math.abs(d.filled[b] - d.filled[a]) > 0.5) return;
        basinOf[b] = basins.length;
        cells.push(b);
      });
    }
    basins.push({ cells, exits: cells.filter((c) => d.receiver[c] < 0 || basinOf[d.receiver[c]] !== basins.length) });
  }
  // Upstream ones first, because what they lose never reaches the others.
  const rank = new Int32Array(n);
  for (let i = 0; i < d.orderCount; i++) rank[d.order[i]] = i;
  const sequence = Array.from(basins.keys()).sort((a, b) => rank[basins[b].exits[0]] - rank[basins[a].exits[0]]);

  const [BAND, SHORE, LAKE, FLAT, OUTLET] = [1, 2, 3, 4, 5];
  const mark = new Uint8Array(n);
  for (const id of sequence) {
    const { cells, exits } = basins[id];
    // The more river there is, the larger the lake: as large as a band of two vertices on
    // either side.
    const band = cells.filter(fed);
    if (!band.length) continue;
    let deepest = band[0];
    for (const c of band) {
      mark[c] = BAND;
      if (ground[c] < ground[deepest]) deepest = c;
    }
    for (let step = 0, from = 0; step < 2; step++) {
      const to = band.length;
      for (; from < to; from++) {
        around(band[from], (b) => {
          if (basinOf[b] !== id || mark[b]) return;
          mark[b] = BAND;
          band.push(b);
        });
      }
    }
    // Water rises, always over the lowest ground beside it, and leaves the shallow rim dry.
    const inflow = exits.reduce((sum, c) => sum + flow[c], 0);
    const lose = (share: number) => exits.forEach((c) => take(flow, d, c, flow[c] * share));
    let size = 0;
    let lost = 0;
    let top = ground[deepest];
    /** The height at which the air takes as much as the rivers bring. */
    let balance = Infinity;
    const shore = [deepest];
    mark[deepest] = SHORE;
    /** How many vertices water and salt may cover. */
    let limit = band.length;
    while (shore.length && size < limit) {
      let next = 0;
      for (let i = 1; i < shore.length; i++) {
        const [a, b] = [shore[i], shore[next]];
        if (ground[a] < ground[b] || (ground[a] === ground[b] && a < b)) next = i;
      }
      const c = shore[next];
      if (size && ground[c] > d.filled[c] - 3) break;
      if (size && balance === Infinity && lost + loss[c] > inflow) {
        balance = top;
        // A rim of one vertex or so. Whole beds would be white deserts of a size unknown on Earth.
        limit = Math.min(limit, size + 10 + 4 * Math.sqrt(size));
      }
      shore[next] = shore[shore.length - 1];
      shore.pop();
      if (balance === Infinity) {
        mark[c] = LAKE;
        lost += loss[c];
      } else mark[c] = FLAT;
      size++;
      top = Math.max(top, ground[c]);
      around(c, (b) => {
        if (basinOf[b] !== id || mark[b] > BAND) return;
        mark[b] = SHORE;
        shore.push(b);
      });
    }
    // The floor drops away from the shore far enough that hills do not fill the lake.
    const floor = (c: number, edge: number) => {
      const depth = Math.max(c === deepest ? 20 : 0, edge - ground[c]);
      return 2 + depth + (60 * depth * depth) / (depth * depth + 144);
    };
    if (balance < Infinity) {
      const water = Math.max(2, balance);
      const bed = (c: number) => water + 3 + Math.min(5, 0.1 * Math.max(0, ground[c] - balance));
      for (const c of cells) {
        if (mark[c] === LAKE) {
          z[c] = water - floor(c, balance);
          ends[c] = water;
        } else if (mark[c] === FLAT) z[c] = bed(c);
        else {
          z[c] = Math.max(z[c], water + 14);
          continue;
        }
        level[c] = water;
        salt[c] = SALT_RISE;
      }
      lose(1);
      continue;
    }
    if (!shore.length) top = d.filled[deepest];
    // The way out stays open, so that a river can leave the lake.
    for (let c = d.receiver[deepest]; c >= 0 && basinOf[c] === id && d.filled[c] > z[c]; c = d.receiver[c]) {
      if (mark[c] !== LAKE) mark[c] = OUTLET;
    }
    // The contour becomes the shore at the level of the rivers, and dry parts of the basin rise
    // above it.
    for (const c of cells) {
      if (mark[c] === LAKE) {
        level[c] = d.filled[c];
        z[c] = d.filled[c] - floor(c, top);
      } else if (mark[c] === OUTLET) z[c] = d.filled[c];
      else z[c] = d.filled[c] + 3 + Math.min(40, Math.max(0, ground[c] - top));
    }
    open.push({ at: deepest, lost });
    lose(Math.min(1, lost / inflow));
  }
  // Vertices beside a lake know its level too, for the ground between them. Those beside a salt
  // flat do not, or hollows between their hills would fill.
  const lakes = Float32Array.from(level);
  for (let c = 0; c < n; c++) {
    if (lakes[c] !== NO_LAKE || ocean[c]) continue;
    around(c, (b) => { if (mark[b] !== FLAT) level[c] = Math.max(level[c], lakes[b]); });
  }
  return { level, salt, ends, open };
}
