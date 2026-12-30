import { beforeAll, describe, expect, it } from 'vitest';
import { enuBasis } from '../src/core/geo';
import { addScaled, angleBetween, normalize } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { computePose, naturalFov, raySphere, screenRay } from '../src/nav/cameraModel';
import { frameDestination } from '../src/nav/discovery';
import type { Atlas } from '../src/world/atlas/format';
import { settlePlaces } from '../src/world/places';
import { Terrain } from '../src/world/terrain';
import { smallAtlas } from './fixtures';

let a: Atlas;
let terrain: Terrain;
beforeAll(() => {
  a = smallAtlas('test-world');
  terrain = new Terrain(a);
});

describe('destinations', () => {
  it('lie on dry land, those at lakes right on the shore', () => {
    const places = settlePlaces(terrain, a.pois);
    expect(places.length).toBeGreaterThan(a.pois.length * 0.6);
    for (const p of places) {
      const s = terrain.evaluate(p.dir[0], p.dir[1], p.dir[2], 200);
      expect(s.wet, p.kind).toBe(false);
      expect(p.facing !== undefined, p.kind).toBe(p.kind === 'lake');
      if (p.facing === undefined) continue;
      const { east, north } = enuBasis(p.dir);
      const wetAt = (metres: number) => {
        const r = metres / terrain.radius;
        const q = normalize(addScaled(addScaled(p.dir, east, r * Math.sin(p.facing!)), north, r * Math.cos(p.facing!)));
        return terrain.evaluate(q[0], q[1], q[2], 200).wet;
      };
      expect([500, 1000, 2000].map(wetAt)).toContain(true);
      expect(wetAt(-1500)).toBe(false);
    }
  });

  it('fill a fair part of the view: islands with land, lakes with land and water', () => {
    // As seen from above and from the side that the framing chose, over a plain sea level.
    let least = 1;
    for (const p of settlePlaces(terrain, a.pois)) {
      if (p.kind !== 'island' && p.kind !== 'lake' && !p.size) continue;
      const rng = new Rng(3);
      for (let i = 0; i < 6; i++) {
        const to = frameDestination(p, () => rng.next());
        const height = Math.max(0, terrain.evaluate(p.dir[0], p.dir[1], p.dir[2], 200).surface);
        const pose = computePose(to, terrain.radius + height);
        const lens = { tanHalfFov: Math.tan((naturalFov(to.range) * Math.PI) / 360), aspect: 1.6 };
        let [land, all] = [0, 0];
        for (let y = -0.95; y < 1; y += 0.1) {
          for (let x = -0.95; x < 1; x += 0.1) {
            const ray = screenRay(pose, lens, x, y);
            const t = raySphere(pose.eye, ray, terrain.radius + height);
            if (t < 0) continue;
            const q = normalize(addScaled(pose.eye, ray, t));
            all++;
            if (!terrain.evaluate(q[0], q[1], q[2], 200).wet) land++;
          }
        }
        least = Math.min(least, land / all);
        if (p.kind === 'lake') expect(land / all, 'land around a lake').toBeLessThan(0.97);
      }
    }
    expect(least).toBeGreaterThan(0.03);
  });

  it('are the same every time', () => {
    expect(settlePlaces(new Terrain(a), a.pois)).toEqual(settlePlaces(terrain, a.pois));
  });

  it('stay within reach of where the atlas put them', () => {
    for (const p of a.pois) expect(angleBetween(terrain.unwarp(p.dir), p.dir) * a.config.radius).toBeLessThan(90_000);
  });

  it('know the size of small islands only', () => {
    const islands = settlePlaces(terrain, a.pois).filter((p) => p.kind === 'island');
    expect(islands.length).toBeGreaterThan(0);
    for (const { size } of islands) if (size !== undefined) expect(size).toBeLessThanOrEqual(40_000);
    const { size, ...rest } = islands.find((p) => p.size)!;
    const [near, far] = [0, 0.999].map((r) => frameDestination({ ...rest, size: 5000 }, () => r).range);
    expect(near).toBeCloseTo(12_500, -1);
    expect(far / 25_000).toBeCloseTo(1, 1);
    // Without a size, or with a large one, the usual distance holds.
    expect(frameDestination(rest, () => 0).range).toBeCloseTo(60_000);
    expect(frameDestination({ ...rest, size: 39_000 }, () => 0).range).toBeCloseTo(60_000);
  });
});
