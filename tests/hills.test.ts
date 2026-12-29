import { describe, expect, it } from 'vitest';
import { enuBasis, latLonToDir } from '../src/core/geo';
import { addScaled, normalize } from '../src/core/math';
import { Terrain } from '../src/world/terrain';
import { smallAtlas } from './fixtures';
import { flower } from './flower';

// Where gullies used to run straight away from every summit: these scored 0.28 to 0.37.
const SITES = [[-22, -151], [-18, -148], [25, -15], [-31, 131]];

/** Mean slope from point to point 3 km apart, within 36 km of a site. */
function relief(terrain: Terrain, lat: number, lon: number): number {
  const c = latLonToDir((lat * Math.PI) / 180, (lon * Math.PI) / 180);
  const { east, north } = enuBasis(c);
  let sum = 0;
  for (let n = 0; n < 200; n++) {
    const r = 36_000 * Math.sqrt(n / 200);
    const [x, y] = [r * Math.cos(n * 2.39996), r * Math.sin(n * 2.39996)];
    const height = (dx: number, dy: number) =>
      terrain.evaluate(...normalize(addScaled(addScaled(c, east, (x + dx) / terrain.radius), north, (y + dy) / terrain.radius)), 300).height;
    const h = height(0, 0);
    sum += Math.hypot(height(3000, 0) - h, height(0, 3000) - h) / 3000;
  }
  return sum / 200;
}

describe('dry hills', () => {
  it('tells a flower from other valleys', () => {
    const fake = (vale: (x: number, y: number) => number) => {
      const c = latLonToDir(0, 0);
      const { east, north } = enuBasis(c);
      const at = (p: readonly number[], q: readonly number[]) => (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) * 6_371_000;
      return { radius: 6_371_000, evaluate: (x: number, y: number, z: number) => ({ vale: vale(at([x, y, z], east), at([x, y, z], north)) }) } as unknown as Terrain;
    };
    expect(flower(fake((x, y) => Math.cos(24 * Math.atan2(y, x))), 0, 0)).toBeGreaterThan(0.6);
    expect(flower(fake((x) => Math.cos(x / 400)), 0, 0)).toBeLessThan(0.1);
    // Rings are the opposite of a flower.
    expect(flower(fake((x, y) => Math.cos(Math.hypot(x, y) / 400)), 0, 0)).toBeLessThan(0.1);
  });

  it('do not all look like the same flower', () => {
    const terrain = new Terrain(smallAtlas('hills'));
    const scores = SITES.map(([lat, lon]) => flower(terrain, lat, lon));
    expect(Math.max(...scores)).toBeLessThan(0.24);
    expect(scores.reduce((a, b) => a + b, 0) / SITES.length).toBeLessThan(0.16);
  });

  it('are still hills', () => {
    // Flat ground has no flowers either.
    const terrain = new Terrain(smallAtlas('hills'));
    const slopes = SITES.map(([lat, lon]) => relief(terrain, lat, lon));
    expect(slopes.reduce((a, b) => a + b, 0) / SITES.length).toBeGreaterThan(0.0022);
  });
});
