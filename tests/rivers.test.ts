import { describe, expect, it } from 'vitest';
import { addScaled, cross, dot, length, normalize, sub, type Vec3 } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { KNOT, RIVER_POINTS, RIVER_STRIDE } from '../src/world/atlas/format';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { BEND, beltOf, C, course, DROP, ledge, SIZE, STEP } from '../src/world/meander';
import { Terrain } from '../src/world/terrain';
import { smallAtlas } from './fixtures';

const RADIUS = 6_371_000;

describe('the course of a river', () => {
  const at = (phase: number, loose: number) => {
    course(phase, loose);
    return { ...C };
  };

  it('is smooth, from bend to bend too', () => {
    const e = 1e-6;
    for (let phase = 3; phase < 40; phase += 0.0625) {
      for (const loose of [0, 0.4, 1]) {
        const [a, b, c] = [at(phase - e, loose), at(phase, loose), at(phase + e, loose)];
        expect((c.along - a.along) / (2 * e)).toBeCloseTo(b.dAlong, 3);
        expect((c.across - a.across) / (2 * e)).toBeCloseTo(b.dAcross, 3);
      }
    }
  });

  it('swings to both sides in turn, by different amounts, and loops where it runs freely', () => {
    const tops = Array.from({ length: 200 }, (_, i) => at(i, 1).across);
    tops.forEach((v, i) => {
      expect(Math.sign(v)).toBe(i % 2 ? -1 : 1);
      expect(Math.abs(v)).toBeGreaterThanOrEqual(SIZE.least);
      expect(Math.abs(v)).toBeLessThanOrEqual(SIZE.least + SIZE.more);
    });
    const sizes = tops.map(Math.abs);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeGreaterThan(0.7 * SIZE.more);
    let back = 0;
    let length = 0;
    for (let phase = 0; phase < 200; phase += 0.01) {
      const { dAlong, dAcross } = at(phase, 1);
      if (dAlong < 0) back++;
      length += 0.01 * Math.hypot(dAlong * BEND.length, dAcross * BEND.swing);
    }
    expect(back).toBeGreaterThan(0);
    // Winding rivers are one and a half to three times as long as their valleys.
    expect(length / (200 * BEND.length)).toBeGreaterThan(1.4);
    expect(length / (200 * BEND.length)).toBeLessThan(3);
    expect(at(7.3, 0).along).toBe(7.3);
  });
});

describe('falls', () => {
  it('step down from ledge to ledge', () => {
    let before = -Infinity;
    let flat = 0;
    let n = 0;
    for (let z = 1; z < 4000; z += 0.25, n++) {
      ledge(z);
      expect(STEP.level).toBeGreaterThanOrEqual(before - 1e-9);
      // The ground takes the lower of this and `z`.
      expect(STEP.level).toBeLessThan(z + 1);
      expect(z - STEP.level).toBeLessThan(2 * DROP);
      if (STEP.level - before < 1e-9) flat++;
      before = STEP.level;
    }
    expect(flat / n).toBeGreaterThan(0.6);
    expect(flat / n).toBeLessThan(0.95);
  });
});

describe('rivers of a world', () => {
  const atlas = smallAtlas('meridian');
  const terrain = new Terrain(atlas, makeKernel(compileKernel(), atlas));
  const { rivers } = atlas;
  const reaches = rivers.length / RIVER_STRIDE;
  const knot = (i: number, s: number, slot: number) => rivers[i * RIVER_STRIDE + s * KNOT.size + slot];
  const place = (i: number, s: number): Vec3 => [knot(i, s, 0), knot(i, s, 1), knot(i, s, 2)];

  it('have a direction everywhere, bends that follow each other, and widths that make sense', () => {
    for (let i = 0; i < reaches; i++) {
      for (let s = 0; s < RIVER_POINTS; s++) {
        const way: Vec3 = [knot(i, s, KNOT.tx), knot(i, s, KNOT.ty), knot(i, s, KNOT.tz)];
        expect(length(way)).toBeCloseTo(1, 5);
        // Neither into the ground nor up into the air.
        expect(dot(way, place(i, s))).toBeCloseTo(0, 5);
        expect(knot(i, s, KNOT.half)).toBeGreaterThan(5);
        expect(knot(i, s, KNOT.half)).toBeLessThan(4000);
        for (const k of [KNOT.loose, KNOT.split, KNOT.fall, KNOT.built]) {
          expect(knot(i, s, k)).toBeGreaterThanOrEqual(0);
          expect(knot(i, s, k)).toBeLessThanOrEqual(1);
        }
        if (s > 0) expect(knot(i, s, KNOT.phase)).toBeGreaterThan(knot(i, s - 1, KNOT.phase));
      }
    }
  });

  it('come in every kind', () => {
    const share = (slot: number) => {
      let n = 0;
      for (let i = 0; i < reaches; i++) if (knot(i, 2, slot) > 0.3) n++;
      return n / reaches;
    };
    expect(share(KNOT.loose)).toBeGreaterThan(0.2);
    expect(share(KNOT.split)).toBeGreaterThan(0.005);
    expect(share(KNOT.built)).toBeGreaterThan(0.005);
  });

  it('carry on from every place where one parts into the arms of a delta, down to the sea', () => {
    const arms = Array.from({ length: reaches }, (_, i) => i).filter((i) => knot(i, 0, KNOT.built) > 0);
    expect(arms.length).toBeGreaterThan(20);
    const ends = Array.from({ length: reaches }, (_, i) => i).filter((i) => knot(i, 0, KNOT.built) === 0);
    for (const i of arms) {
      // Its river ends where it begins, at the same level.
      const river = ends.find((e) => length(sub(place(e, RIVER_POINTS - 1), place(i, 0))) < 1e-6)!;
      expect(river).toBeDefined();
      expect(knot(river, RIVER_POINTS - 1, KNOT.level)).toBeCloseTo(knot(i, 0, KNOT.level), 3);
      expect(knot(i, RIVER_POINTS - 1, KNOT.level)).toBe(0);
    }
  });

  it('are listed in every cell whose ground they shape', () => {
    const { first, passing } = atlas;
    const { cellOf } = terrain.kernel.atlas;
    const rng = new Rng(11);
    let far = 0;
    for (let k = 0; k < 60_000; k++) {
      const i = Math.floor(rng.next() * reaches);
      const s = Math.floor(rng.next() * (RIVER_POINTS - 1));
      const [a, b, u] = [place(i, s), place(i, s + 1), rng.next()];
      const half = Math.max(knot(i, s, KNOT.half), knot(i, s + 1, KNOT.half));
      const kind = (slot: number) => Math.max(knot(i, s, slot), knot(i, s + 1, slot));
      // The belt, and the width of the valley floor's rise to the sides.
      const reach = beltOf(half, kind(KNOT.loose), kind(KNOT.split), kind(KNOT.built)) + 3000 + 12 * half;
      const off = normalize([rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5]).map((v) => (v * reach) / RADIUS);
      const p = normalize([0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * u + off[q]) as Vec3);
      const cell = cellOf.call(terrain.kernel.atlas, p[0], p[1], p[2]);
      if (cell !== cellOf.call(terrain.kernel.atlas, a[0], a[1], a[2])) far++;
      if (!passing.subarray(first[cell], first[cell + 1]).includes(i)) throw new Error(`river ${i} is missing in cell ${cell}`);
    }
    expect(far).toBeGreaterThan(1000);
  });

  it('do not break off on their way', () => {
    const rng = new Rng(23);
    let looked = 0;
    let dry = 0;
    for (let k = 0; k < 1500; k++) {
      const i = Math.floor(rng.next() * reaches);
      const s = Math.floor(rng.next() * (RIVER_POINTS - 1));
      const [a, b, u] = [place(i, s), place(i, s + 1), rng.next()];
      const kind = (slot: number) => Math.max(knot(i, s, slot), knot(i, s + 1, slot));
      const half = kind(KNOT.half);
      const width = beltOf(half, kind(KNOT.loose), kind(KNOT.split), 0) + 2500;
      const g = terrain.unwarp(normalize([0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * u) as Vec3));
      const across = normalize(cross(g, sub(terrain.unwarp(b), terrain.unwarp(a))));
      let wet = false;
      for (let m = -width; m <= width && !wet; m += half / 3) {
        const p = normalize(addScaled(g, across, m / RADIUS));
        wet = terrain.evaluate(p[0], p[1], p[2], 5).wet;
      }
      looked++;
      if (!wet) dry++;
    }
    expect(dry / looked).toBeLessThan(0.01);
  });

  /** Walks across rivers and halves every jump of the ground until half a metre is left. A slope
   *  shrinks with it, a cut does not. Returns the share of walks that cross a cut. */
  const cuts = (list: number[], walks: number) => {
    const rng = new Rng(5);
    let found = 0;
    for (let k = 0; k < walks; k++) {
      const i = list[Math.floor(rng.next() * list.length)];
      const s = Math.floor(rng.next() * (RIVER_POINTS - 1));
      const [a, b, u] = [place(i, s), place(i, s + 1), rng.next()];
      const g = terrain.unwarp(normalize([0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * u) as Vec3));
      const way = normalize(cross(g, [rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5]));
      const height = (m: number) => {
        const p = normalize(addScaled(g, way, m / RADIUS));
        return terrain.evaluate(p[0], p[1], p[2], 30).height;
      };
      let before = height(-9000);
      let cut = false;
      for (let m = -8850; m <= 9000 && !cut; m += 150) {
        const here = height(m);
        let [lo, hi, low, high] = [m - 150, m, before, here];
        while (Math.abs(high - low) > 12 && hi - lo > 0.5) {
          const mid = (lo + hi) / 2;
          const h = height(mid);
          if (Math.abs(h - low) > Math.abs(high - h)) [hi, high] = [mid, h];
          else [lo, low] = [mid, h];
        }
        cut = Math.abs(high - low) > 12;
        before = here;
      }
      if (cut) found++;
    }
    return found / walks;
  };
  const kinds = (built: boolean) => Array.from({ length: reaches }, (_, i) => i).filter((i) => knot(i, 0, KNOT.built) > 0 === built);

  it('leave no cuts in the ground, nor do their deltas', () => {
    expect(cuts(kinds(true), 1500)).toBeLessThan(0.01);
    expect(cuts(kinds(false), 1500)).toBeLessThan(0.01);
  });

  it('have banks that slope down to the water, without a rim of another colour', () => {
    const rng = new Rng(71);
    const [step, spacing] = [0.25, 1.2];
    let edges = 0;
    let steps = 0;
    let rims = 0;
    for (let k = 0; k < 1200; k++) {
      const i = Math.floor(rng.next() * reaches);
      const s = Math.floor(rng.next() * (RIVER_POINTS - 1));
      const [a, b, u] = [place(i, s), place(i, s + 1), rng.next()];
      const half = Math.max(knot(i, s, KNOT.half), knot(i, s + 1, KNOT.half));
      if (half < 30) continue;
      const width = beltOf(half, knot(i, s, KNOT.loose), knot(i, s, KNOT.split), 0) + 500;
      const g = terrain.unwarp(normalize([0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * u) as Vec3));
      const across = normalize(cross(g, sub(terrain.unwarp(b), terrain.unwarp(a))));
      const at = (m: number) => {
        const p = normalize(addScaled(g, across, m / RADIUS));
        return { ...terrain.evaluate(p[0], p[1], p[2], spacing) };
      };
      // From the water of the river to the first dry ground beside it.
      const river = (m: number) => ((v) => v.wet && v.riparian > 0.9 && v.waterLevel > 0.5)(at(m));
      const hop = half / 3;
      let m = -width;
      while (m < width && !river(m)) m += hop;
      while (m < width && at(m).wet) m += hop;
      if (m >= width) continue;
      let [lo, hi] = [m - hop, m];
      while (hi - lo > step / 4) {
        const mid = (lo + hi) / 2;
        if (at(mid).wet) lo = mid;
        else hi = mid;
      }
      edges++;
      const bank = Array.from({ length: 12 }, (_, n) => at(hi + n * step));
      if (bank[0].height - bank[0].waterLevel > 0.5) steps++;
      if (bank[0].strand < 0.1 && bank.some((v) => !v.wet && v.strand > 0.9)) rims++;
    }
    expect(edges).toBeGreaterThan(300);
    expect(steps / edges).toBeLessThan(0.02);
    expect(rims / edges).toBeLessThan(0.02);
  });
});
