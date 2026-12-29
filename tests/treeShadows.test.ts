import { describe, expect, it } from 'vitest';
import { latLonToDir } from '../src/core/geo';
import { add, addScaled, DEG, dot, length, scale, type Vec3 } from '../src/core/math';
import { DEPTH, finestSquare, halfWidth, IN_USE, outdated, reaches, SMALLEST, SQUARES, thinned, treeFrame, USABLE } from '../src/render/trees/treeFrames';

const R = 6_371_000;
const place = (lat: number, lon: number): Vec3 => scale(latLonToDir(lat * DEG, lon * DEG), R);
const foot = place(20, 30);
/** The sun at a height in degrees above the horizon of `foot`. */
const sunAt = (height: number): Vec3 => {
  const up = scale(foot, 1 / R);
  const east = scale(add(latLonToDir(20 * DEG, 30.001 * DEG), scale(up, -1)), 1);
  const level = scale(east, 1 / length(east));
  const s = add(scale(up, Math.sin(height * DEG)), scale(level, Math.cos(height * DEG)));
  return scale(s, 1 / length(s));
};

describe('shadow maps of trees', () => {
  it('look along the rays of the sun at any height', () => {
    for (const h of [-1, 0.5, 10, 45, 80, 90]) {
      const sun = sunAt(h);
      const f = treeFrame(0, 1024, foot, foot, sun);
      for (const a of [f.x, f.y]) {
        expect(length(a)).toBeCloseTo(1, 6);
        expect(dot(a, sun)).toBeCloseTo(0, 6);
      }
      expect(dot(f.x, f.y)).toBeCloseTo(0, 6);
      expect(f.rise).toBeCloseTo(Math.sin(h * DEG), 4);
      // Higher up on a tree is further up on the map.
      if (h < 85) expect(dot(f.y, foot)).toBeGreaterThan(0);
    }
  });

  it('keep their texels in place while the camera moves', () => {
    const texel = (2 * halfWidth(1)) / 1024;
    for (let i = 0; i < 20; i++) {
      const f = treeFrame(1, 1024, foot, place(20 + i * 1.37e-5, 30 + i * 2.1e-5), sunAt(30));
      for (const m of f.middle.slice(0, 2)) expect(Math.abs(m / texel - Math.round(m / texel))).toBeLessThan(1e-6);
    }
  });

  it('are made anew when the sun or the camera has moved, and not before', () => {
    const f = treeFrame(0, 1024, foot, foot, sunAt(30));
    expect(outdated(f, foot, sunAt(30))).toBeLessThan(0.01);
    expect(outdated(f, foot, sunAt(30.01))).toBeLessThan(1);
    expect(outdated(f, foot, sunAt(30.03))).toBeGreaterThan(1);
    expect(outdated(f, place(20.00001, 30), sunAt(30))).toBeLessThan(1);
    expect(outdated(f, place(20.001, 30), sunAt(30))).toBeGreaterThan(1);
    // Straight down, where only the number of trees changes.
    expect(thinned(foot, scale(foot, 1 + 3 / R), 3000)).toBeLessThan(1);
    expect(thinned(foot, scale(foot, 1 + 200 / R), 3000)).toBeGreaterThan(1);
    // Wide maps, whose texels are larger, may wait longer.
    expect(outdated(treeFrame(2, 1024, foot, foot, sunAt(30)), foot, sunAt(30.03))).toBeLessThan(1);
  });

  it('grow with height without going back and forth at a limit', () => {
    let now = 0;
    for (let h = 1; h < 2e5; h *= 1.05) {
      const next = finestSquare(h, now);
      expect(next).toBeGreaterThanOrEqual(now);
      expect(finestSquare(h * 0.99, next)).toBe(next);
      now = next;
      // The next one covers what is right below the camera.
      if (now < SQUARES - 1) expect(halfWidth(now + 1)).toBeGreaterThan(0.6 * h);
    }
    expect(now).toBe(SQUARES - 1);
    expect(finestSquare(2, now)).toBe(0);
    expect(IN_USE).toBeLessThanOrEqual(SQUARES);
  });

  it('take in every tree whose shadow can fall on them', () => {
    for (const h of [6, 20, 60, 89]) {
      const sun = sunAt(h);
      const f = treeFrame(0, 1024, foot, foot, sun);
      const up = scale(foot, 1 / R);
      const level = addScaled(sun, up, -dot(sun, up));
      const away = scale(level, -1 / length(level));
      const side = f.x;
      // Trees 25 m tall around a spot on the ground that the map serves.
      for (let i = 0; i < 60; i++) {
        const a = i * 2.4;
        const d = ((i % 10) / 10) * SMALLEST * USABLE * 0.7;
        const spot = add(foot, add(scale(away, d * Math.cos(a)), scale(side, d * Math.sin(a))));
        // The tree whose top has its shadow right there.
        const tree = addScaled(spot, away, -25 / Math.tan(h * DEG));
        expect(reaches(f, tree, 0), `sun at ${h}, spot ${i}`).toBe(true);
      }
      expect(reaches(f, addScaled(foot, side, 3 * SMALLEST), 10)).toBe(false);
      expect(reaches(f, addScaled(foot, away, 40 * SMALLEST * DEPTH), 10)).toBe(false);
    }
  });
});
