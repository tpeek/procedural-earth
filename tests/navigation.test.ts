import { describe, expect, it } from 'vitest';
import { angleBetween, dot, length, normalize, scale } from '../src/core/math';
import { latLonToDir } from '../src/core/geo';
import { Rng } from '../src/core/rng';
import { computePose, holdAnchor, maxTilt, naturalTilt, pickTerrain, raySphere, screenRay, type CameraState } from '../src/nav/cameraModel';
import { Flight } from '../src/nav/flight';
import { Navigator } from '../src/nav/navigator';
import { isVisible, morphRange, select, shouldSplit, tileDistance, TileNode, type ViewPoint } from '../src/terrain/quadtree';

const R = 6_371_000;
const lens = { tanHalfFov: Math.tan(0.35), aspect: 1.6 };
const flat = () => 0;
const bumpy = (d: number[]) => 1500 + 1400 * Math.sin(d[0] * 900) * Math.cos(d[1] * 700);

describe('camera model', () => {
  it('keeps the view axes orthonormal at every scale', () => {
    for (const range of [10, 1e3, 1e5, 2e7]) {
      const p = computePose({ lat: 0.8, lon: 2, heading: 1, tilt: 0.7, range }, R);
      expect(length(p.look)).toBeCloseTo(1, 12);
      expect(Math.abs(dot(p.look, p.up))).toBeLessThan(1e-12);
      expect(Math.abs(dot(p.right, p.up))).toBeLessThan(1e-12);
    }
  });

  it('keeps the grabbed point under the cursor from orbit to the ground', () => {
    const rng = new Rng(3);
    for (const range of [40, 3000, 2e5, 5e6, 1.7e7]) {
      for (let i = 0; i < 60; i++) {
        const s: CameraState = { lat: rng.range(-1.1, 1.1), lon: rng.range(-3, 3), heading: rng.range(-3, 3), tilt: rng.range(0, Math.min(0.9, maxTilt(range))), range };
        const pose = computePose(s, R);
        const t = raySphere(pose.eye, screenRay(pose, lens, 0.2, -0.1), R);
        if (t < 0) continue;
        const anchor = pose.eye.map((v, k) => v + screenRay(pose, lens, 0.2, -0.1)[k] * t) as [number, number, number];
        const x = 0.2 + rng.range(-0.15, 0.15);
        const y = -0.1 + rng.range(-0.15, 0.15);
        if (!holdAnchor(s, R, 0, lens, x, y, anchor)) continue;
        if (Math.abs(s.lat) > 1.5) continue;
        const after = computePose(s, R);
        const t2 = raySphere(after.eye, screenRay(after, lens, x, y), R);
        const hit = after.eye.map((v, k) => v + screenRay(after, lens, x, y)[k] * t2) as [number, number, number];
        expect(angleBetween(normalize(hit), normalize(anchor)) * R).toBeLessThan(Math.max(0.01, range * 0.002));
      }
    }
  });

  it('picks the height field, not the datum', () => {
    const pose = computePose({ lat: 0.3, lon: 0.4, heading: 0, tilt: 0.9, range: 20_000 }, R + 1500);
    const p = pickTerrain(pose.eye, pose.look, R, bumpy)!;
    const r = length(p);
    expect(r - R - bumpy(scale(p, 1 / r))).toBeLessThan(1);
    expect(pickTerrain(pose.eye, latLonToDir(0.3, 0.4), R, bumpy)).toBeNull();
  });
});

describe('navigator', () => {
  const run = (nav: Navigator, seconds: number, each: (t: number) => void = () => {}) => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      nav.update(1 / 60);
      each(t);
    }
  };

  it('zooms from orbit to the ground and back without entering terrain', () => {
    const nav = new Navigator({ lat: 0.4, lon: 1, heading: 0, tilt: 0, range: 1.75e7 }, R, bumpy);
    nav.lens = lens;
    nav.snap();
    let lowest = Infinity;
    const watch = () => (lowest = Math.min(lowest, nav.clearance));
    for (let i = 0; i < 70; i++) {
      nav.zoomBy(0.78, 0.15, -0.1);
      run(nav, 0.12, watch);
    }
    run(nav, 2, watch);
    expect(nav.state.range).toBeLessThan(20);
    expect(lowest).toBeGreaterThan(1.5);
    expect(nav.state.tilt).toBeGreaterThan(1);
    for (let i = 0; i < 70; i++) {
      nav.zoomBy(1 / 0.78);
      run(nav, 0.1, watch);
    }
    run(nav, 4, watch);
    expect(nav.state.range).toBeGreaterThan(1e7);
    expect(nav.state.tilt).toBeLessThan(0.1);
    expect(lowest).toBeGreaterThan(1.5);
  });

  it('stays above ground while skimming mountains', () => {
    const nav = new Navigator({ lat: 0.1, lon: 0.1, heading: 0.5, tilt: 1.4, range: 300 }, R, bumpy);
    nav.lens = lens;
    nav.snap();
    nav.keys.north = 1;
    nav.keys.fast = true;
    let lowest = Infinity;
    run(nav, 20, () => (lowest = Math.min(lowest, nav.clearance)));
    expect(lowest).toBeGreaterThan(1.5);
  });

  it('glides to rest after a flick', () => {
    const nav = new Navigator({ lat: 0, lon: 0, heading: 0, tilt: 0, range: 1.75e7 }, R, flat);
    nav.lens = lens;
    nav.snap();
    nav.beginDrag(0, 0, 0);
    for (let i = 1; i <= 6; i++) nav.moveDrag(0.02 * i, 0, i * 16);
    nav.endDrag(97);
    const released = nav.state.lon;
    run(nav, 0.3);
    expect(nav.state.lon).toBeLessThan(released - 0.005);
    run(nav, 6);
    const rest = nav.state.lon;
    run(nav, 1);
    expect(Math.abs(nav.state.lon - rest)).toBeLessThan(1e-4);
  });
});

describe('flights', () => {
  it('arrive exactly, rise in between, and never jump', () => {
    const from = { lat: 0.2, lon: 0.1, heading: 0, tilt: 0.9, range: 20_000 };
    const to = { lat: -0.5, lon: 2.4, heading: 1, tilt: 1, range: 15_000 };
    const f = new Flight(from, to, R);
    const s = { ...from };
    let peak = 0;
    let prev = { ...s };
    while (!f.done) {
      f.step(1 / 60, s);
      peak = Math.max(peak, s.range);
      const moved = angleBetween(latLonToDir(prev.lat, prev.lon), latLonToDir(s.lat, s.lon)) * R;
      expect(moved).toBeLessThan(Math.max(prev.range, s.range) * 0.12);
      expect(Math.abs(Math.log(s.range / prev.range))).toBeLessThan(0.12);
      prev = { ...s };
    }
    expect(s).toEqual(to);
    expect(peak).toBeGreaterThan(2e6);
  });

  it('handles pure zooms and zero-length trips', () => {
    const a = { lat: 0.2, lon: 0.1, heading: 0, tilt: 0, range: 1e6 };
    for (const range of [1e4, 1e6, 2e7]) {
      const f = new Flight(a, { ...a, range }, R);
      const s = { ...a };
      while (!f.done) {
        f.step(1 / 30, s);
        expect(Number.isFinite(s.range + s.lat + s.lon + s.tilt)).toBe(true);
      }
      expect(s.range).toBeCloseTo(range, 3);
    }
  });
});

describe('level of detail', () => {
  const view = (s: CameraState): ViewPoint => ({ eye: computePose(s, R).eye, planes: [], splitFactor: 4.5 });
  const ready = (n: TileNode) => {
    n.accept({ key: n.key, center: n.center, boundRadius: n.boundRadius, minHeight: 0, maxHeight: 0, dry: true, heights: new Float32Array(4) } as never);
  };
  const settle = (v: ViewPoint) => {
    const roots = [0, 1, 2, 3, 4, 5].map((face) => new TileNode({ face, level: 0, ix: 0, iy: 0 }, null, R));
    for (let i = 0; i < 40; i++) {
      const s = select(roots, v, R, i, [0, 0, 1]);
      if (!s.want.length) return s.draw;
      for (const w of s.want) if (w.node.state !== 'ready') ready(w.node);
    }
    throw new Error('selection never settled');
  };

  it('finishes blending before a parent takes over', () => {
    for (const range of [2000, 2e5, 1.7e7]) {
      const v = view({ lat: 0.3, lon: 0.2, heading: 0, tilt: naturalTilt(range), range });
      for (const n of settle(v)) {
        expect(shouldSplit(n, v)).toBe(false);
        if (n.parent) {
          expect(shouldSplit(n.parent, v)).toBe(true);
          expect(morphRange(n, v.splitFactor)[1]).toBeLessThan(v.splitFactor * n.parent.size);
        }
      }
    }
  });

  it('refines with approach but keeps the workload bounded', () => {
    let previous = 0;
    for (const range of [1.7e7, 2e6, 2e5, 2e4, 2e3, 200, 20]) {
      const draw = settle(view({ lat: 0.3, lon: 0.2, heading: 0, tilt: naturalTilt(range), range }));
      const finest = Math.max(...draw.map((n) => n.key.level));
      expect(finest).toBeGreaterThanOrEqual(previous);
      previous = finest;
      expect(draw.length).toBeLessThan(3200);
    }
    expect(previous).toBe(17);
  });

  it('culls the far side of the planet', () => {
    const v = view({ lat: 0, lon: 0, heading: 0, tilt: 0, range: 1.7e7 });
    const back = new TileNode({ face: 5, level: 2, ix: 1, iy: 1 }, null, R);
    const front = new TileNode({ face: 4, level: 2, ix: 1, iy: 1 }, null, R);
    expect(isVisible(back, v, R)).toBe(false);
    expect(isVisible(front, v, R)).toBe(true);
    expect(tileDistance(front, v.eye)).toBeLessThan(1.8e7);
  });
});
