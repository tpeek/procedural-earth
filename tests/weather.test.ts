import { describe, expect, it } from 'vitest';
import { enuBasis, latLonToDir } from '../src/core/geo';
import { dot, normalize, type Vec3 } from '../src/core/math';
import { CoverMap, lowCover, rainfall } from '../src/render/clouds/weather';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { FOG_REACH, FOG_TEXELS, mapFog, type FogMap } from '../src/world/fogMap';
import { Terrain } from '../src/world/terrain';
import { climateAt, fogDepth, fogHour, haziness } from '../src/world/weather';
import { smallAtlas } from './fixtures';

const atlas = smallAtlas('meridian');
const degrees = (lat: number, lon: number) => latLonToDir((lat * Math.PI) / 180, (lon * Math.PI) / 180);
/** Even-handed directions all over the planet. */
const everywhere = (n: number): Vec3[] => Array.from({ length: n }, (_, i) => {
  const y = 1 - (2 * i + 1) / n;
  const a = i * 2.399963;
  const r = Math.sqrt(1 - y * y);
  return [r * Math.cos(a), y, r * Math.sin(a)];
});

describe('the climate at a place', () => {
  it('is that of the terrain there', () => {
    const terrain = new Terrain(atlas);
    const off = everywhere(400).map((d) => {
      const here = climateAt(atlas, d);
      const { temperature, precipitation } = terrain.evaluate(d[0], d[1], d[2], 5000);
      return { t: Math.abs(here.warmth - temperature), p: Math.abs(here.rain - Math.min(2.5, precipitation)) };
    });
    const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
    expect(median(off.map((o) => o.t))).toBeLessThan(2);
    expect(median(off.map((o) => o.p))).toBeLessThan(0.15);
  });

  it('has no seam at the date line or the poles', () => {
    for (const lat of [-89.99, -60, 0, 45, 89.99]) {
      const [a, b] = [climateAt(atlas, degrees(lat, 179.999)), climateAt(atlas, degrees(lat, -179.999))];
      expect(Math.abs(a.warmth - b.warmth)).toBeLessThan(0.5);
      expect(Math.abs(a.rain - b.rain)).toBeLessThan(0.05);
    }
  });

  it('decides how clear the air is', () => {
    expect(haziness({ rain: 0.05, warmth: 28 })).toBeLessThan(1.5);
    expect(haziness({ rain: 0.3, warmth: -25 })).toBeLessThan(2);
    expect(haziness({ rain: 0.8, warmth: 10 })).toBeGreaterThan(3);
    expect(haziness({ rain: 2.5, warmth: 28 })).toBeGreaterThan(18);
  });
});

describe('the hours of fog', () => {
  const up = degrees(20, 40);
  const { east } = enuBasis(up);
  /** The sun at a height above the horizon in the east or west, both in degrees. */
  const sun = (height: number, side: number): Vec3 => {
    const a = (height * Math.PI) / 180;
    return normalize([0, 1, 2].map((k) => Math.sin(a) * up[k] + Math.cos(a) * side * east[k]) as Vec3);
  };

  it('are those around sunrise', () => {
    expect(fogHour(up, sun(0, 1))).toBeGreaterThan(0.95);
    expect(fogHour(up, sun(75, 1))).toBe(0);
    expect(fogHour(up, sun(20, -1))).toBeLessThan(0.02);
    expect(fogHour(up, sun(0, -1))).toBeLessThan(0.05);
  });

  it('come and go without a jump', () => {
    let last = fogHour(up, sun(0, 1));
    for (let minute = 1; minute <= 1440; minute++) {
      const a = (minute / 1440) * 2 * Math.PI;
      const now = fogHour(up, normalize([0, 1, 2].map((k) => Math.sin(a) * up[k] + Math.cos(a) * east[k]) as Vec3));
      expect(Math.abs(now - last)).toBeLessThan(0.02);
      last = now;
    }
  });

  it('need moisture and air that is not too cold', () => {
    expect(fogDepth(300, 1.5, 12, 0)).toBeGreaterThan(150);
    expect(fogDepth(300, 0.1, 12, 1)).toBeLessThan(5);
    expect(fogDepth(300, 1.5, -20, 0)).toBe(0);
    expect(fogDepth(0, 1.5, 12, 0)).toBeLessThan(20);
  });
});

describe('the map of fog', async () => {
  const terrain = new Terrain(atlas, makeKernel(await compileKernel(), atlas));
  // Wet mountains, as the small atlas has them.
  const hills = everywhere(6000).filter((d) => {
    const e = terrain.evaluate(d[0], d[1], d[2], 2000);
    return e.height > 200 && e.height < 2000 && e.mountain > 0.4 && e.precipitation > 1 && e.temperature > 8;
  });
  const maps = hills.slice(0, 4).map((d) => mapFog(terrain, d));
  const read = (m: FogMap, d: Vec3) => {
    const s = 6_371_000 / dot(d, m.center);
    const at = (axis: Vec3) => ((dot(d, axis) * s) / FOG_REACH * 0.5 + 0.5) * FOG_TEXELS - 0.5;
    const [x, y] = [at(m.x), at(m.y)];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const px = (a: number, b: number, c: number) => m.data[(b * FOG_TEXELS + a) * 2 + c];
    return [0, 1].map((c) => (px(i, j, c) * (1 - x + i) + px(i + 1, j, c) * (x - i)) * (1 - y + j) + (px(i, j + 1, c) * (1 - x + i) + px(i + 1, j + 1, c) * (x - i)) * (y - j));
  };

  it('fills valleys and leaves out the heights', () => {
    expect(hills.length).toBeGreaterThan(3);
    for (const m of maps) {
      const under: number[] = [];
      const above: number[] = [];
      for (let k = 0; k < 900; k++) {
        const u = ((k % 30) / 29 - 0.5) * 1.4 * FOG_REACH / 6_371_000;
        const v = (Math.floor(k / 30) / 29 - 0.5) * 1.4 * FOG_REACH / 6_371_000;
        const d = normalize([0, 1, 2].map((c) => m.center[c] + u * m.x[c] + v * m.y[c]) as Vec3);
        const [floor, depth] = read(m, d);
        const { height } = terrain.evaluate(d[0], d[1], d[2], 100);
        expect(depth).toBeLessThan(260);
        (depth > 10 && height < floor + depth ? under : above).push(height);
      }
      expect(under.length).toBeGreaterThan(20);
      expect(above.length).toBeGreaterThan(200);
      const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
      expect(mean(above) - mean(under)).toBeGreaterThan(80);
    }
  });

  it('shows a valley alike from wherever it is made', () => {
    for (const m of maps) {
      const other = mapFog(terrain, normalize([0, 1, 2].map((c) => m.center[c] + 0.0021 * m.x[c] - 0.0014 * m.y[c]) as Vec3));
      const off: number[] = [];
      for (let k = 0; k < 400; k++) {
        const d = normalize([0, 1, 2].map((c) => m.center[c] + (((k % 20) - 9.5) * m.x[c] + (Math.floor(k / 20) - 9.5) * m.y[c]) * 0.0003) as Vec3);
        const [a, b] = [read(m, d), read(other, d)];
        off.push(Math.abs(a[0] + a[1] - b[0] - b[1]));
      }
      off.sort((a, b) => a - b);
      expect(off[200]).toBeLessThan(12);
      expect(off[380]).toBeLessThan(45);
    }
  });

  it('has none over the sea or the desert', () => {
    const quiet = everywhere(4000).filter((d) => {
      const e = terrain.evaluate(d[0], d[1], d[2], 2000);
      return e.height < -2500 || (e.height > 100 && e.precipitation < 0.08);
    });
    expect(quiet.length).toBeGreaterThan(100);
    for (const d of [quiet[5], quiet[quiet.length >> 1], quiet[quiet.length - 5]]) {
      const m = mapFog(terrain, d);
      const middle = m.data[((FOG_TEXELS >> 1) * FOG_TEXELS + (FOG_TEXELS >> 1)) * 2 + 1];
      expect(middle).toBeLessThan(6);
    }
  });
});

describe('the cover of low clouds as the page knows it', () => {
  it('has the faces of the cube where the graphics chip has them', () => {
    const n = 32;
    const toDir = (f: number, s: number, t: number) => normalize([[1, -t, -s], [-1, -t, s], [s, 1, t], [s, -1, -t], [s, -t, 1], [-s, -t, -1]][f] as Vec3);
    const cover = (d: Vec3) => 0.5 + 0.2 * d[0] - 0.15 * d[1] + 0.1 * d[2];
    const faces = Array.from({ length: 6 }, (_, f) => {
      const texels = new Uint8Array(n * n * 4);
      for (let i = 0; i < n * n; i++) texels[i * 4] = 255 - (texels[i * 4 + 2] = 255 - Math.round(255 * cover(toDir(f, (2 * ((i % n) + 0.5)) / n - 1, (2 * (Math.floor(i / n) + 0.5)) / n - 1))));
      return texels;
    });
    const map = new CoverMap(faces, n);
    for (const d of everywhere(500)) {
      const here = map.at(d);
      expect(Math.abs(here.cover - cover(d))).toBeLessThan(0.02);
      expect(Math.abs(here.kind - (1 - cover(d)))).toBeLessThan(0.02);
    }
  });

  it('stays closed where it rains hard, however much is thinned', () => {
    expect(rainfall(0.6)).toBe(0);
    expect(rainfall(0.95)).toBe(1);
    expect(lowCover(1, 0.4)).toBeGreaterThan(0.75);
    let last = -1;
    for (let c = 0.02; c <= 1; c += 0.01) {
      expect(lowCover(c, 0.4)).toBeGreaterThan(last);
      last = lowCover(c, 0.4);
    }
  });
});
