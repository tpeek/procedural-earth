import { beforeAll, describe, expect, it } from 'vitest';
import { dirToFace } from '../src/core/cubeSphere';
import { add, length, normalize, type Vec3 } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { UNDERGROWTH } from '../src/render/cover/undergrowthModels';
import { SHAPES } from '../src/render/trees/plantKinds';
import { TREES } from '../src/render/trees/treeModels';
import { share } from '../src/render/trees/treeMaterial';
import { drawTwigs, TWIG, TWIG_COLUMNS, TWIG_ROWS, twigCell } from '../src/render/trees/twigTexture';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { biomeName } from '../src/world/surface';
import { Terrain } from '../src/world/terrain';
import { buildTile, type TileData, type TileKey } from '../src/world/tileBuilder';
import { KIND, KINDS, MAX_TREES, TREE_LEVEL, VARIANTS } from '../src/world/trees';
import { hashArray, smallAtlas } from './fixtures';

const RADIUS = 6_371_000;
const options = { texels: 128, quads: 32 };
const atlas = smallAtlas('meridian');
const terrain = new Terrain(atlas, makeKernel(compileKernel(), atlas));
const keyAt = (d: Vec3, level = TREE_LEVEL): TileKey => {
  const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
  const n = 2 ** level;
  return { face: f.face, level, ix: Math.floor((f.s * 0.5 + 0.5) * n), iy: Math.floor((f.t * 0.5 + 0.5) * n) };
};
const count = (t: TileData) => (t.trees ? t.trees.look.length / 4 : 0);
const kindOf = (t: TileData, k: number) => Math.floor(t.trees!.look[k * 4 + 3] / VARIANTS);

const NEEDED = ['Tropical rainforest', 'Boreal forest', 'Savanna', 'Desert', 'Ice sheet'];
/** Tiles by the landscape at their middle. */
const tiles = new Map<string, TileData[]>();
beforeAll(() => {
  const rng = new Rng(4);
  for (let k = 0; k < 420; k++) {
    const d = normalize([rng.gauss(), rng.gauss() * 0.9, rng.gauss()]);
    const v = terrain.evaluate(d[0], d[1], d[2], 100);
    if (v.height < v.waterLevel) continue;
    const name = biomeName(v);
    const list = tiles.get(name) ?? [];
    if (list.length >= (NEEDED.includes(name) ? 6 : 1)) continue;
    list.push(buildTile(terrain, keyAt(d), options));
    tiles.set(name, list);
  }
}, 60_000);
const all = () => [...tiles.values()].flat();
const mean = (name: string) => tiles.get(name)!.reduce((s, t) => s + count(t), 0) / tiles.get(name)!.length;

describe('planting', () => {
  it('fills forests, dots grassland and leaves deserts and ice alone', () => {
    expect(mean('Tropical rainforest')).toBeGreaterThan(0.6 * MAX_TREES);
    // Cold forests are patchy, more so toward the treeline.
    expect(mean('Boreal forest')).toBeGreaterThan(0.2 * MAX_TREES);
    expect(mean('Savanna')).toBeGreaterThan(20);
    expect(mean('Savanna')).toBeLessThan(0.3 * MAX_TREES);
    for (const name of ['Desert', 'Ice sheet']) expect(mean(name), name).toBeLessThan(5);
  });

  it('gives each climate its own trees', () => {
    const portion = (name: string, kind: number) => {
      const of = tiles.get(name)!;
      let n = 0;
      for (const t of of) for (let k = 0; k < count(t); k++) if (kindOf(t, k) === kind) n++;
      return n / of.reduce((s, t) => s + count(t), 0);
    };
    expect(portion('Boreal forest', KIND.conifer)).toBeGreaterThan(0.5);
    expect(portion('Tropical rainforest', KIND.rainforest)).toBeGreaterThan(0.4);
    expect(portion('Savanna', KIND.acacia)).toBeGreaterThan(0.5);
  });

  it('stands every tree on dry ground, at its height', () => {
    let seen = 0;
    for (const t of all()) {
      for (let k = 0; k < count(t); k += 97) {
        const { place } = t.trees!;
        const p = add(t.center, [place[k * 4], place[k * 4 + 1], place[k * 4 + 2]]);
        const r = length(p);
        const g = terrain.evaluate(p[0] / r, p[1] / r, p[2] / r, 5);
        expect(g.height).toBeGreaterThan(g.waterLevel - 0.5);
        expect(Math.abs(r - RADIUS - g.height)).toBeLessThan(6);
        expect(place[k * 4 + 3]).toBeGreaterThan(1);
        expect(place[k * 4 + 3]).toBeLessThan(40);
        expect(kindOf(t, k)).toBeLessThan(KINDS);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(300);
  });

  it('is the same in both kernels, whatever was built before', () => {
    const js = new Terrain(atlas);
    for (const name of ['Tropical rainforest', 'Savanna', 'Boreal forest']) {
      const a = tiles.get(name)!.find((t) => count(t) > 50)!;
      const b = buildTile(js, a.key, options);
      expect(hashArray(b.trees!.place)).toBe(hashArray(a.trees!.place));
      expect(hashArray(b.trees!.look)).toBe(hashArray(a.trees!.look));
    }
  });

  it('belongs to one level of tiles only', () => {
    const t = tiles.get('Tropical rainforest')![0];
    const d = normalize(t.center);
    for (const level of [TREE_LEVEL - 1, TREE_LEVEL + 1]) expect(buildTile(terrain, keyAt(d, level), options).trees).toBeNull();
  });

  it('covers the tile evenly with any first part of the trees', () => {
    const t = tiles.get('Tropical rainforest')!.find((x) => count(x) > 0.9 * MAX_TREES)!;
    const up = normalize(t.center);
    const e = normalize([up[2], 0, -up[0]]);
    const n: Vec3 = [up[1] * e[2] - up[2] * e[1], up[2] * e[0] - up[0] * e[2], up[0] * e[1] - up[1] * e[0]];
    const { place } = t.trees!;
    const cells = new Map<string, number>();
    const some = Math.floor(count(t) * 0.2);
    for (let k = 0; k < some; k++) {
      const at = (a: Vec3) => Math.floor((place[k * 4] * a[0] + place[k * 4 + 1] * a[1] + place[k * 4 + 2] * a[2]) / 120);
      const c = `${at(e)},${at(n)}`;
      cells.set(c, (cells.get(c) ?? 0) + 1);
    }
    // Cells of 120 m that lie wholly inside hold their part of the trees.
    const sizes = [...cells.values()].sort((a, b) => b - a);
    const middle = sizes.slice(0, 9);
    expect(middle[8] / middle[0]).toBeGreaterThan(0.6);
  });
});

describe('plant models', () => {
  it.each([['trees', TREES], ['undergrowth', UNDERGROWTH]] as const)('of the %s are whole, and fit the pictures taken of them', (_, plants) => {
    const models = plants.grow();
    expect(models).toHaveLength(plants.kinds * SHAPES);
    // A byte holds the kind and its 32 variants.
    expect(plants.kinds * VARIANTS).toBeLessThanOrEqual(256);
    models.forEach((m, k) => {
      const kind = Math.floor(k / SHAPES);
      const n = m.open.length;
      expect(m.position).toHaveLength(n * 3);
      expect(m.uv).toHaveLength(n * 2);
      expect(m.inward).toHaveLength(n * 3);
      expect(Math.max(...m.index)).toBe(n - 1);
      let top = 0;
      for (let i = 0; i < n; i++) {
        const [x, y, z] = m.position.subarray(i * 3, i * 3 + 3);
        expect(Math.hypot(x, y - 0.5, z)).toBeLessThan(plants.reach[kind]);
        expect(Math.hypot(...m.normal.subarray(i * 3, i * 3 + 3))).toBeCloseTo(1, 3);
        expect(m.open[i]).toBeGreaterThanOrEqual(0);
        expect(m.open[i]).toBeLessThanOrEqual(1);
        top = Math.max(top, y);
      }
      if (kind < plants.lying) expect(top).toBeGreaterThan(0.85);
      expect(top).toBeLessThan(1.2);
      expect(m.index.length / 3).toBeLessThan(1000);
    });
  });

  it('come in shapes that differ', () => {
    for (const plants of [TREES, UNDERGROWTH]) {
      const models = plants.grow().map((m) => hashArray(m.position));
      expect(new Set(models).size).toBe(models.length);
    }
  });

  it('carry twigs that keep clear of each other in the texture', () => {
    const d = drawTwigs();
    const cell = Math.sqrt(d.length / 4 / TWIG_COLUMNS / TWIG_ROWS);
    for (const c of Object.values(TWIG)) {
      const [x, y] = twigCell(c).map((v) => v * cell);
      let filled = 0;
      for (let j = 0; j < cell; j++) {
        for (let i = 0; i < cell; i++) {
          const a = d[((y + j) * TWIG_COLUMNS * cell + x + i) * 4 + 3];
          if (a > 127) filled++;
          if (i === 0 || j === 0 || i === cell - 1 || j === cell - 1) expect(a).toBe(0);
        }
      }
      expect(filled / cell ** 2).toBeGreaterThan(0.15);
      expect(filled / cell ** 2).toBeLessThan(0.8);
    }
  });

  it('thin out steadily with distance and are gone at the end', () => {
    expect(share(0, 1000)).toBe(1);
    expect(share(1000, 1000)).toBe(0);
    for (let d = 0; d < 1000; d += 10) expect(share(d + 10, 1000)).toBeLessThanOrEqual(share(d, 1000));
  });
});
