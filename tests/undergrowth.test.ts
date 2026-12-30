import { beforeAll, describe, expect, it } from 'vitest';
import { dirToFace } from '../src/core/cubeSphere';
import { cross, dot, length, normalize, sub, type Vec3 } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { biomeName } from '../src/world/surface';
import { Terrain } from '../src/world/terrain';
import { buildTile, type TileData, type TileKey } from '../src/world/tileBuilder';
import { VARIANTS } from '../src/world/trees';
import { COVER, COVERS, FIRST_ROCK, MAX_UNDERGROWTH, UNDERGROWTH_LEVEL } from '../src/world/undergrowth';
import { hashArray, smallAtlas } from './fixtures';

const options = { texels: 128, quads: 32 };
const atlas = smallAtlas('meridian');
const terrain = new Terrain(atlas, makeKernel(compileKernel(), atlas));
const keyAt = (d: Vec3, level = UNDERGROWTH_LEVEL): TileKey => {
  const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
  const n = 2 ** level;
  return { face: f.face, level, ix: Math.floor((f.s * 0.5 + 0.5) * n), iy: Math.floor((f.t * 0.5 + 0.5) * n) };
};
const count = (t: TileData) => (t.undergrowth ? t.undergrowth.look.length / 4 : 0);
const kindOf = (t: TileData, k: number) => Math.floor(t.undergrowth!.look[k * 4 + 3] / VARIANTS);

/** Tiles by the landscape at their middle. */
const tiles = new Map<string, TileData[]>();
beforeAll(() => {
  const rng = new Rng(9);
  for (let k = 0; k < 900; k++) {
    const d = normalize([rng.gauss(), rng.gauss() * 0.9, rng.gauss()]);
    const v = terrain.evaluate(d[0], d[1], d[2], 5);
    if (v.height < v.waterLevel) continue;
    const name = biomeName(v);
    const list = tiles.get(name) ?? [];
    if (list.length >= 12) continue;
    list.push(buildTile(terrain, keyAt(d), options));
    tiles.set(name, list);
  }
}, 60_000);
const all = () => [...tiles.values()].flat();
/** Plants of these kinds on an average tile. */
const mean = (name: string, ...kinds: number[]) => {
  const of = tiles.get(name)!;
  let n = 0;
  for (const t of of) for (let k = 0; k < count(t); k++) if (kinds.includes(kindOf(t, k))) n++;
  return n / of.length;
};
const PLANTS = [COVER.bush, COVER.heath, COVER.scrub, COVER.fern];

describe('undergrowth', () => {
  it('gives each landscape its own', () => {
    expect(mean('Tropical rainforest', COVER.fern)).toBeGreaterThan(20);
    expect(mean('Tropical rainforest', COVER.scrub, COVER.heath)).toBeLessThan(2);
    expect(mean('Tundra', COVER.heath)).toBeGreaterThan(20);
    expect(mean('Tundra', COVER.fern, COVER.scrub)).toBeLessThan(2);
    expect(mean('Semi-desert', COVER.scrub)).toBeGreaterThan(10);
    expect(mean('Desert', ...PLANTS)).toBeLessThan(mean('Semi-desert', ...PLANTS));
    expect(mean('Desert', COVER.fern, COVER.bush)).toBeLessThan(1);
  });

  it('leaves ice bare', () => {
    const iced = tiles.get('Ice sheet')!.filter((t) => t.color.every((v, i) => i % 4 < 3 || v > 0.92 * 255));
    expect(iced.length).toBeGreaterThan(2);
    for (const t of iced) expect(count(t)).toBe(0);
  });

  it('leaves room between the plants', () => {
    for (const t of all()) expect(count(t)).toBeLessThan(0.8 * MAX_UNDERGROWTH);
  });

  it('stands everything on the triangles that are drawn', () => {
    let seen = 0;
    for (const t of all()) {
      const Q = options.quads;
      const V = Q + 1;
      const at = (i: number, j: number): Vec3 => [0, 1, 2].map((q) => t.position[(j * V + i) * 3 + q]) as Vec3;
      const up = normalize(t.center);
      const { place } = t.undergrowth ?? { place: new Float32Array() };
      for (let k = 0; k < count(t); k += 41) {
        const p: Vec3 = [place[k * 4], place[k * 4 + 1], place[k * 4 + 2]];
        // The square it is in: the one whose sides all have it on their inner side, seen from above.
        let off = Infinity;
        for (let j = 0; j < Q && off > 1e-3; j++) {
          for (let i = 0; i < Q && off > 1e-3; i++) {
            const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
            if (length(sub(p, a)) > 8) continue;
            for (const [u, v, w] of [[a, b, c], [d, c, b], [a, b, d], [a, d, c]] as const) {
              const n = normalize(cross(sub(v, u), sub(w, u)));
              const inside = [[u, v], [v, w], [w, u]].every(([e, f]) => dot(cross(sub(f, e), sub(p, e)), up) * dot(n, up) >= -1e-2);
              if (inside) off = Math.min(off, Math.abs(dot(sub(p, u), n)));
            }
          }
        }
        expect(off).toBeLessThan(5e-3);
        expect(place[k * 4 + 3]).toBeGreaterThan(0.1);
        expect(place[k * 4 + 3]).toBeLessThan(3.5);
        expect(kindOf(t, k)).toBeLessThan(COVERS);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it('keeps out of the water', () => {
    for (const t of all()) {
      const { place } = t.undergrowth ?? { place: new Float32Array() };
      for (let k = 0; k < count(t); k += 29) {
        const d = normalize([t.center[0] + place[k * 4], t.center[1] + place[k * 4 + 1], t.center[2] + place[k * 4 + 2]]);
        const g = terrain.evaluate(d[0], d[1], d[2], 0.6);
        expect(g.height).toBeGreaterThan(g.waterLevel - 0.3);
      }
    }
  });

  it('is the same in both kernels, whatever was built before', () => {
    const js = new Terrain(atlas);
    for (const name of ['Tropical rainforest', 'Semi-desert', 'Tundra']) {
      const a = tiles.get(name)!.find((t) => count(t) > 10)!;
      const b = buildTile(js, a.key, options);
      expect(hashArray(b.undergrowth!.place)).toBe(hashArray(a.undergrowth!.place));
      expect(hashArray(b.undergrowth!.look)).toBe(hashArray(a.undergrowth!.look));
    }
  });

  it('belongs to the finest tiles only', () => {
    const t = tiles.get('Tropical rainforest')![0];
    expect(buildTile(terrain, keyAt(normalize(t.center), UNDERGROWTH_LEVEL - 1), options).undergrowth).toBeNull();
  });

  it('scatters rocks in rough country, most of them small', () => {
    const sizes: number[] = [];
    for (const t of all()) for (let k = 0; k < count(t); k++) if (kindOf(t, k) >= FIRST_ROCK) sizes.push(t.undergrowth!.place[k * 4 + 3]);
    expect(sizes.length).toBeGreaterThan(200);
    expect(sizes.filter((s) => s < 0.7).length / sizes.length).toBeGreaterThan(0.6);
  });
});
