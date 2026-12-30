/** Lets rivers find their level in the ground they really cross.
 *
 *  The atlas knows the height of the land every 40 km. Mountain detail between its vertices
 *  moves the ground by more than a kilometre either way, and a river that ignored it would run
 *  along the top of a wall in one place and at the bottom of a shaft in the next. */
import { hypot } from '../../core/exact';
import { normalize, type Vec3 } from '../../core/math';
import { BATCH, OUT } from '../layout';
import type { Terrain } from '../terrain';
import { KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE } from './format';
import type { Drainage } from './hydrology';

/** Spacing at which the ground along a river is looked at, metres: ridges and valleys count,
 *  gullies do not. */
const LOOK = 1500;
/** Where the land is flatter than this (see `CH.mountain`), the atlas level is good enough. */
const FLAT = 0.04;
/** Dips of the ground up to this deep are filled rather than followed, metres. */
const FILL = 40;
/** Least fall from one vertex to the next, metres. */
const FALL = 0.7;
/** Flat land lower than this may be cut by inlets of the sea that the atlas does not know. */
const COASTAL = 160;
/** Ground this far below the sea counts as an inlet, metres. */
const INLET = -4;
/** Inlets are looked for at this many places between two knots, at this spacing, metres. */
const PLACES = 7;
const CLOSE = 400;
/** Between two knots on ground higher than this there are none, metres. */
const HIGH = 1000;
/** Rivers no higher than this above other water may run through it, metres. */
const ABOVE = 5;
/** Between two knots, dips of the ground up to this deep are filled rather than followed, metres. */
const GAP = 100;
/** Rivers that come down to other water fall no steeper than this on the way, metres per metre. */
const STEEPEST = 0.15;
/** Toward its edge the level of a lake can be given this much too low, metres (see `land`). */
const EDGE = 40;

/** The rivers' axes, the vertex of each reach, the reach of each vertex, and the vertex upstream
 *  from which most of its water comes. */
export interface Traced {
  rivers: Float32Array;
  list: number[];
  reachOf: Int32Array;
  mainUp: Int32Array;
}

/** Height of the ground at a place given in the atlas's coordinates. Ask for one place after the
 *  other along a line, and say when a new line begins. */
export type Walk = (place: Vec3, anew: boolean) => number;

/** `terrain` is the ground without its rivers. */
export function walkGround(terrain: Terrain): Walk {
  // From macro coordinates back to the ground: neighbours are displaced almost alike.
  let off: Vec3 = [0, 0, 0];
  return (target, anew) => {
    if (anew) off = [0, 0, 0];
    let p: Vec3 = [target[0] - off[0], target[1] - off[1], target[2] - off[2]];
    for (let k = anew ? 6 : 2; k > 0; k--) {
      const w = terrain.warp(p[0], p[1], p[2]);
      p = normalize([p[0] + 0.8 * (target[0] - w[0]), p[1] + 0.8 * (target[1] - w[1]), p[2] + 0.8 * (target[2] - w[2])]);
    }
    off = [target[0] - p[0], target[1] - p[1], target[2] - p[2]];
    return terrain.evaluate(p[0], p[1], p[2], LOOK).height;
  };
}

/** What the rivers cross, by knot. */
export interface Ground {
  /** Height of the ground, or of the water on it. Infinity where nobody looked because it does
   *  not matter. */
  height: Float32Array;
  /** From the ground to the place in the atlas's coordinates, three numbers each. */
  shift: Float64Array;
}

/** Looks at the ground at every knot. `lowest` is the least along each reach, or Infinity.
 *  `volcano` holds two numbers for each vertex, the first of them negative where there is none. */
export function groundAlong(terrain: Terrain, { rivers, list, reachOf, mainUp }: Traced, mountain: Float32Array, volcano: Int16Array, filled: Float32Array, lake: Float32Array) {
  const N = RIVER_POINTS;
  const lowest = new Float32Array(list.length).fill(Infinity);
  const height = new Float32Array(list.length * N).fill(Infinity);
  const shift = new Float64Array(list.length * N * 3);
  const place = new Float64Array(N * 3);
  const { f64: F, out } = terrain.kernel;
  list.forEach((c, id) => {
    const flat = mountain[c] < FLAT && volcano[c * 2] < 0;
    if (flat && filled[c] > COASTAL && lake[c] === NO_LAKE) return;
    for (let s = 0; s < N; s++) {
      const o = id * RIVER_STRIDE + s * KNOT.size;
      for (let k = 0; k < 3; k++) place[s * 3 + k] = rivers[o + k];
      terrain.place(s, rivers[o], rivers[o + 1], rivers[o + 2]);
    }
    terrain.approach(place, N, 6);
    for (let s = 0; s < N; s++) {
      for (let k = 0; k < 3; k++) shift[(id * N + s) * 3 + k] = place[s * 3 + k] - F[k * BATCH + s];
    }
    terrain.sample(N, LOOK);
    for (let s = 0; s < N; s++) {
      const h = out[OUT.height + s];
      height[id * N + s] = out[OUT.surface + s];
      if (h < INLET) {
        lowest[id] = -FILL;
        // The first half of a reach takes its level from the one above as well.
        if (s < N / 2 && mainUp[c] >= 0) lowest[reachOf[mainUp[c]]] = -FILL;
      } else if (!flat) lowest[id] = Math.min(lowest[id], h);
    }
  });
  return { lowest, ground: { height, shift } };
}

/** Water level of every river vertex: as low as the ground asks for, never rising downstream,
 *  and never below the lake or sea that the river feeds. `held` is the level of the next lake on
 *  the way, or 0, and `stands` tells which vertices lie in a lake rather than beside one. */
export function settle(drain: Drainage, lake: Float32Array, ocean: Uint8Array, reachOf: Int32Array, lowest: Float32Array) {
  const { order, orderCount, receiver, filled } = drain;
  const level = new Float32Array(filled.length);
  const floor = new Float32Array(filled.length);
  const held = new Float32Array(filled.length);
  const stands = new Uint8Array(filled.length);
  // The order runs from outlets to headwaters.
  for (let i = 0; i < orderCount; i++) {
    const c = order[i];
    const r = receiver[c];
    const top = Math.max(0.5, filled[c]);
    level[c] = top;
    // Beside a lake: a river on its way in may come down to it early, one on its way out keeps
    // its level, so that the shore holds.
    const beside = lake[c] !== NO_LAKE ? filled[c] - lake[c] : Infinity;
    stands[c] = Math.abs(beside) < 1 ? 1 : 0;
    floor[c] = beside < 1 || r < 0 ? top : Math.min(top, (ocean[r] ? 0 : floor[r]) + FALL);
    held[c] = stands[c] || r < 0 ? top : ocean[r] ? 0 : held[r];
  }
  for (let i = orderCount - 1; i >= 0; i--) {
    const c = order[i];
    const id = reachOf[c];
    if (id < 0) continue;
    level[c] = Math.max(floor[c], Math.min(level[c], lowest[id] + FILL));
    const r = receiver[c];
    if (r >= 0 && !ocean[r]) level[r] = Math.min(level[r], Math.max(floor[r], level[c]));
  }
  return { level, held, stands };
}

/** What `descend` needs to know, all by vertex except `ground`. */
export interface Course extends Traced {
  receiver: Int32Array;
  ocean: Uint8Array;
  lake: Float32Array;
  held: Float32Array;
  stands: Uint8Array;
  ground: Ground;
}

/** Brings the levels at the knots of the rivers down to the ground and the water they cross.
 *
 *  Levels at the vertices are 40 km apart. Between them a river could still pass hundreds of
 *  metres above an inlet or a lake, on a dam. Going down each river, no knot may lie higher than
 *  the one before, than the ground, or than other water between it and its neighbours.
 *
 *  Where a lake further on lies above such water, the river cannot get there. It ends in that
 *  water instead, and from there on the lake drains back toward it: its level comes down against
 *  the course of the river. */
export function descend({ rivers, list, reachOf, mainUp, receiver, ocean, lake, held, stands, ground }: Course, terrain: Terrain): void {
  const N = RIVER_POINTS;
  const count = list.length * N;
  /** The knots on either side of a vertex. Side rivers join between them. */
  const [LEFT, RIGHT] = [N / 2 - 1, N / 2];
  const middle = (v: Float32Array, id: number) => (v[id * N + LEFT] + v[id * N + RIGHT]) / 2;
  const levelAt = (id: number, s: number) => id * RIVER_STRIDE + s * KNOT.size + KNOT.level;
  /** The reach that a river goes on in, or -1 where it ends. */
  const next = (c: number) => (receiver[c] < 0 || ocean[receiver[c]] ? -1 : reachOf[receiver[c]]);
  const byLake = (c: number) => c >= 0 && lake[c] !== NO_LAKE;

  /** Level of other water that the river meets at a knot or beside it. */
  const water = new Float32Array(count).fill(Infinity);
  /** Level that a dip of the ground beside a knot asks for. */
  const dip = new Float32Array(count).fill(Infinity);
  const place = new Float64Array(PLACES * 3);
  const { out } = terrain.kernel;
  /** Looks for other water between a knot and the next. `next` is the level of the next lake on
   *  the way, `from` and `to` are those of the river at the two knots. */
  const search = (id: number, s: number, next: number, from: number, to: number) => {
    const k = id * N + s;
    const o = id * RIVER_STRIDE + s * KNOT.size;
    for (let i = 0; i < PLACES; i++) {
      const t = (i + 0.5) / PLACES;
      const p = between(rivers, o, t);
      const start = (q: number) => p[q] - ground.shift[k * 3 + q] * (1 - t) - ground.shift[k * 3 + 3 + q] * t;
      place.set(p, i * 3);
      terrain.place(i, start(0), start(1), start(2));
    }
    terrain.approach(place, PLACES, 3);
    terrain.sample(PLACES, CLOSE);
    for (let i = 0; i < PLACES; i++) {
      const at = from + ((to - from) * (i + 0.5)) / PLACES;
      if (!out[OUT.wet + i]) {
        const z = Math.max(out[OUT.height + i], next);
        if (at < z + GAP) continue;
        dip[k] = Math.min(dip[k], z + FILL);
        dip[k + 1] = Math.min(dip[k + 1], z + FILL);
        continue;
      }
      // The river's own lake, or another?
      const found = out[OUT.waterLevel + i];
      const z = found > 1 && found > next - EDGE ? Math.max(found, next) : found;
      if (at < z + ABOVE) continue;
      water[k] = Math.min(water[k], z + FALL);
      water[k + 1] = Math.min(water[k + 1], z + FALL);
    }
  };

  /** Levels going down each river, from its source. */
  const down = new Float32Array(count);
  /** Level of the lowest side river that joins each reach. */
  const joined = new Float32Array(list.length).fill(Infinity);
  // The list runs from outlets to headwaters.
  for (let id = list.length - 1; id >= 0; id--) {
    const c = list[id];
    const u = mainUp[c];
    const r = receiver[c];
    const lakes = byLake(u) || byLake(c) || byLake(r);
    let z = u < 0 ? Infinity : down[reachOf[u] * N + N - 1];
    let empty = stands[c] === 1;
    for (let s = 0; s < N; s++) {
      const k = id * N + s;
      const was = rivers[levelAt(id, s)];
      const least = s < RIGHT || r < 0 ? held[c] : ocean[r] ? 0 : held[r];
      z = Math.min(z, was, Math.max(ground.height[k] + FILL, least, FALL));
      // Even a river that has come down to the sea may be lifted again by a lake.
      const from = Math.max(z, least);
      if (s < N - 1 && from > ABOVE) {
        const low = Math.min(ground.height[k], ground.height[k + 1]);
        if (low < HIGH || (lakes && low < Infinity)) search(id, s, least, from, Math.max(Math.min(z, rivers[levelAt(id, s + 1)]), least));
      }
      z = Math.min(z, water[k], dip[k]);
      if (s === LEFT || s === RIGHT) z = Math.min(z, joined[id]);
      if (empty && s >= LEFT && water[k] === Infinity) {
        z = Math.max(z, Math.min(was, held[c]));
        empty = s < RIGHT;
      }
      down[k] = z;
    }
    const on = next(c);
    if (on < 0) continue;
    if (mainUp[r] === c) {
      water[on * N] = Math.min(water[on * N], water[id * N + N - 1]);
      dip[on * N] = Math.min(dip[on * N], dip[id * N + N - 1]);
    } else joined[on] = Math.min(joined[on], z);
  }

  /** Levels going back up, from the sea and from every lake. */
  const back = new Float32Array(count);
  list.forEach((c, id) => {
    const on = next(c);
    let z = on < 0 ? rivers[levelAt(id, N - 1)] : mainUp[receiver[c]] === c ? back[on * N] : middle(back, on);
    let empty = stands[c] === 1;
    for (let s = N - 1; s >= 0; s--) {
      const k = id * N + s;
      z = Math.min(z, ground.height[k] + FILL, water[k], dip[k]);
      if (empty && s <= RIGHT && water[k] === Infinity) {
        z = Math.max(z, Math.min(rivers[levelAt(id, s)], held[c]));
        empty = s > LEFT;
      }
      back[k] = z;
    }
  });

  for (let k = 0; k < count; k++) down[k] = Math.max(down[k], back[k]);
  list.forEach((c, id) => {
    // Rivers that meet agree on their level there.
    const on = next(c);
    if (on >= 0) down[id * N + N - 1] = mainUp[receiver[c]] === c ? down[on * N] : middle(down, on);
    for (let s = N - 1; s > 0; s--) {
      const k = id * N + s;
      const o = id * RIVER_STRIDE + s * KNOT.size;
      const far = hypot(rivers[o] - rivers[o - KNOT.size], rivers[o + 1] - rivers[o + 1 - KNOT.size], rivers[o + 2] - rivers[o + 2 - KNOT.size]) * terrain.radius;
      if (!stands[c] || s > RIGHT + 1 || s <= LEFT) down[k - 1] = Math.min(down[k - 1], down[k] + STEEPEST * far);
    }
    for (let s = 0; s < N; s++) rivers[levelAt(id, s)] = down[id * N + s];
  });
}

/** A place on the axis of a river, a share `t` of the way from the knot at `o` to the next. */
function between(rivers: Float32Array, o: number, t: number): Vec3 {
  const e = o + KNOT.size;
  const far = hypot(rivers[e] - rivers[o], rivers[e + 1] - rivers[o + 1], rivers[e + 2] - rivers[o + 2]);
  const g0 = t * (1 - t) * (1 - t) * far;
  const g1 = t * t * (1 - t) * far;
  const g = t * t * (3 - 2 * t);
  const at = (k: number) => rivers[o + k] + (rivers[e + k] - rivers[o + k]) * g + g0 * rivers[o + KNOT.tx + k] - g1 * rivers[e + KNOT.tx + k];
  return normalize([at(0), at(1), at(2)]);
}
