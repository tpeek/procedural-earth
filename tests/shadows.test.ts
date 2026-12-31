import { describe, expect, it } from 'vitest';
import { QUALITY } from '../src/app/quality';
import { DEG, dot, length, scale, sub, type Vec3 } from '../src/core/math';
import { latLonToDir } from '../src/core/geo';
import { TileNode } from '../src/terrain/quadtree';
import { anchorFor, climbed, elsewhere, finestPower, LARGEST, makeFrame, MAX_SHADOW_MAPS, SMALLEST, staleness, tilesFor } from '../src/terrain/shadowFrames';
import type { TileSlot } from '../src/terrain/tileSlot';

const R = 6_371_000;
const place = (lat: number, lon: number, h = 0): Vec3 => scale(latLonToDir(lat * DEG, lon * DEG), R + h);
const morning = latLonToDir(5 * DEG, 95 * DEG);

/** Six faces with every tile loaded down to a level, but only near a place, as in use. */
function loaded(levels: number, near: Vec3): TileNode[] {
  const slot = {} as TileSlot;
  const fill = (n: TileNode): TileNode => {
    n.slot = slot;
    if (n.key.level < levels && length(sub(n.center, near)) < 3 * n.size) n.split().forEach(fill);
    return n;
  };
  return [0, 1, 2, 3, 4, 5].map((face) => fill(new TileNode({ face, level: 0, ix: 0, iy: 0 }, null, R)));
}

describe('shadow maps', () => {
  it('lie flat on the ground with one side towards the sun', () => {
    const foot = place(20, 30);
    const f = makeFrame(3, 512, foot, foot, morning);
    for (const a of [f.x, f.y, f.up]) expect(length(a)).toBeCloseTo(1, 9);
    expect(dot(f.x, f.y)).toBeCloseTo(0, 9);
    expect(dot(f.y, f.up)).toBeCloseTo(0, 9);
    expect(dot(f.x, morning)).toBeCloseTo(0, 9);
    expect(dot(f.y, morning)).toBeGreaterThan(0);
    // A ray towards the sun climbs between the two edges of its disc.
    const climb = dot(f.up, morning) / dot(f.y, morning);
    expect(climb).toBeGreaterThan(f.rise[0]);
    expect(climb).toBeLessThan(f.rise[1]);
  });

  it('work with the sun overhead, below the horizon and at a pole', () => {
    for (const [foot, sun] of [[place(5, 95), morning], [place(-5, -85), morning], [place(90, 0), [0, 1, 0]], [place(90, 0), morning]] as [Vec3, Vec3][]) {
      const f = makeFrame(0, 512, foot, foot, sun);
      const all = [...f.x, ...f.y, ...f.up, ...f.middle, ...f.rise];
      expect(all.every(Number.isFinite)).toBe(true);
      expect(length(f.x)).toBeCloseTo(1, 6);
      expect(f.rise[1]).toBeGreaterThanOrEqual(f.rise[0]);
    }
  });

  it('keep their texels in place while the camera moves', () => {
    const origin = place(20, 30);
    const texel = (2 * SMALLEST * 4) / 512;
    for (let i = 0; i < 20; i++) {
      const f = makeFrame(2, 512, origin, place(20 + i * 0.00137, 30 + i * 0.0021), morning);
      for (const m of f.middle) expect(Math.abs(m / texel - Math.round(m / texel))).toBeLessThan(1e-6);
    }
  });

  it('are made anew when the sun or the camera has moved, and not before', () => {
    const foot = place(20, 30);
    const f = makeFrame(4, 512, foot, foot, morning);
    expect(staleness(f, foot, morning)).toBeLessThan(0.1);
    expect(staleness(f, place(20.0005, 30), morning)).toBeLessThan(1);
    expect(staleness(f, place(20.02, 30), morning)).toBeGreaterThan(1);
    expect(staleness(f, foot, latLonToDir(5 * DEG, 95.005 * DEG))).toBeLessThan(1);
    expect(staleness(f, foot, latLonToDir(5 * DEG, 95.05 * DEG))).toBeGreaterThan(1);
  });

  it('touch the planet near the camera, however far it has flown', () => {
    // Up from one place, over to the other side of the planet, and down again.
    let anchor: Vec3 | null = null;
    let power = 0;
    let moves = 0;
    for (let i = 0; i <= 2000; i++) {
      const t = i / 2000;
      power = finestPower(2e4 + 2.5e6 * Math.sin(Math.PI * t), power);
      const foot = place(10 + 20 * t, 30 + 170 * t);
      const next = anchorFor(anchor, foot, power);
      if (next !== anchor) moves++;
      anchor = next;
      expect(length(sub(foot, anchor))).toBeLessThan(0.081 * R);
      // Every map made here has the ground below the camera nearly level, and is not out of date at once.
      const f = makeFrame(power, 512, anchor, foot, morning);
      expect(dot(f.up, foot) / length(foot)).toBeGreaterThan(0.99);
      expect(staleness(f, foot, morning)).toBeLessThan(1);
    }
    // Moving the anchor shifts all texels, so it stays where it is in between.
    expect(moves).toBeLessThan(120);
    const here = place(30, 200);
    expect(anchorFor(here, place(30.01, 200), 2)).toBe(here);
  });

  it('are known to show another place, even the one right across the planet', () => {
    for (const power of [2, 6, LARGEST]) {
      const foot = place(20, 30);
      const f = makeFrame(power, 512, foot, foot, morning);
      expect(elsewhere(f, foot)).toBe(false);
      expect(elsewhere(f, place(20 + (20 * SMALLEST * 2 ** power * 0.01) / 111_000, 30))).toBe(false);
      expect(elsewhere(f, place(-20, -150))).toBe(true);
      expect(elsewhere(f, place(20, 130))).toBe(true);
    }
  });

  it('know how far the sun has climbed since', () => {
    const foot = place(5, 30);
    const f = makeFrame(4, 512, foot, foot, morning);
    expect(climbed(f, morning)).toBeCloseTo(0, 9);
    // The disc is 0.7 degrees wide, so a tenth of that is a tenth of its width.
    const later = latLonToDir(5 * DEG, 94.93 * DEG);
    expect(climbed(f, later)).toBeCloseTo(0.1, 2);
    expect(climbed(f, latLonToDir(5 * DEG, 95.07 * DEG))).toBeCloseTo(-0.1, 2);
    // A map made for the later sun has its rays where the old one is now thought to have them.
    const g = makeFrame(4, 512, foot, foot, later);
    expect(g.rise[0]).toBeCloseTo(f.rise[0] + climbed(f, later) * (f.rise[1] - f.rise[0]), 4);
  });

  it('grow with height without going back and forth at a limit', () => {
    let power = 0;
    let changes = 0;
    for (let h = 2; h < 4e6; h *= 1.05) {
      const next = finestPower(h, power);
      expect(next).toBeGreaterThanOrEqual(power);
      if (next !== power) changes++;
      power = next;
      // A map must reach further than the camera is high.
      if (power < LARGEST) expect(SMALLEST * 2 ** power).toBeGreaterThan(0.6 * h);
      expect(finestPower(h * 1.03, power)).toBe(finestPower(h * 0.99, finestPower(h * 1.03, power)));
    }
    expect(changes).toBeGreaterThan(8);
    expect(finestPower(2, LARGEST)).toBe(0);
  });

  it('are drawn from tiles that cover them, coarse ones first', () => {
    const foot = place(20, 30);
    const roots = loaded(12, foot);
    for (const power of [2, 5, 8, 12]) {
      const f = makeFrame(power, 512, foot, foot, morning);
      const tiles: TileNode[] = [];
      tilesFor(f, 512, 32, roots, R, tiles);
      expect(tiles.length).toBeGreaterThan(0);
      expect(tiles.length).toBeLessThan(400);
      expect(new Set(tiles).size).toBe(tiles.length);
      // Every tile above another one is drawn before it, or it would hide it.
      tiles.forEach((n, i) => {
        for (let p = n.parent; p; p = p.parent) expect(tiles.indexOf(p)).toBeLessThan(i);
      });
      // Nothing much finer than the map can show, and nothing from the other side of the planet.
      for (const n of tiles) {
        expect(n.size / 32).toBeGreaterThan(((2 * f.half) / 512) * 0.4);
        expect(dot(n.center, f.up)).toBeGreaterThan(-n.boundRadius);
      }
      for (let i = 0; i < 100; i++) {
        const a = ((i % 10) / 4.5 - 1) * f.half;
        const b = (Math.floor(i / 10) / 4.5 - 1) * f.half;
        const p: Vec3 = [0, 1, 2].map((k) => f.origin[k] + f.x[k] * (a + f.middle[0]) + f.y[k] * (b + f.middle[1])) as Vec3;
        expect(tiles.some((n) => length(sub(n.center, scale(p, R / length(p)))) < n.boundRadius + 1000)).toBe(true);
      }
    }
  });

  it('fit the room the shaders have, at every quality', () => {
    for (const q of Object.values(QUALITY)) {
      expect(q.shadows.maps).toBeLessThanOrEqual(MAX_SHADOW_MAPS);
      expect(Math.log2(q.shadows.texels) % 1).toBe(0);
    }
  });
});
