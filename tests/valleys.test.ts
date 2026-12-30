import { describe, expect, it } from 'vitest';
import { cross, normalize, type Vec3 } from '../src/core/math';
import { KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE } from '../src/world/atlas/format';
import type { Drainage } from '../src/world/atlas/hydrology';
import { settle } from '../src/world/atlas/riverLevels';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { Terrain } from '../src/world/terrain';
import { alongAxis, smallAtlas, withoutRivers } from './fixtures';

const RADIUS = 6_371_000;

describe('river levels', () => {
  /** One river: vertex 0 lies at the coast, each further one upstream of the last. */
  const river = (filled: number[], ground: number[], lakes: Record<number, number> = {}) => {
    const n = filled.length;
    const lake = new Float32Array(n + 1).fill(NO_LAKE);
    for (const [k, v] of Object.entries(lakes)) lake[Number(k)] = v;
    // The last vertex is the sea.
    const ocean = new Uint8Array(n + 1);
    ocean[n] = 1;
    const drain = {
      order: Int32Array.from({ length: n }, (_, i) => i), orderCount: n, receiver: Int32Array.from({ length: n + 1 }, (_, i) => (i === n ? -1 : i ? i - 1 : n)),
      filled: Float32Array.from([...filled, 0]),
    } as unknown as Drainage;
    return [...settle(drain, lake, ocean, Int32Array.from({ length: n + 1 }, (_, i) => (i < n ? i : -1)), Float32Array.from(ground)).level].slice(0, n);
  };

  it('follow the ground down where the atlas is too high', () => {
    const level = river([50, 600, 900, 1500], [Infinity, 200, 1000, 1400]);
    expect(level[1]).toBeCloseTo(240);
    expect(level[2]).toBeCloseTo(900);
    expect(level[3]).toBeCloseTo(1440);
  });

  it('cut through high ground further down instead of running uphill', () => {
    const level = river([700, 800, 900, 1000], [650, 780, 100, 990]);
    for (let i = 1; i < level.length; i++) expect(level[i]).toBeGreaterThanOrEqual(level[i - 1]);
    // Everything below the dip at the third vertex has to go below it.
    expect(level[2]).toBeCloseTo(140);
    expect(level[0]).toBeLessThanOrEqual(140);
  });

  it('never drop below the lake or the sea they feed', () => {
    const level = river([300, 500, 800, 900], [-900, 400, -500, 700], { 1: 500 });
    expect(level[1]).toBeCloseTo(500);
    expect(level[2]).toBeGreaterThan(500);
    expect(level[3]).toBeGreaterThan(500);
    expect(level[0]).toBeGreaterThan(0);
  });
});

describe('rivers and the water they cross', () => {
  const module = compileKernel();
  const atlas = smallAtlas('meridian', 128, module);
  const { rivers } = atlas;
  const dry = withoutRivers(atlas);
  const level = (o: number) => rivers[o + KNOT.level];

  it('do not stand on dams', () => {
    let places = 0;
    let high = 0;
    let dams = 0;
    let walls = 0;
    for (let o = 0; o < rivers.length; o += 3 * RIVER_STRIDE) {
      for (let s = 0; s < RIVER_POINTS - 1; s++) {
        const k = o + s * KNOT.size;
        // Deltas build land into the sea on purpose.
        if (rivers[k + KNOT.built] > 0 || rivers[k + KNOT.size + KNOT.built] > 0) continue;
        alongAxis(atlas, k, 4).forEach((p, i) => {
          places++;
          const z = level(k) + ((level(k + KNOT.size) - level(k)) * (i + 0.5)) / 4;
          if (z < 20) return;
          const g = dry.unwarp(p);
          const v = dry.evaluate(g[0], g[1], g[2], 400);
          high++;
          if (v.wet && z > v.waterLevel + 20) dams++;
          if (z > Math.max(0, v.surface) + 100) walls++;
        });
      }
    }
    expect(high).toBeGreaterThan(20_000);
    expect(dams / places).toBeLessThan(0.001);
    expect(walls / places).toBeLessThan(0.02);
  });

  it('agree on their level where they meet', () => {
    const met = new Map<string, number>();
    let count = 0;
    for (let o = 0; o < rivers.length; o += RIVER_STRIDE) {
      for (const k of [o, o + (RIVER_POINTS - 1) * KNOT.size]) {
        const place = [0, 1, 2].map((q) => rivers[k + q].toFixed(6)).join();
        const other = met.get(place);
        if (other === undefined) met.set(place, level(k));
        else {
          count++;
          expect(Math.abs(level(k) - other)).toBeLessThan(0.1);
        }
      }
    }
    expect(count).toBeGreaterThan(1000);
  });
});

describe('mountain valleys', () => {
  const atlas = smallAtlas('meridian');
  const terrain = new Terrain(atlas, makeKernel(compileKernel(), atlas));
  const STEP = 60;
  const REACH = 9000;
  /** Height profiles straight across rivers with high ground beside them. */
  const profiles: { height: Float64Array; wet: boolean[] }[] = [];
  const { rivers } = atlas;
  const reaches = rivers.length / RIVER_STRIDE;
  for (let k = 0; k < reaches; k++) {
    const o = k * RIVER_STRIDE + 2 * KNOT.size;
    const a = normalize([rivers[o], rivers[o + 1], rivers[o + 2]]);
    const b = normalize([rivers[o + KNOT.size], rivers[o + KNOT.size + 1], rivers[o + KNOT.size + 2]]);
    // Rivers live in displaced coordinates; walking back is not needed, as any line will do
    // that comes across one.
    const w = terrain.warp(a[0], a[1], a[2]);
    const p = normalize([2 * a[0] - w[0], 2 * a[1] - w[1], 2 * a[2] - w[2]]);
    const across = normalize(cross(p, [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec3));
    const n = (2 * REACH) / STEP + 1;
    const height = new Float64Array(n);
    const wet: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const s = (i * STEP - REACH) / RADIUS;
      const d = normalize([p[0] + across[0] * s, p[1] + across[1] * s, p[2] + across[2] * s]);
      const g = terrain.evaluate(d[0], d[1], d[2], STEP);
      height[i] = g.height;
      wet.push(g.height < g.waterLevel);
    }
    const bed = wet.indexOf(true);
    if (bed < 0) continue;
    const near = height.slice(Math.max(0, bed - 50), bed + 50);
    if (Math.max(...near) - height[bed] > 500) profiles.push({ height, wet });
  }

  const at = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

  it('were found', () => expect(profiles.length).toBeGreaterThan(500));

  it('have sides that rock can hold', () => {
    const steepest = profiles.map(({ height }) => {
      let most = 0;
      for (let i = 3; i < height.length; i++) most = Math.max(most, Math.abs(height[i] - height[i - 3]) / (3 * STEP));
      return (Math.atan(most) * 180) / Math.PI;
    }).sort((a, b) => a - b);
    expect(at(steepest, 0.98)).toBeLessThan(71);
    expect(at(steepest, 0.995)).toBeLessThan(75);
    // Waterfalls and the gorges below them.
    expect(at(steepest, 1)).toBeLessThan(82);
  });

  it('do not carry their rivers along the top of a wall', () => {
    const above = profiles.map(({ height, wet }) => {
      let most = 0;
      wet.forEach((w, i) => {
        if (!w) return;
        // Water, with ground much lower within a kilometre on either side.
        const around = height.slice(Math.max(0, i - 16), i + 17);
        most = Math.max(most, height[i] - Math.min(...around));
      });
      return most;
    }).sort((a, b) => a - b);
    // A deeper valley may lie right beside a few of them.
    expect(at(above, 0.8)).toBeLessThan(20);
    expect(at(above, 0.9)).toBeLessThan(150);
  });
});
