import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/math';
import { select, shouldSplit, TileNode, USE } from '../src/terrain/quadtree';
import type { TileData } from '../src/world/tileBuilder';
import { blank, Flyer, HIGH, place, R } from './flyer';

const PLACES = [place(0.5, 0.3, 9000), place(0.7, 0.9, 60_000, 2), place(-0.2, 1.4, 4000, 4), place(-0.6, 2.9, 20_000, 1)];
const NEAR = 0.12;

/** Frames until the middle, and until everything, is as sharp as it should be. */
function arrive(f: Flyer): { centre: number; all: number } {
  let centre = -1;
  for (let i = 1; i < 900; i++) {
    f.step();
    if (centre < 0 && i > 1 && f.short(NEAR) <= 0) centre = i;
    if (i > 1 && f.terrain.stats.pending === 0) return { centre, all: i };
  }
  throw new Error('never settled');
}

describe('loading order', () => {
  it('sharpens the middle of the screen first', () => {
    const f = new Flyer(HIGH.cacheSize, 8, place(0, 0, 1.2e7), 3);
    expect(f.settle()).toBe(true);
    let centre = 0;
    let all = 0;
    for (const p of PLACES) {
      for (let i = 0; i < 60; i++) f.step();
      f.jump(p);
      const t = arrive(f);
      centre += t.centre;
      all += t.all;
    }
    expect(centre).toBeLessThan(all * 0.55);
  });

  it('asks for all the tiles that replace one together', () => {
    const f = new Flyer(HIGH.cacheSize, 8, PLACES[1]);
    f.settle();
    const { view, look } = f.view(PLACES[0]);
    const roots = (f.terrain as unknown as { roots: TileNode[] }).roots;
    const { want } = select(roots, view, R, 1e6, look);
    expect(want.length).toBeGreaterThan(8);
    const rank = new Map<TileNode, number>();
    for (const { node, priority } of want) {
      const p = node.parent!;
      expect(rank.get(p) ?? priority).toBe(priority);
      rank.set(p, priority);
    }
  });

  it('keeps the workers busy instead of loading level by level', () => {
    const f = new Flyer(HIGH.cacheSize, 8, place(0, 0, 1.2e7), 8);
    f.settle();
    f.jump(PLACES[0]);
    const before = f.pool.made.length;
    const levels = new Set<string>();
    f.step();
    f.step();
    for (const t of f.pool.made.slice(before)) levels.add(t.split('/')[1]);
    expect(levels.size).toBeGreaterThan(1);
  });

  it('asks ahead only for what the view goes on to use', () => {
    const f = new Flyer(HIGH.cacheSize, 8, place(0, 0, 1.2e7), 8);
    f.settle();
    for (const p of PLACES) {
      for (let i = 0; i < 60; i++) f.step(); // what is still on its way for the last place
      const before = f.pool.made.length;
      f.jump(p);
      arrive(f);
      const used = new Set<string>();
      const terrain = f.terrain as unknown as { roots: TileNode[]; frame: number };
      const walk = (n: TileNode): void => {
        if (n.lastUsed >= terrain.frame) used.add(`${n.key.face}/${n.key.level}/${n.key.ix}/${n.key.iy}`);
        n.children?.forEach(walk);
      };
      terrain.roots.forEach(walk);
      const made = f.pool.made.slice(before);
      expect(made.filter((t) => !used.has(t)).length).toBeLessThan(made.length * 0.05);
    }
  });

  it('comes to rest, and makes no tile twice', () => {
    const f = new Flyer(HIGH.cacheSize, 8, PLACES[0]);
    f.settle();
    for (let i = 0; i < 120; i++) f.step();
    const n = f.pool.made.length;
    for (let i = 0; i < 120; i++) f.step();
    expect(f.pool.made.length).toBe(n);
    expect(new Set(f.pool.made).size).toBe(n);
  });

  it('holds on to what is loaded below a gap', () => {
    const f = new Flyer(HIGH.cacheSize, 8, PLACES[0]);
    f.settle();
    const { view, look } = f.view(f.nav.state);
    const roots = (f.terrain as unknown as { roots: TileNode[] }).roots;
    const before = select(roots, view, R, 1e6, look).draw;
    // The coarsest tile on screen goes missing, so its parent has to stand in for its siblings.
    const gap = before.reduce((a, b) => (b.key.level < a.key.level ? b : a));
    gap.state = 'empty';
    const { draw, want, missing } = select(roots, view, R, 1e6 + 1, look);
    expect(missing).toBe(1);
    expect(want[0].node).toBe(gap);
    expect(draw).toContain(gap.parent);
    expect(before.filter((n) => n.lastUsed !== 1e6 + 1)).toEqual([]);
  });

  it('never drops back to very coarse ground while the view turns', () => {
    for (const p of PLACES) {
      const f = new Flyer(HIGH.cacheSize, 8, p);
      f.settle();
      for (let i = 0; i < 60; i++) f.step();
      let worst = 0;
      for (let i = 0; i < 480; i++) {
        f.nav.state.heading += Math.PI / 4 / 60;
        f.nav.snap();
        f.step();
        worst = Math.max(worst, f.short(NEAR));
      }
      expect(worst).toBeLessThan(6);
    }
  });

  it('prepares for a turn only once the picture is complete', () => {
    const f = new Flyer(HIGH.cacheSize, 8, place(0, 0, 1.2e7), 3);
    f.settle();
    f.jump(PLACES[0]);
    let early = 0;
    const pool = f.pool as unknown as { requestTile: (...a: unknown[]) => void };
    const request = pool.requestTile.bind(pool);
    const beside = new Set<string>();
    pool.requestTile = (key, ...rest) => {
      const k = key as { face: number; level: number; ix: number; iy: number };
      let n = (f.terrain as unknown as { roots: TileNode[] }).roots[k.face];
      for (let l = k.level - 1; l >= 0; l--) n = n.children![((k.ix >> l) & 1) + 2 * ((k.iy >> l) & 1)];
      if (n.use === USE.beside) {
        beside.add(JSON.stringify(k));
        if (select((f.terrain as unknown as { roots: TileNode[] }).roots, f.view(f.nav.state).view, R, 0, [0, 0, 1]).missing) early++;
      }
      request(key, ...rest);
    };
    for (let i = 0; i < 400; i++) f.step();
    expect(beside.size).toBeGreaterThan(10);
    expect(early).toBe(0);
  });
});

describe('a tile whose heights are still to come', () => {
  const hilly = (key: TileNode['key'], h: number): TileData => ({ ...blank(key), minHeight: h - 100, maxHeight: h + 100, heights: new Float32Array(9).fill(h) });
  const altitude = (v: Vec3) => Math.hypot(...v) - R;

  it('is placed at the height of the ground above it, however far up that is known', () => {
    const root = new TileNode({ face: 4, level: 0, ix: 0, iy: 0 }, null, R);
    const child = root.split()[0];
    const grandchild = child.split()[3];
    expect(altitude(grandchild.center)).toBeCloseTo(0, 0);
    root.accept(hilly(root.key, 4000));
    expect(altitude(child.center)).toBeCloseTo(4000, 0);
    expect(altitude(grandchild.center)).toBeCloseTo(4000, 0);
    child.accept(hilly(child.key, 6000));
    expect(altitude(grandchild.center)).toBeCloseTo(6000, 0);
  });

  it('keeps its own place once they have come', () => {
    const root = new TileNode({ face: 4, level: 0, ix: 0, iy: 0 }, null, R);
    root.accept(hilly(root.key, 0));
    const child = root.split()[1];
    child.accept(hilly(child.key, 3000));
    const at = [...child.center];
    root.accept(hilly(root.key, 8000));
    expect(child.center).toEqual(at);
    expect(shouldSplit(child, { eye: child.center, planes: [], splitFactor: 4 })).toBe(true);
  });
});
