import { describe, expect, it } from 'vitest';
import { faceToDir } from '../src/core/cubeSphere';
import { CH, CHANNELS, NO_LAKE } from '../src/world/atlas/format';
import { CubeGrid } from '../src/world/atlas/grid';
import { findOcean, routeWater } from '../src/world/atlas/hydrology';
import { biomeName, shadeSurface } from '../src/world/surface';
import { Terrain } from '../src/world/terrain';
import { smallAtlas } from './fixtures';

/** A round island whose rivers follow the grid. Every vertex adds 3 m³/s, and one of open water
 *  loses `loss`. `height` gets the distance from the middle and the place along two axes. */
function island(loss: number, height: (r: number, x: number, y: number) => number) {
  const grid = new CubeGrid(64);
  const c = grid.ids[32 * 65 + 32];
  const away = new Float32Array(grid.count);
  const z = new Float32Array(grid.count);
  const mid = grid.pos.slice(c * 3, c * 3 + 3);
  const [u, v] = [[mid[1], mid[2], mid[0]], [mid[2], mid[0], mid[1]]];
  for (let i = 0; i < grid.count; i++) {
    const along = (axis: ArrayLike<number>) => [0, 1, 2].reduce((s, k) => s + grid.pos[i * 3 + k] * axis[k], 0);
    const r = (away[i] = Math.acos(Math.min(1, along(mid))));
    z[i] = r < 0.4 ? height(r, along(u), along(v)) : 500 - 3000 * (r - 0.4);
  }
  const ocean = findOcean(grid, z, 60);
  const all = (value: number) => new Float32Array(grid.count).fill(value);
  return { grid, c, away, z, ocean, ...routeWater(grid, z, ocean, all(3), all(loss), 1) };
}

const bowl = (loss: number) => island(loss, (r) => 200 + 300 * (r / 0.4) ** 2);

describe('lakes', () => {
  it('follow the ground, whichever way their rivers run', () => {
    const { away, z, c, level, drain, flow } = bowl(0);
    const wet = Array.from(away.keys()).filter((i) => level[i] !== NO_LAKE && z[i] < level[i]);
    const farthest = Math.max(...wet.map((i) => away[i]));
    const vertex = Math.PI / 2 / 64;
    const full = Array.from(away.keys()).filter((i) => away[i] <= farthest).length;
    expect(farthest).toBeGreaterThan(5 * vertex);
    expect(wet.length / full).toBeGreaterThan(0.8);
    // Whatever stays dry inside the bowl lies above the water, except the way out.
    const dry = Array.from(away.keys()).filter((i) => away[i] < 0.38 && !wet.includes(i));
    expect(dry.filter((i) => z[i] < level[c] + 1).length).toBeLessThan(dry.length * 0.05);
    // A river leaves the lake at its level and carries the water of the bowl to the sea.
    expect(Math.abs(drain.filled[c] - level[c])).toBeLessThan(1);
    let end = c;
    while (level[end] !== NO_LAKE && z[end] < level[end]) end = drain.receiver[end];
    const inside = Array.from(away).filter((r) => r < 0.36).length;
    expect(flow[end] / 3).toBeGreaterThan(inside * 0.7);
    // Deep enough that hills do not fill it.
    expect(level[c] - z[c]).toBeGreaterThan(50);
  });

  it('shrink in dry country until the air takes no more than the rivers bring', () => {
    const fresh = bowl(0);
    const { grid, c, away, z, ocean, level, salt, drain, flow } = bowl(60);
    const vertices = Array.from(away.keys());
    const under = (b: typeof fresh) => vertices.filter((i) => b.level[i] !== NO_LAKE && b.z[i] < b.level[i]);
    const wet = under({ ...fresh, z, level });
    expect(fresh.salt.some((v) => v > 0)).toBe(false);
    expect(wet.length).toBeLessThan(under(fresh).length / 2);
    // Every river of the bowl ends in the lake. One vertex more would lose more than they bring.
    const ends = vertices.filter((i) => !ocean[i] && drain.receiver[i] < 0);
    expect(ends).toEqual(wet);
    const inflow = ends.reduce((sum, i) => sum + flow[i], 0);
    expect(inflow / 3).toBeGreaterThan(vertices.filter((i) => away[i] < 0.36).length * 0.9);
    expect(wet.length * 60).toBeLessThan(inflow * 1.1);
    expect((wet.length + 1) * 60).toBeGreaterThan(inflow * 0.8);
    // Around it lies a flat, just above the water and a vertex or so wide.
    const flat = vertices.filter((i) => salt[i] > 0 && !wet.includes(i));
    expect(flat.length).toBeGreaterThan(wet.length / 2);
    expect(flat.length).toBeLessThan(10 + 5 * Math.sqrt(wet.length));
    for (const i of flat) {
      expect(z[i] - level[c]).toBeGreaterThan(2);
      expect(z[i] - level[c]).toBeLessThan(9);
    }
    // The rest of the old bed lies higher, and does not know the lake unless it touches it.
    for (const i of vertices) {
      if (away[i] > 0.36 || salt[i] > 0) continue;
      expect(z[i] - level[c]).toBeGreaterThan(10);
      const touches = [0, 1, 2, 3, 4, 5, 6, 7].some((k) => wet.includes(grid.nbr[i * 8 + k]));
      expect(level[i] !== NO_LAKE).toBe(touches);
    }
  });

  it('get nothing from salt lakes further up the same valley', () => {
    // A valley that falls along x, with a pit in its upper and another in its lower half.
    const pit = (x: number, y: number, at: number) => 260 * Math.exp(-((x - at) ** 2 + y * y) / 0.012);
    const { z, level, drain, flow } = island(100, (_, x, y) => 900 - 900 * x + 900 * Math.abs(y) - pit(x, y, -0.12) - pit(x, y, 0.2));
    const wet = Array.from(z.keys()).filter((i) => level[i] !== NO_LAKE && z[i] < level[i]);
    const lakes = [...new Set(wet.map((i) => level[i]))].sort((a, b) => b - a).map((height) => {
      const own = new Set(wet.filter((i) => level[i] === height));
      const entering = Array.from(z.keys()).reduce((sum, i) => sum + (!own.has(i) && own.has(drain.receiver[i]) ? flow[i] : 0), 0);
      return { lost: own.size * 100, inflow: entering + own.size * 3 };
    });
    expect(lakes.length).toBe(2);
    // Were the upper one to pass its water on, the lower one would be far too large.
    expect(lakes[0].inflow).toBeGreaterThan(lakes[1].inflow * 0.6);
    for (const { lost, inflow } of lakes) {
      expect(lost).toBeGreaterThan(inflow * 0.7);
      expect(lost).toBeLessThan(inflow * 1.15);
    }
  });

  it('take water from the rivers below them', () => {
    /** The largest river that reaches the sea. */
    const mouth = ({ away, ocean, flow, drain }: ReturnType<typeof bowl>) =>
      Math.max(...Array.from(away.keys()).map((i) => (!ocean[i] && drain.receiver[i] >= 0 && ocean[drain.receiver[i]] ? flow[i] : 0)));
    const [plain, dry] = [bowl(0), bowl(2)];
    const water = Array.from(dry.away.keys()).filter((i) => dry.level[i] !== NO_LAKE && dry.z[i] < dry.level[i]).length;
    expect(water).toBeGreaterThan(200);
    expect(Math.abs(mouth(plain) - mouth(dry) - 2 * water)).toBeLessThan(5);
  });

  it('leave salt flats that are flat, dry and bare', () => {
    const terrain = new Terrain(smallAtlas('meridian', 128));
    const { fields, R } = terrain.atlas;
    const P = R + 3;
    let flats = 0;
    let [least, most] = [Infinity, 0];
    const relief: number[] = [];
    for (let o = P + 1; o < fields.length / CHANNELS - P - 1; o++) {
      const [i, j, f] = [o % P, Math.floor(o / P) % P, Math.floor(o / P / P)];
      if (i < 2 || j < 2 || i > P - 3 || j > P - 3 || !(fields[o * CHANNELS + CH.salt] > 0)) continue;
      const at = terrain.unwarp(faceToDir(f, -1 + (2 * (i - 1)) / R, -1 + (2 * (j - 1)) / R));
      const s = { ...terrain.evaluate(at[0], at[1], at[2], 100) };
      if (s.wet || s.salt < 0.9) continue;
      flats++;
      expect(biomeName(s)).toBe('Salt flat');
      expect(s.riparian < 0.01 || s.waterLevel > 0).toBe(true);
      least = Math.min(least, s.height - terrain.atlas.lake[o]);
      most = Math.max(most, s.height - terrain.atlas.lake[o]);
      // Heights along 10 km.
      const line = Array.from({ length: 20 }, (_, k) => terrain.evaluate(at[0] + 8e-5 * k * at[1], at[1] - 8e-5 * k * at[0], at[2], 100).height);
      relief.push(Math.max(...line) - Math.min(...line));
      const { r, g, b: blue } = shadeSurface({ ...s, riverCover: 0 }, 0.001, 100);
      expect(Math.min(r, g, blue)).toBeGreaterThan(0.4);
    }
    expect(flats).toBeGreaterThan(20);
    expect(least).toBeGreaterThan(0);
    expect(most).toBeLessThan(13);
    relief.sort((a, b) => a - b);
    expect(relief[flats >> 1]).toBeLessThan(1.2);
  }, 60_000);

  it('end where the ground rises, not where the grid does', () => {
    const a = smallAtlas('meridian', 128);
    const P = a.R + 3;
    const ground = (o: number) => a.fields[o * CHANNELS + CH.elevation];
    const under = (o: number) => a.lake[o] !== NO_LAKE && ground(o) < a.lake[o];
    let border = 0;
    let open = 0;
    let vertices = 0;
    let deep = 0;
    let unaware = 0;
    for (let o = P + 1; o < a.lake.length - P - 1; o++) {
      const [i, j] = [o % P, Math.floor(o / P) % P];
      if (i < 1 || j < 1 || i > P - 2 || j > P - 2 || !under(o)) continue;
      vertices++;
      if (a.lake[o] - ground(o) > 40) deep++;
      for (const q of [o - 1, o + 1, o - P, o + P]) {
        if (under(q) || ground(q) < 0) continue;
        border++;
        if (a.lake[q] === NO_LAKE) unaware++;
        if (ground(q) < a.lake[o] - 1) open++;
      }
    }
    // When lakes were strips along rivers, a sixth of their border was lower than the water.
    expect(vertices).toBeGreaterThan(150);
    expect(open / border).toBeLessThan(0.08);
    // Shores know their water, except where a valley drops away past the outlet. Most of the
    // floor is too deep for hills to fill.
    expect(unaware / border).toBeLessThan(0.18);
    expect(deep / vertices).toBeGreaterThan(0.5);
  }, 60_000);
});
