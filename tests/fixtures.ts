import { buildAtlas } from '../src/world/atlas/buildAtlas';
import type { Atlas } from '../src/world/atlas/format';
import { EARTHLIKE, makeWorld } from '../src/world/config';

/** A quarter-resolution atlas runs the same code paths in a fraction of a second. */
export const smallAtlas = (seed: string, resolution = 64): Atlas =>
  buildAtlas(makeWorld(seed, { ...EARTHLIKE, atlasResolution: resolution }));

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
