import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/math';
import { flowerShape } from '../src/render/cover/coverMaterial';
import { drawnIn, grassy, kept, PlotList, Plots, STEPS, stony } from '../src/render/cover/plots';
import type { TileData } from '../src/world/tileBuilder';

const Q = 16;
const TEXELS = 64;
const SIZE = 38;
const RANGE = 30;

/** A level tile in the xz plane, whose ground is given by a texture family per sample. */
function tile(family: (x: number, y: number) => number): TileData {
  const V = Q + 1;
  const position = new Float32Array(V * V * 3);
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) position.set([(i / Q - 0.5) * SIZE, 0, (j / Q - 0.5) * SIZE], (j * V + i) * 3);
  const W = TEXELS + 1;
  const color = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) color[(y * W + x) * 4 + 3] = Math.round(255 * family(x / TEXELS, y / TEXELS));
  return { position, color, heights: new Float32Array(V * V) } as unknown as TileData;
}
const lists = () => STEPS.map(() => new PlotList(new Uint16Array(Q * Q)));
const all = (l: PlotList[]) => l.flatMap((x) => [...x.plots.subarray(0, x.count)]);

describe('ground cover', () => {
  it('thins out steadily and is gone at its range', () => {
    expect(kept(0, RANGE)).toBe(1);
    expect(kept(RANGE, RANGE)).toBe(0);
    for (let d = 0; d < RANGE; d++) expect(kept(d + 1, RANGE)).toBeLessThanOrEqual(kept(d, RANGE));
  });

  it('always draws enough blades for the nearest corner of a step', () => {
    STEPS.forEach(({ from }, s) => {
      const until = STEPS[s + 1]?.from ?? 80;
      for (let d = from; d < until; d++) expect(drawnIn(s, 1000, 80)).toBeGreaterThanOrEqual(Math.floor(1000 * kept(d, 80)));
    });
    expect(drawnIn(3, 1000, 30)).toBe(0);
  });

  it('grows grass on grassland, lays stones on soil and rock, and leaves snow bare', () => {
    expect(grassy(0.25)).toBeGreaterThan(0.9);
    expect(grassy(0)).toBeLessThan(0.4);
    expect(stony(0.25)).toBe(0);
    expect(stony(0.7)).toBeGreaterThan(0.9);
    for (const f of [grassy, stony]) expect(f(1)).toBe(0);
    expect(new Plots(tile(() => 1), TEXELS, SIZE).bare).toBe(true);
    expect(new Plots(tile(() => 0.25), TEXELS, SIZE).bare).toBe(false);
  });

  it('knows on which plots it grows, up to their edges', () => {
    // Grass on the left half only.
    const p = new Plots(tile((x) => (x < 0.5 ? 0.25 : 1)), TEXELS, SIZE);
    for (let j = 0; j < Q; j++) {
      for (let i = 0; i < Q; i++) expect(p.grass[j * Q + i] > 0).toBe(i < Q / 2);
    }
  });

  it('lists every plot in reach once, in the step for its distance', () => {
    const p = new Plots(tile(() => 0.25), TEXELS, SIZE);
    const [grass, stones] = [lists(), lists()];
    const eye: Vec3 = [0, 2, 0];
    p.gather([-eye[0], -eye[1], -eye[2]], [], RANGE, grass, stones);
    const found = all(grass);
    expect(new Set(found).size).toBe(found.length);
    expect(all(stones)).toHaveLength(0);
    const w = SIZE / Q;
    for (let o = 0; o < Q * Q; o++) {
      const [x, z] = [((o % Q) + 0.5) * w - SIZE / 2, (Math.floor(o / Q) + 0.5) * w - SIZE / 2];
      if (Math.hypot(x, 2, z) < RANGE) expect(found).toContain(o);
    }
    // None closer than its step allows.
    grass.forEach((l, s) => {
      for (const o of l.plots.subarray(0, l.count)) {
        const [x, z] = [((o % Q) + 0.5) * w - SIZE / 2, (Math.floor(o / Q) + 0.5) * w - SIZE / 2];
        const until = STEPS[s + 1]?.from ?? Infinity;
        expect(Math.hypot(x, 2, z)).toBeLessThan(until + 2 * w);
      }
    });
  });

  it('makes flowers of petals, a heart and a stem, and only a patch of colour for the distance', () => {
    for (const simple of [false, true]) {
      const { position, part, index } = flowerShape(simple);
      expect(position.length).toBe(part.length * 3);
      expect(index.length % 3).toBe(0);
      // Every corner is used, and none that does not exist.
      expect([...new Set(index)].sort((a, b) => a - b)).toEqual(part.map((_, k) => k));
      // No triangle joins two parts.
      for (let k = 0; k < index.length; k += 3) expect(new Set(index.slice(k, k + 3).map((i) => part[i])).size).toBe(1);
      expect(new Set(part).size).toBe(simple ? 1 : 3);
    }
    expect(flowerShape(true).index.length).toBeLessThan(flowerShape(false).index.length / 5);
  });

  it('leaves out what is behind the eye', () => {
    const p = new Plots(tile(() => 0.25), TEXELS, SIZE);
    const grass = lists();
    p.gather([0, -2, 0], [[1, 0, 0]], RANGE, grass, lists());
    const found = all(grass);
    expect(found.length).toBeGreaterThan(20);
    for (const o of found) expect((((o % Q) + 0.5) * SIZE) / Q - SIZE / 2).toBeGreaterThan(-5);
  });
});
