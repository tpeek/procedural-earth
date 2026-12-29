import { beforeAll, describe, expect, it } from 'vitest';
import { dirToFace, faceToDir } from '../src/core/cubeSphere';
import { add, length, scale, sub, type Vec3 } from '../src/core/math';
import { Terrain } from '../src/world/terrain';
import { toHalf } from '../src/world/texels';
import { buildTile, tileSize, type TileData, type TileKey } from '../src/world/tileBuilder';
import { hashArray, smallAtlas } from './fixtures';

let terrain: Terrain;
beforeAll(() => {
  terrain = new Terrain(smallAtlas('test-world'));
});

const at = (t: TileData, i: number, j: number, morph = 0): Vec3 => {
  const p = (j * (Math.sqrt(t.heights.length)) + i) * 3;
  return add(t.center, [
    t.position[p] + morph * t.morph[p],
    t.position[p + 1] + morph * t.morph[p + 1],
    t.position[p + 2] + morph * t.morph[p + 2],
  ]);
};
/** Vertices are 32-bit offsets, so agreement is limited by tile size, not planet size. */
const tolerance = (level: number) => Math.max(1e-3, tileSize(6_371_000, level) * 3e-7);

describe.each([{ texels: 32, quads: 16 }, { texels: 32, quads: 8 }])('tile boundaries, $quads quads', (opt) => {
  const Q = opt.quads;
  it('match between neighbours at every level', () => {
    for (const level of [1, 4, 8, 11, 14, 17]) {
      const n = 2 ** level;
      const ix = Math.min(n - 2, Math.floor(n * 0.37));
      const iy = Math.min(n - 2, Math.floor(n * 0.61));
      const a = buildTile(terrain, { face: 2, level, ix, iy }, opt);
      const right = buildTile(terrain, { face: 2, level, ix: ix + 1, iy }, opt);
      const above = buildTile(terrain, { face: 2, level, ix, iy: iy + 1 }, opt);
      for (let k = 0; k <= Q; k++) {
        expect(length(sub(at(a, Q, k), at(right, 0, k)))).toBeLessThan(tolerance(level));
        expect(length(sub(at(a, k, Q), at(above, k, 0)))).toBeLessThan(tolerance(level));
      }
    }
  });

  it('match across all twelve cube edges', () => {
    const level = 3;
    const n = 2 ** level;
    const edge = new Map<string, Vec3>();
    let matched = 0;
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k < n; k++) {
        const sides: [TileKey, (s: number) => [number, number]][] = [
          [{ face, level, ix: 0, iy: k }, (s) => [0, s]],
          [{ face, level, ix: n - 1, iy: k }, (s) => [Q, s]],
          [{ face, level, ix: k, iy: 0 }, (s) => [s, 0]],
          [{ face, level, ix: k, iy: n - 1 }, (s) => [s, Q]],
        ];
        for (const [key, where] of sides) {
          const t = buildTile(terrain, key, opt);
          for (let s = 0; s <= Q; s++) {
            const p = at(t, ...where(s));
            const d = scale(p, 1 / length(p));
            const id = d.map((x) => (Math.round(x * 1e6) + 0).toString()).join();
            const other = edge.get(id);
            if (other) {
              matched++;
              expect(length(sub(p, other))).toBeLessThan(1);
            } else edge.set(id, p);
          }
        }
      }
    }
    expect(matched).toBeGreaterThan(12 * n * Q * 0.9);
  });

  it('morph exactly onto the parent surface, so levels meet without cracks', () => {
    for (const level of [3, 7, 10, 13, 16]) {
      const n = 2 ** level;
      const ix = Math.floor(n * 0.37) & ~1;
      const iy = Math.floor(n * 0.61) & ~1;
      const child = buildTile(terrain, { face: 0, level, ix, iy }, opt);
      const parent = buildTile(terrain, { face: 0, level: level - 1, ix: ix / 2, iy: iy / 2 }, opt);
      const sample = tileSize(6_371_000, level - 1) / opt.texels;
      for (let j = 0; j <= Q; j += 2) {
        for (let i = 0; i <= Q; i += 2) {
          const gap = length(sub(at(child, i, j, 1), at(parent, i / 2, j / 2)));
          expect(gap).toBeLessThan(Math.max(0.02, sample * 0.03));
        }
      }
      // Vertices mid-square must land on the diagonal the parent actually draws.
      for (let j = 0; j < Q / 2; j++) {
        for (let i = 0; i < Q / 2; i++) {
          const k = (j * Q + i) * 6;
          const [p, q] = parent.index[k + 2] === (j + 1) * (Q + 1) + i ? [at(parent, i + 1, j), at(parent, i, j + 1)] : [at(parent, i, j), at(parent, i + 1, j + 1)];
          const mid: Vec3 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
          expect(length(sub(at(child, 2 * i + 1, 2 * j + 1, 1), mid))).toBeLessThan(Math.max(0.02, sample * 0.03));
        }
      }
    }
  });
});

describe('consistency', () => {
  const opt = { texels: 32, quads: 8 };
  it('rebuilds a tile bit for bit after visiting others', () => {
    const key = { face: 4, level: 12, ix: 1500, iy: 2100 };
    const first = buildTile(terrain, key, opt);
    buildTile(terrain, { face: 1, level: 5, ix: 3, iy: 9 }, opt);
    buildTile(terrain, { face: 3, level: 15, ix: 9000, iy: 200 }, opt);
    const again = buildTile(new Terrain(terrain.atlas), key, opt);
    for (const f of ['position', 'morph', 'color', 'data', 'heights'] as const) expect(hashArray(again[f])).toBe(hashArray(first[f]));
  });

  it('keeps features in place across levels of detail', () => {
    // Refinement may add relief no larger than the slopes a coarser sample could hide.
    let worst = 0;
    for (let i = 0; i < 400; i++) {
      const d = faceToDir(i % 6, Math.sin(i * 1.7) * 0.95, Math.cos(i * 2.3) * 0.95);
      for (let spacing = 8; spacing < 3000; spacing *= 2) {
        const fine = terrain.evaluate(d[0], d[1], d[2], spacing).height;
        const coarse = terrain.evaluate(d[0], d[1], d[2], spacing * 2).height;
        worst = Math.max(worst, Math.abs(fine - coarse) / spacing);
      }
    }
    expect(worst).toBeLessThan(2.2);
  });

  it('keeps that shortcut faithful on the steepest ground', () => {
    // Sharp crests on summits and volcanoes are where interpolation fails first.
    const places = smallAtlas('test-world').pois.filter((p) => p.kind === 'volcano' || p.kind === 'summit').slice(0, 6);
    expect(places.length).toBeGreaterThan(2);
    const level = 10;
    const n = 2 ** level;
    const spacing = tileSize(6_371_000, level) / 64;
    for (const p of places) {
      const f = dirToFace(...(terrain.unwarp(p.dir) as [number, number, number]), { face: 0, s: 0, t: 0 });
      const key = { face: f.face, level, ix: Math.floor(((f.s + 1) / 2) * n), iy: Math.floor(((f.t + 1) / 2) * n) };
      // Equal mesh and texture density exposes the interpolated samples directly.
      const t = buildTile(terrain, key, { texels: 64, quads: 64 });
      let sum = 0;
      for (let j = 1; j < 64; j += 3) {
        for (let i = 1; i < 64; i += 3) {
          const d = faceToDir(f.face, -1 + (2 * (key.ix + i / 64)) / n, -1 + (2 * (key.iy + j / 64)) / n);
          sum += Math.abs(t.heights[j * 65 + i] - terrain.evaluate(d[0], d[1], d[2], spacing).surface);
        }
      }
      expect(sum / 21 ** 2, p.kind).toBeLessThan(spacing * 0.1);
    }
  });

  it('interpolates large scales on deep tiles without visible error', () => {
    for (const level of [7, 8, 9, 10, 12, 15]) {
      const n = 2 ** level;
      const key = { face: 2, level, ix: Math.floor(n * 0.37), iy: Math.floor(n * 0.61) };
      const full = { texels: 128, quads: 64 };
      const t = buildTile(terrain, key, full);
      const spacing = tileSize(6_371_000, level) / 128;
      let sum = 0;
      for (let j = 0; j <= 64; j += 4) {
        for (let i = 1; i <= 64; i += 4) {
          const d = faceToDir(2, -1 + (2 * (key.ix + i / 64)) / n, -1 + (2 * (key.iy + j / 64)) / n);
          sum += Math.abs(t.heights[j * 65 + i] - terrain.evaluate(d[0], d[1], d[2], spacing * 2).surface);
        }
      }
      expect(sum / (17 * 16)).toBeLessThan(spacing * 0.05);
    }
  });
});

it('encodes half floats that decode correctly', () => {
  const decode = (h: number) => {
    const e = (h >> 10) & 31;
    const m = h & 1023;
    return (h & 0x8000 ? -1 : 1) * (e === 0 ? (m / 1024) * 2 ** -14 : (1 + m / 1024) * 2 ** (e - 15));
  };
  // Eleven significant bits: truncation loses at most one part in 1024.
  for (const v of [0, 1, -1, 0.5, 0.003, -0.00004, 1234, -8999]) {
    expect(Math.abs(decode(toHalf(v)) - v)).toBeLessThanOrEqual(Math.max(Math.abs(v) / 1024, 2 ** -24));
  }
});
