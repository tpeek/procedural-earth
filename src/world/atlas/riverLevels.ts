/** Lets rivers find their level in the ground they really cross.
 *
 *  The atlas knows the height of the land every 40 km. Mountain detail between its vertices
 *  moves the ground by more than a kilometre either way, and a river that ignored it would run
 *  along the top of a wall in one place and at the bottom of a shaft in the next. */
import { normalize, type Vec3 } from '../../core/math';
import { Terrain } from '../terrain';
import { KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas } from './format';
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

/** The rivers' axes, the vertex of each reach, the reach of each vertex, and the vertex upstream
 *  from which most of its water comes. */
export interface Traced {
  rivers: Float32Array;
  list: number[];
  reachOf: Int32Array;
  mainUp: Int32Array;
}

/** Looks up the height of the ground at places given in the atlas's coordinates, one after the
 *  other along a line. Say when a new line begins. */
export type Walk = (place: Vec3, anew: boolean) => number;

/** `dry` is the atlas without its rivers. */
export function walkGround(dry: Atlas): Walk {
  const terrain = new Terrain(dry);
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

/** Lowest ground along each reach, or Infinity where nobody looked or it does not matter. `above`
 *  is the vertex that each one's river comes from. */
export function groundAlong(walk: Walk, { rivers, list: reaches, reachOf, mainUp: above }: Traced, mountain: Float32Array, height: Float32Array): Float32Array {
  const lowest = new Float32Array(reaches.length).fill(Infinity);
  reaches.forEach((c, id) => {
    const flat = mountain[c] < FLAT;
    if (flat && height[c] > COASTAL) return;
    for (let s = 0; s < RIVER_POINTS; s++) {
      const o = id * RIVER_STRIDE + s * KNOT.size;
      const h = walk([rivers[o], rivers[o + 1], rivers[o + 2]], s === 0);
      if (h < INLET) {
        lowest[id] = -FILL;
        // The first half of a reach takes its level from the one above as well.
        if (s < RIVER_POINTS / 2 && above[c] >= 0) lowest[reachOf[above[c]]] = -FILL;
      } else if (!flat) lowest[id] = Math.min(lowest[id], h);
    }
  });
  return lowest;
}

/** Water level of every river vertex: as low as the ground asks for, never rising downstream,
 *  and never below the lake or sea that the river feeds. */
export function settle(drain: Drainage, lake: Float32Array, ocean: Uint8Array, reachOf: Int32Array, lowest: Float32Array): Float32Array {
  const { order, orderCount, receiver, filled } = drain;
  const level = new Float32Array(filled.length);
  const floor = new Float32Array(filled.length);
  // The order runs from outlets to headwaters.
  for (let i = 0; i < orderCount; i++) {
    const c = order[i];
    const r = receiver[c];
    const top = Math.max(0.5, filled[c]);
    level[c] = top;
    if (lake[c] !== NO_LAKE || r < 0) floor[c] = top;
    else floor[c] = Math.min(top, (ocean[r] ? 0 : floor[r]) + FALL);
  }
  for (let i = orderCount - 1; i >= 0; i--) {
    const c = order[i];
    const id = reachOf[c];
    if (id < 0) continue;
    level[c] = Math.max(floor[c], Math.min(level[c], lowest[id] + FILL));
    const r = receiver[c];
    if (r >= 0 && !ocean[r]) level[r] = Math.min(level[r], Math.max(floor[r], level[c]));
  }
  return level;
}
