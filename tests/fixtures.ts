import { normalize, type Vec3 } from '../src/core/math';
import { buildAtlas } from '../src/world/atlas/buildAtlas';
import { KNOT, type Atlas } from '../src/world/atlas/format';
import { EARTHLIKE, makeWorld } from '../src/world/config';
import { Terrain } from '../src/world/terrain';

/** A quarter-resolution atlas runs the same code paths in a fraction of a second. */
export const smallAtlas = (seed: string, resolution = 64, module: WebAssembly.Module | null = null): Atlas =>
  buildAtlas(makeWorld(seed, { ...EARTHLIKE, atlasResolution: resolution }), undefined, module);

/** The same ground, as if no river had ever crossed it. */
export const withoutRivers = (a: Atlas): Terrain =>
  new Terrain({ ...a, first: new Int32Array(a.first.length), passing: new Int32Array(0), rivers: new Float32Array(0) });

/** Places along the axis of a river, evenly spread from the knot at `o` to the next. */
export function alongAxis({ rivers: rv }: Atlas, o: number, count: number): Vec3[] {
  const e = o + KNOT.size;
  const far = Math.hypot(rv[e] - rv[o], rv[e + 1] - rv[o + 1], rv[e + 2] - rv[o + 2]);
  return Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count;
    const at = (k: number) => rv[o + k] + (rv[e + k] - rv[o + k]) * t * t * (3 - 2 * t) + t * (1 - t) * far * ((1 - t) * rv[o + KNOT.tx + k] - t * rv[e + KNOT.tx + k]);
    return normalize([at(0), at(1), at(2)]);
  });
}

export function hashArray(a: ArrayLike<number>): number {
  const f = new Float64Array(1);
  const u = new Uint32Array(f.buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < a.length; i++) {
    f[0] = a[i];
    h = Math.imul(h ^ u[0], 0x01000193);
    h = Math.imul(h ^ u[1], 0x01000193);
  }
  return h >>> 0;
}
