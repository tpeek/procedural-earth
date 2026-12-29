import { beforeAll, describe, expect, it } from 'vitest';
import { angleBetween } from '../src/core/math';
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
  it('put land kinds on land and lakes on water', () => {
    const places = settlePlaces(terrain, a.pois);
    expect(places.length).toBeGreaterThan(a.pois.length * 0.6);
    for (const p of places) {
      const s = terrain.evaluate(p.dir[0], p.dir[1], p.dir[2], 200);
      expect(s.wet, p.kind).toBe(p.kind === 'lake');
    }
  });

  it('are the same every time', () => {
    expect(settlePlaces(new Terrain(a), a.pois)).toEqual(settlePlaces(terrain, a.pois));
  });

  it('stay within reach of where the atlas put them', () => {
    for (const p of a.pois) expect(angleBetween(terrain.unwarp(p.dir), p.dir) * a.config.radius).toBeLessThan(90_000);
  });
});
