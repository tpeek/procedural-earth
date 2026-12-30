import { describe, expect, it } from 'vitest';
import { clipName, decodeView, encodeView, encodeWorld } from '../src/app/urlState';
import { PlanetClock } from '../src/app/time';
import { dirToFace, FACES, faceToDir } from '../src/core/cubeSphere';
import { dirToLatLon, enuBasis, latLonToDir } from '../src/core/geo';
import { angleBetween, cross, dot, length } from '../src/core/math';
import { Rng } from '../src/core/rng';

describe('coordinates', () => {
  it('round-trips latitude and longitude', () => {
    const rng = new Rng(1);
    for (let i = 0; i < 2000; i++) {
      const lat = rng.range(-1.57, 1.57);
      const lon = rng.range(-3.14, 3.14);
      const r = dirToLatLon(latLonToDir(lat, lon));
      expect(r.lat).toBeCloseTo(lat, 9);
      expect(r.lon).toBeCloseTo(lon, 9);
    }
  });

  it('round-trips cube-face coordinates to well under a millimetre', () => {
    const rng = new Rng(2);
    const fc = { face: 0, s: 0, t: 0 };
    for (let i = 0; i < 2000; i++) {
      const d = rng.direction();
      dirToFace(d[0], d[1], d[2], fc);
      const back = faceToDir(fc.face, fc.s, fc.t);
      expect(angleBetween(d, back) * 6_371_000).toBeLessThan(1e-4);
    }
  });

  it('uses right-handed faces so tiles wind outward', () => {
    for (const f of FACES) expect(dot(cross(f.u, f.v), f.n)).toBe(1);
  });

  it('builds an orthonormal east-north-up frame, poles included', () => {
    for (const lat of [-Math.PI / 2, -1, 0, 0.7, Math.PI / 2]) {
      const { east, north, up } = enuBasis(latLonToDir(lat, 0.4));
      expect(length(east)).toBeCloseTo(1, 9);
      expect(length(north)).toBeCloseTo(1, 6);
      expect(Math.abs(dot(east, up))).toBeLessThan(1e-9);
      if (Math.abs(lat) < 1.5) expect(north[1]).toBeGreaterThan(0);
    }
  });
});

describe('shared links', () => {
  it('restores the view to within a metre at close range', () => {
    const c = { lat: 0.31234567, lon: -2.1234567, range: 850, heading: 1.2, tilt: 0.9 };
    const v = decodeView(encodeView('a seed, with / symbols & ünïcode', c, 13.37))!;
    expect(v.seed).toBe('a seed, with / symbols & ünïcode');
    expect(angleBetween(latLonToDir(c.lat, c.lon), latLonToDir(v.camera!.lat, v.camera!.lon)) * 6_371_000).toBeLessThan(1);
    expect(v.camera!.range).toBeCloseTo(850, 0);
    expect(v.hours).toBeCloseTo(13.37, 2);
  });

  it('ignores malformed input instead of producing NaN cameras', () => {
    expect(decodeView('')).toBeNull();
    expect(decodeView('#at=1,2')).toBeNull();
    expect(decodeView('#seed=x&at=abc,4&range=100')!.camera).toBeNull();
    expect(decodeView('#seed=x&at=10,20&range=-5')!.camera).toBeNull();
    expect(decodeView('#seed=x&at=100,20&range=5')!.camera).toBeNull();
    expect(decodeView('#seed=x&hour=99')!.hours).toBeNull();
  });

  it('leads to the same world, however long its name and whatever it is made of', () => {
    const c = { lat: 0, lon: 0, range: 1e6, heading: 0, tilt: 0 };
    for (const name of ['short', 'n'.repeat(80), `x${'🌍'.repeat(40)}`, '🌍'.repeat(40), `${'n'.repeat(63)}🌍`]) {
      const first = decodeView(`#${new URLSearchParams({ seed: name })}`)!.seed;
      expect(first).toBe(clipName(name));
      expect(name.startsWith(first)).toBe(true);
      expect(first.length).toBeGreaterThanOrEqual(Math.min(name.length, 63));
      expect(first.length).toBeLessThanOrEqual(64);
      for (const link of [encodeWorld(first), encodeView(first, c, 0)]) expect(decodeView(link)!.seed).toBe(first);
    }
  });
});

describe('planet clock', () => {
  it('puts the sun overhead at local noon', () => {
    const c = new PlanetClock();
    c.season = 0;
    c.setLocal(1.1, 12);
    expect(dirToLatLon(c.sunDirection).lon).toBeCloseTo(1.1, 6);
    expect(c.localHours(1.1)).toBeCloseTo(12, 6);
  });

  it('slews to a requested local time by the short way round', () => {
    const c = new PlanetClock();
    c.rate = 0;
    c.setLocal(0, 23);
    c.slewTo(0, 1, 2);
    c.update(1);
    expect(c.localHours(0) > 23.5 || c.localHours(0) < 0.5).toBe(true);
    c.update(1);
    expect(c.localHours(0)).toBeCloseTo(1, 6);
  });
});
