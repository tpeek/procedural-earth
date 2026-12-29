import { describe, expect, it } from 'vitest';
import { TileNode, USE, type Use } from '../src/terrain/quadtree';
import { TileCache } from '../src/terrain/tileCache';
import { Flyer, HIGH, place, R } from './flyer';

const TOUR = [place(0.5, 0.3, 9000), place(0.7, 0.9, 40_000, 2), place(-0.2, 1.4, 4000, 4), place(0.1, 1.1, 2_500_000), place(-0.6, 2.9, 1500, 1)];

describe('tile cache', () => {
  for (const uploads of [5, 8]) {
    it(`keeps to its limit on a tour, taking in ${uploads} tiles per frame`, () => {
      const f = new Flyer(HIGH.cacheSize, uploads, place(0.3, 0.2, 1.7e7));
      expect(f.settle()).toBe(true);
      for (const to of [...TOUR, ...TOUR]) {
        f.nav.flyTo(to);
        while (f.nav.flight) f.step();
        expect(f.settle(), 'the view gets sharp').toBe(true);
      }
      expect(f.pool.made.length).toBeGreaterThan(3 * f.limit);
      expect(f.most).toBeLessThanOrEqual(f.limit + uploads);
    });
  }

  it('fetches a destination once, as far as there is room, and leaves the view alone', () => {
    for (const spare of [60, 200, 2000]) {
      const need = new Flyer(9999, 8, TOUR[0]);
      need.settle();
      const f = new Flyer(need.terrain.stats.resident + spare, 8, TOUR[0]);
      expect(f.settle()).toBe(true);
      // Look at one place, then hold still while another one loads. It needs some 300 tiles.
      for (let i = 0; i < 400; i++) f.step(TOUR[1]);
      const { resident } = f.terrain.stats;
      if (spare < 300) expect(resident).toBe(f.limit);
      else expect(resident).toBeGreaterThan(need.terrain.stats.resident + 200);
      const made = f.pool.made.length;
      for (let i = 0; i < 400; i++) f.step(TOUR[1]);
      expect(f.pool.made.length, 'nothing more').toBe(made);
      expect(f.terrain.settled).toBe(true);
      // Tiles that arrive get their slots just before others give theirs up.
      expect(f.most).toBeLessThanOrEqual(f.limit + 8);
      // Then another place, for which the first destination has to make way.
      for (let i = 0; i < 400; i++) f.step(TOUR[2]);
      expect(f.pool.made.length).toBeGreaterThan(made + Math.min(spare, 100) / 2);
      expect(f.most).toBeLessThanOrEqual(f.limit + 8);
    }
  });

  it('takes room back from the destination when the view needs it', () => {
    const f = new Flyer(300, 8, TOUR[0]);
    expect(f.settle()).toBe(true);
    for (let i = 0; i < 400; i++) f.step(TOUR[1]);
    expect(f.terrain.stats.resident).toBe(300);
    const made = f.pool.made.length;
    for (const heading of [0.2, 0.4, 0.6]) {
      f.nav.state.heading = heading;
      f.nav.snap();
      for (let i = 0; i < 200; i++) f.step(TOUR[1]);
      expect(f.terrain.settled).toBe(true);
    }
    expect(f.pool.made.length).toBeGreaterThan(made + 20);
    expect(f.most).toBeLessThanOrEqual(f.limit + 8);
  });

  it('gives a view all it needs beyond the limit, then shrinks again', () => {
    const f = new Flyer(120, 8, TOUR[0]);
    expect(f.settle()).toBe(true);
    expect(f.terrain.stats.resident).toBeGreaterThan(120);
    f.nav.flyTo(place(0.3, 0.2, 1.7e7));
    while (f.nav.flight) f.step();
    expect(f.settle()).toBe(true);
    for (let i = 0; i < 30; i++) f.step();
    expect(f.terrain.stats.resident).toBeLessThanOrEqual(120);
  });

  it('turns back without waiting', () => {
    const f = new Flyer(HIGH.cacheSize, 8, TOUR[0]);
    const look = (heading: number) => {
      f.nav.state.heading = heading;
      f.nav.snap();
      expect(f.settle()).toBe(true);
      return f.pool.made.length;
    };
    const first = look(0);
    const made = look(0.4);
    expect(made).toBeGreaterThan(first);
    expect(look(0)).toBe(made);
  });
});

describe('what the cache lets go', () => {
  const FRAME = 100;
  /** A chain of loaded tiles below one face, each used as told; the first two levels stay. */
  const chain = (uses: [use: Use, lastUsed: number][], limit: number) => {
    const cache = new TileCache(limit);
    let node = new TileNode({ face: 0, level: 0, ix: 0, iy: 0 }, null, R);
    const all = [node, (node = node.split()[0])];
    for (const [use, last] of uses) {
      node = node.split()[0];
      node.touch(last, use);
      all.push(node);
    }
    for (const n of all) {
      n.state = 'ready';
      cache.tiles.add(n);
    }
    return { cache, all };
  };
  /** Separate tiles side by side instead: sixteen of level 2, used as told. */
  const row = (uses: [use: Use, lastUsed: number][], limit: number) => {
    const cache = new TileCache(limit);
    const root = new TileNode({ face: 0, level: 0, ix: 0, iy: 0 }, null, R);
    const tiles = root.split().flatMap((n) => n.split()).slice(0, uses.length);
    tiles.forEach((n, i) => {
      n.touch(uses[i][1], uses[i][0]);
      n.state = 'ready';
      cache.tiles.add(n);
    });
    return { cache, tiles };
  };

  it('is old tiles first, oldest before newer, then neighbours, then the destination, never the view', () => {
    const uses: [Use, number][] = [[USE.view, FRAME], [USE.ahead, FRAME], [USE.beside, FRAME], [USE.view, 50], [USE.beside, 40], [USE.ahead, 60]];
    const order = [4, 3, 5, 2, 1];
    for (let limit = 6; limit >= 0; limit--) {
      const { cache, tiles } = row(uses, limit);
      // One old tile more than strictly needed goes along, as small limits round down.
      const gone = cache.clear(FRAME).map((n) => tiles.indexOf(n));
      const over = 6 - limit;
      const old = Math.min(3, over ? 6 - Math.floor(limit * 0.92) : 0);
      expect(gone).toEqual(order.slice(0, Math.max(old, Math.min(over, 5))));
      expect(cache.tiles.size).toBe(6 - gone.length);
    }
  });

  it('never cuts a branch in the middle, and works its way up', () => {
    const { cache, all } = chain([[USE.view, 10], [USE.view, 20], [USE.view, 30]], 2);
    for (const expected of [4, 3, 2]) {
      const gone = cache.clear(FRAME);
      expect(gone).toEqual([all[expected]]);
      gone[0].state = 'empty';
    }
    expect(cache.clear(FRAME)).toEqual([]);
    expect(cache.tiles.size).toBe(2);
    // A tile still on its way holds its parent, too.
    const other = chain([[USE.view, 10]], 0);
    other.all[2].split()[1].state = 'loading';
    expect(other.cache.clear(FRAME)).toEqual([]);
  });

  it('spares a tile that was in view a moment ago', () => {
    for (const [last, stays] of [[FRAME, true], [FRAME - 1, true], [FRAME - 2, true], [FRAME - 3, false]] as const)
      expect(row([[USE.view, last]], 0).cache.clear(FRAME).length).toBe(stays ? 0 : 1);
  });

  it('clears old tiles in batches, but used ones only as far as it must', () => {
    const batch = (use: Use, last: number) => row(Array.from({ length: 14 }, () => [use, last]), 13).cache.clear(FRAME).length;
    expect(batch(USE.view, 5)).toBe(14 - Math.floor(13 * 0.92));
    expect(batch(USE.beside, FRAME)).toBe(1);
    expect(batch(USE.ahead, FRAME)).toBe(1);
  });

  it('counts as room what is not needed for the same or anything better, nor by a tile on its way', () => {
    const { cache } = row([[USE.view, FRAME], [USE.ahead, FRAME], [USE.beside, FRAME], [USE.view, 50]], 20);
    expect(cache.room(FRAME, 0, USE.ahead)).toBe(18);
    expect(cache.room(FRAME, 5, USE.ahead)).toBe(13);
    expect(cache.room(FRAME, 0, USE.beside)).toBe(17);
    expect(chain([[USE.view, FRAME]], 20).cache.room(FRAME, 0, USE.ahead)).toBe(17);
  });

  it('keeps the best use of a tile within a frame, and forgets it in the next', () => {
    const n = new TileNode({ face: 0, level: 2, ix: 0, iy: 0 }, null, R);
    n.touch(1, USE.view);
    n.touch(1, USE.ahead);
    expect(n.use).toBe(USE.view);
    n.touch(2, USE.beside);
    expect(n.use).toBe(USE.beside);
    n.touch(2, USE.ahead);
    expect(n.use).toBe(USE.ahead);
  });
});
