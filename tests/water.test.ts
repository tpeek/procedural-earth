import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { enuBasis, latLonToDir } from '../src/core/geo';
import { dot, length, type Vec3 } from '../src/core/math';
import { createGlobals, type Globals } from '../src/render/globals';
import { DETAIL_PERIOD, FINE_PERIOD, fit, NOISE_CELLS } from '../src/render/noiseTexture';
import { createTerrainMaterials } from '../src/render/terrainMaterial';
import { Sea } from '../src/render/water/sea';
import { SURF, SWELL, UNSEEN, WAVES, WAVES_LOST } from '../src/render/water/waves';
import { Wind } from '../src/render/wind';
import { mapShore, openness, SHORE_REACH, SHORE_TEXELS, sweepDistances, type ShoreMap } from '../src/world/shoreMap';
import { Terrain } from '../src/world/terrain';
import { buildTile } from '../src/world/tileBuilder';
import { smallAtlas } from './fixtures';

const atlas = smallAtlas('meridian');
const terrain = new Terrain(atlas);
const R = terrain.radius;
const half = (h: number) => {
  const e = (h >> 10) & 31;
  const f = h & 1023;
  return (h >> 15 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -14 * (f / 1024));
};
const texel = (m: ShoreMap, i: number, j: number) => [0, 1, 2, 3].map((k) => half(m.data[(j * SHORE_TEXELS + i) * 4 + k]));
/** Unit vector to a texel of a map. */
const place = (m: ShoreMap, reach: number, i: number, j: number): Vec3 => {
  const a = (((i + 0.5) / SHORE_TEXELS) * 2 - 1) * (reach / R);
  const b = (((j + 0.5) / SHORE_TEXELS) * 2 - 1) * (reach / R);
  const p = [0, 1, 2].map((k) => m.center[k] + m.x[k] * a + m.y[k] * b) as Vec3;
  const l = length(p);
  return p.map((v) => v / l) as Vec3;
};
/** Maps with a shore through the middle, found by walking the planet until land meets water. */
const coasts = (() => {
  const found: Vec3[] = [];
  for (let lat = -50; lat <= 50 && found.length < 4; lat += 12.5) {
    let last: Vec3 | null = null;
    let wasWet = false;
    for (let lon = -180; lon < 180 && found.length < 4; lon += 0.5) {
      const p = latLonToDir((lat * Math.PI) / 180, (lon * Math.PI) / 180);
      const { wet } = terrain.evaluate(p[0], p[1], p[2], 48);
      if (last && wet !== wasWet) {
        let [a, b] = [last, p];
        for (let k = 0; k < 14; k++) {
          const m = [0, 1, 2].map((n) => a[n] + b[n]) as Vec3;
          const l = length(m);
          const mid = m.map((v) => v / l) as Vec3;
          if (terrain.evaluate(mid[0], mid[1], mid[2], 48).wet === wasWet) a = mid;
          else b = mid;
        }
        found.push(a);
        break;
      }
      last = p;
      wasWet = wet;
    }
  }
  return found;
})();

describe('distances to the shore', () => {
  it('grow by a metre a metre in every direction', () => {
    const n = 41;
    const step = 5;
    const d = new Float32Array(n * n).fill(Infinity);
    // A point in the middle, with its neighbours known.
    for (const [i, j] of [[20, 20], [19, 20], [21, 20], [20, 19], [20, 21], [19, 19], [21, 21], [19, 21], [21, 19]]) d[j * n + i] = step * Math.hypot(i - 20, j - 20);
    sweepDistances(d, n, step);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) expect(Math.abs(d[j * n + i] - step * Math.hypot(i - 20, j - 20))).toBeLessThan(step * 1.6);
  });

  it('are known on real coasts', () => expect(coasts.length).toBeGreaterThan(2));

  it.each(SHORE_REACH)('tell water from land, %i m around', (reach) => {
    for (const at of coasts) {
      const m = mapShore(terrain, at, reach);
      expect(m.shore && m.wet).toBe(true);
      const step = (2 * reach) / SHORE_TEXELS;
      let wrong = 0;
      let asked = 0;
      for (let j = 4; j < SHORE_TEXELS; j += 9) {
        for (let i = 4; i < SHORE_TEXELS; i += 9) {
          const [away] = texel(m, i, j);
          if (Math.abs(away) < 1.5 * step) continue;
          const p = place(m, reach, i, j);
          asked++;
          if (terrain.evaluate(p[0], p[1], p[2], step).wet !== away > 0) wrong++;
        }
      }
      expect(asked).toBeGreaterThan(50);
      expect(wrong).toBe(0);
    }
  });

  it('point away from the shore with a unit vector', () => {
    const m = mapShore(terrain, coasts[0], SHORE_REACH[0]);
    let uphill = 0;
    let asked = 0;
    for (let j = 8; j < SHORE_TEXELS - 8; j += 5) {
      for (let i = 8; i < SHORE_TEXELS - 8; i += 5) {
        const [away, x, y] = texel(m, i, j);
        if (Math.abs(away) > 150) continue;
        expect(Math.hypot(x, y)).toBeCloseTo(1, 1);
        asked++;
        if (texel(m, Math.round(i + 5 * x), Math.round(j + 5 * y))[0] > away) uphill++;
      }
    }
    expect(uphill / asked).toBeGreaterThan(0.93);
  });

  it('agree between maps around different places', () => {
    const [at] = coasts;
    const reach = SHORE_REACH[0];
    const { east } = enuBasis(at);
    const beside = [0, 1, 2].map((k) => at[k] + east[k] * (160 / R)) as Vec3;
    const l = length(beside);
    const a = mapShore(terrain, at, reach);
    const b = mapShore(terrain, beside.map((v) => v / l) as Vec3, reach);
    // Twenty texels of 8 m farther east.
    for (let j = 30; j < 98; j += 6) {
      for (let i = 40; i < 98; i += 6) {
        const [here] = texel(a, i, j);
        if (Math.abs(here) < 100) expect(Math.abs(here - texel(b, i - 20, j)[0])).toBeLessThan(9);
      }
    }
  });

  it('are left out where there is no water', () => {
    let dry: Vec3 | null = null;
    for (let lon = -180; lon < 180 && !dry; lon += 3) {
      const p = latLonToDir(0.4, (lon * Math.PI) / 180);
      const s = terrain.evaluate(p[0], p[1], p[2], 5000);
      if (!s.wet && s.height > 900) dry = p;
    }
    expect(dry).not.toBeNull();
    const m = mapShore(terrain, dry!, SHORE_REACH[0]);
    if (!m.wet) expect(m.shore).toBe(false);
    for (let i = 0; i < SHORE_TEXELS; i += 8) expect(texel(m, i, i).every(Number.isFinite)).toBe(true);
  });
});

describe('waves', () => {
  it('are high on the ocean and low on a pond', () => {
    expect(openness(0)).toBe(0);
    expect(openness(300)).toBe(0);
    expect(openness(3000)).toBeGreaterThan(0.2);
    expect(openness(3000)).toBeLessThan(0.6);
    expect(openness(38_400)).toBeCloseTo(1, 5);
    const m = mapShore(terrain, coasts[0], SHORE_REACH[1]);
    for (let i = 0; i < SHORE_TEXELS; i += 5) {
      const open = texel(m, i, SHORE_TEXELS - 1 - i)[3];
      expect(open).toBeGreaterThanOrEqual(0);
      expect(open).toBeLessThanOrEqual(1);
    }
  });

  const nobody = { shore: () => new Promise<ShoreMap>(() => {}) };
  const at = (lat: number, lon: number, r = R + 100) => latLonToDir((lat * Math.PI) / 180, (lon * Math.PI) / 180).map((v) => v * r) as Vec3;

  it('run with the wind, which turns with the latitude', () => {
    const globals = createGlobals(R);
    const wind = new Wind(globals);
    const eastward = (lat: number) => {
      const eye = at(lat, 30);
      wind.update(eye, 0.1);
      const w = globals.uWind.value.toArray() as Vec3;
      expect(length(w)).toBeCloseTo(1, 6);
      expect(Math.abs(dot(w, eye)) / R).toBeLessThan(1e-9);
      return dot(w, enuBasis(eye.map((v) => v / length(eye)) as Vec3).east);
    };
    expect(eastward(15)).toBeLessThan(-0.8);
    expect(eastward(-15)).toBeLessThan(-0.8);
    expect(eastward(48)).toBeGreaterThan(0.8);
    expect(eastward(-48)).toBeGreaterThan(0.8);
    expect(eastward(75)).toBeLessThan(-0.5);
  });

  it('are out of sight before the shader leaves them out', () => {
    for (const w of SWELL) expect(w.length / WAVES_LOST).toBeLessThanOrEqual(2.5);
    // Slopes of the open sea in a fresh breeze, after Cox and Munk.
    expect(UNSEEN.chop + UNSEEN.swell).toBeGreaterThan(0.02);
    expect(UNSEEN.chop + UNSEEN.swell).toBeLessThan(0.04);
  });

  it('do not jump when their clock starts over', () => {
    const waves = 3600 / SURF.period;
    expect(waves).toBeCloseTo(Math.round(waves), 9);
    expect(Math.round(waves) % WAVES).toBe(0);
  });

  it('stay where they are when the camera moves, and move on with time', () => {
    const globals = createGlobals(R);
    const wind = new Wind(globals);
    const sea = new Sea(globals, R, nobody);
    const a = at(20, 40);
    wind.update(a, 0);
    sea.update(a, 100, 0);
    const before = globals.uSwell.value.map((v) => v.clone());
    const { east } = enuBasis(a.map((v) => v / length(a)) as Vec3);
    const b = a.map((v, k) => v + 25 * east[k]) as Vec3;
    wind.update(b, 0);
    sea.update(b, 100, 0);
    const turns = (x: number) => Math.abs(Math.sin(x / 2));
    globals.uSwell.value.forEach((now, i) => {
      // The same spot of the sea, 25 m behind the camera now.
      const rel = a.map((v, k) => v - b[k]);
      expect(turns(now.x * rel[0] + now.y * rel[1] + now.z * rel[2] + now.w - before[i].w)).toBeLessThan(0.01);
      expect(Math.hypot(now.x, now.y, now.z)).toBeCloseTo((2 * Math.PI) / SWELL[i].length, 6);
    });
    const still = globals.uSwell.value.map((v) => v.w);
    sea.update(b, 100, 0.5);
    globals.uSwell.value.forEach((now, i) => expect(turns(now.w - still[i])).toBeGreaterThan(0.1));
    sea.dispose();
  });

  it('ask for a map of the shore only near the ground, and once at a time', async () => {
    const asked: number[] = [];
    const answers: ((m: ShoreMap) => void)[] = [];
    const globals = createGlobals(R);
    const sea = new Sea(globals, R, { shore: (_, reach) => new Promise((done) => { asked.push(reach); answers.push(done); }) });
    const eye = at(20, 40);
    sea.update(eye, 50_000, 0.1);
    expect(asked).toEqual([]);
    expect(sea.settled).toBe(true);
    sea.update(eye, 5000, 0.1);
    sea.update(eye, 5000, 0.1);
    expect(asked).toEqual([SHORE_REACH[1]]);
    sea.update(eye, 100, 0.1);
    expect(asked).toEqual([SHORE_REACH[1], SHORE_REACH[0]]);
    expect(sea.settled).toBe(false);
    const up = eye.map((v) => v / length(eye)) as Vec3;
    asked.forEach((reach, k) => answers[k](mapShore(terrain, up, reach)));
    await Promise.resolve();
    await Promise.resolve();
    sea.update(eye, 100, 0.1);
    expect(sea.settled).toBe(true);
    expect(asked).toHaveLength(2);
    sea.dispose();
    expect(globals.uShoreMap.value).toBeNull();
  });
});

describe('dry tiles', () => {
  it('are those without open water on them or right beside them', () => {
    const found = [0, 0];
    for (let face = 0; face < 6; face++) for (let k = 0; k < 6; k++) {
      const tile = buildTile(terrain, { face, level: 9, ix: 40 + 80 * k, iy: 300 - 45 * k }, { quads: 16, texels: 32 });
      const heights = Array.from({ length: 33 * 33 }, (_, i) => half(tile.data[i * 4 + 2]));
      // One height everywhere, above the water, keeps a shader without water from differing at all.
      if (tile.dry) expect(heights.every((h) => h > 0 && h === heights[0])).toBe(true);
      if (heights.some((h) => h <= 0)) expect(tile.dry).toBe(false);
      found[+tile.dry]++;
    }
    expect(Math.min(...found)).toBeGreaterThan(3);
  });
  it('are drawn without anything that only water needs', () => {
    const { wet, far, dry } = createTerrainMaterials({} as Globals, { value: 1 });
    expect([wet, far, dry].map((m) => Object.keys(m.defines))).toEqual([['WATER', 'WAVES'], ['WATER'], []]);
  });
});

describe('the noise that tiles share', () => {
  const joins = (lambda: number) => {
    const waves = (lambda <= 16 ? FINE_PERIOD : DETAIL_PERIOD) / (lambda * NOISE_CELLS);
    expect(Math.abs(waves - Math.round(waves)), `${lambda} m`).toBeLessThan(1e-3);
  };
  it('joins at every wavelength, and hardly changes any', () => {
    for (const lambda of [0.022, 0.07, 0.31, 0.4, 0.9, 1.3, 1.7, 2.6, 2.7, 4, 5.3, 8, 9, 14, 16, 32, 90, 180, 260, 700]) {
      joins(+fit(lambda));
      expect(Math.abs(+fit(lambda) / lambda - 1)).toBeLessThan(0.15);
    }
  });
  it('is read at no other wavelength', () => {
    const { wet, dry } = createTerrainMaterials({} as Globals, { value: 1 });
    const cover = readFileSync('src/render/cover/coverMaterial.ts', 'utf8');
    expect(cover).not.toMatch(/rough\(local, [\d.]+\)/);
    for (const m of [wet, dry]) {
      const read = [...(m.vertexShader + m.fragmentShader).matchAll(/\bdetail\(([\d.]+)\)/g)].map((x) => +x[1]);
      expect(read.length).toBeGreaterThan(15);
      read.forEach(joins);
    }
  });
});
