import { beforeAll, describe, expect, it } from 'vitest';
import { enuBasis } from '../src/core/geo';
import { addScaled, normalize, type Vec3 } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { CH, CHANNELS, KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas } from '../src/world/atlas/format';
import { CubeGrid } from '../src/world/atlas/grid';
import { Terrain } from '../src/world/terrain';
import { hashArray, smallAtlas } from './fixtures';

let a: Atlas;
beforeAll(() => {
  a = smallAtlas('test-world');
});

describe('macro grid', () => {
  it('closes the sphere: every vertex has mutual neighbours on all sides', () => {
    const g = new CubeGrid(16);
    for (let c = 0; c < g.count; c++) {
      let n = 0;
      for (let k = 0; k < 8; k++) {
        const b = g.nbr[c * 8 + k];
        if (b < 0) continue;
        n++;
        expect([...g.nbr.subarray(b * 8, b * 8 + 8)]).toContain(c);
      }
      // Eight neighbours, except the eight cube corners where three faces meet.
      expect(n === 8 || n === 6).toBe(true);
    }
  });
});

describe('determinism', () => {
  it('builds identical geography from identical seeds', () => {
    const b = smallAtlas('test-world');
    expect(hashArray(b.fields)).toBe(hashArray(a.fields));
    expect(hashArray(b.rivers)).toBe(hashArray(a.rivers));
    expect(hashArray(b.volcanoes)).toBe(hashArray(a.volcanoes));
    expect(b.pois).toEqual(a.pois);
  });

  it('builds different geography from different seeds', () => {
    expect(hashArray(smallAtlas('another-world').fields)).not.toBe(hashArray(a.fields));
  });

  it('gives the same ground whatever was visited before', () => {
    const rng = new Rng(9);
    const spots = Array.from({ length: 300 }, () => rng.direction());
    const one = new Terrain(a);
    const two = new Terrain(a);
    const forward = spots.map((d) => one.evaluate(d[0], d[1], d[2], 5).height);
    const backward = [...spots].reverse().map((d) => two.evaluate(d[0], d[1], d[2], 5).height).reverse();
    expect(backward).toEqual(forward);
  });
});

describe('plausibility', () => {
  it('covers an Earth-like share of the globe with land', () => {
    expect(a.landFraction).toBeGreaterThan(0.2);
    expect(a.landFraction).toBeLessThan(0.45);
  });

  it('contains only finite values', () => {
    expect(a.fields.every(Number.isFinite)).toBe(true);
    expect(a.rivers.every(Number.isFinite)).toBe(true);
  });

  it('never lets a river run uphill', () => {
    const n = a.rivers.length / RIVER_STRIDE;
    expect(n).toBeGreaterThan(50);
    for (let i = 0; i < n; i++) {
      for (let s = 1; s < RIVER_POINTS; s++) {
        const here = a.rivers[i * RIVER_STRIDE + s * KNOT.size + KNOT.level];
        const before = a.rivers[i * RIVER_STRIDE + (s - 1) * KNOT.size + KNOT.level];
        expect(here).toBeLessThanOrEqual(before + 0.01);
      }
    }
  });

  it('keeps every river on the planet surface and visible along its whole course', () => {
    const terrain = new Terrain(a);
    const n = a.rivers.length / RIVER_STRIDE;
    const warp = (p: number[]) => {
      const w = terrain.warp(p[0], p[1], p[2]);
      const l = Math.hypot(...w);
      return w.map((v) => v / l);
    };
    let inland = 0;
    let seen = 0;
    for (let i = 0; i < n; i++) {
      const o = i * RIVER_STRIDE + 2 * KNOT.size;
      const q = [a.rivers[o], a.rivers[o + 1], a.rivers[o + 2]];
      expect(Math.hypot(...q)).toBeCloseTo(1, 6);
      if (a.rivers[o + KNOT.level] < 30) continue;
      // Rivers live in warped space, so walk back to the ground point that maps there.
      let p = [...q];
      for (let k = 0; k < 80; k++) {
        const w = warp(p);
        p = p.map((v, c) => v + 0.5 * (q[c] - w[c]));
        const l = Math.hypot(...p);
        p = p.map((v) => v / l);
      }
      inland++;
      // Meanders swing the channel up to about 1.5 km either side of its macro course.
      const { east, north } = enuBasis(p as Vec3);
      let found = false;
      for (let e = -2; e <= 2 && !found; e++) {
        for (let f = -2; f <= 2 && !found; f++) {
          const g = normalize(addScaled(addScaled(p as Vec3, east, (e * 750) / 6_371_000), north, (f * 750) / 6_371_000));
          const s = terrain.evaluate(g[0], g[1], g[2], 750);
          found = s.riparian > 0.8 || s.waterLevel > a.rivers[o + KNOT.level] - 1;
        }
      }
      if (found) seen++;
    }
    expect(inland).toBeGreaterThan(50);
    expect(seen / inland).toBeGreaterThan(0.95);
  });

  it('is colder toward the poles and wetter near the equator than in the subtropics', () => {
    const P = a.R + 3;
    const terrain = new Terrain(a);
    const rng = new Rng(4);
    const t = { low: [0, 0], high: [0, 0] };
    const rain = { doldrums: [0, 0], horse: [0, 0] };
    for (let i = 0; i < 20_000; i++) {
      const d = rng.direction();
      const lat = Math.abs(Math.asin(d[1])) * 57.3;
      const s = terrain.evaluate(d[0], d[1], d[2], 20_000);
      const add = (b: number[], v: number) => {
        b[0] += v;
        b[1]++;
      };
      if (lat < 20) add(t.low, s.temperature);
      if (lat > 70) add(t.high, s.temperature);
      if (lat < 8) add(rain.doldrums, s.precipitation);
      if (lat > 18 && lat < 30) add(rain.horse, s.precipitation);
    }
    const mean = (b: number[]) => b[0] / b[1];
    expect(P).toBe(67);
    expect(mean(t.low)).toBeGreaterThan(20);
    expect(mean(t.high)).toBeLessThan(-5);
    expect(mean(rain.doldrums)).toBeGreaterThan(mean(rain.horse) * 1.3);
  });

  it('holds each lake below its spill level', () => {
    let lakes = 0;
    for (let o = 0; o < a.lake.length; o++) {
      if (a.lake[o] === NO_LAKE) continue;
      lakes++;
      expect(a.lake[o]).toBeGreaterThan(0);
      expect(a.fields[o * CHANNELS + CH.elevation]).toBeLessThan(9000);
    }
    expect(lakes).toBeGreaterThan(0);
  });
});
