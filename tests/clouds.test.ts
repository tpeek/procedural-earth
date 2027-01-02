import { describe, expect, it } from 'vitest';
import { QUALITY } from '../src/app/quality';
import { BILLOW_CELLS, BILLOW_SIZE, billowField } from '../src/render/clouds/billows';
import { HIGHEST_KM, HIGH_DECK_KM, LAYER_KM, LOWEST_KM, VEIL_BELOW_KM } from '../src/render/clouds/shape';

const N = BILLOW_SIZE;
const field = billowField();
const at = (x: number, y: number, z: number) => field[(((z + N) % N) * N + ((y + N) % N)) * N + ((x + N) % N)];

describe('the noise that heaps up clouds', () => {
  it('lies around 0 with a spread of 0.3', () => {
    let sum = 0;
    let squares = 0;
    for (const v of field) {
      sum += v;
      squares += v * v;
    }
    const mean = sum / field.length;
    expect(Math.abs(mean)).toBeLessThan(0.01);
    expect(Math.sqrt(squares / field.length - mean * mean)).toBeCloseTo(0.3, 1);
    expect(field.every((v) => v >= -1 && v <= 1)).toBe(true);
  });

  it('continues across its borders as smoothly as inside', () => {
    const step = (x: number, axis: number) => {
      let most = 0;
      for (let a = 0; a < N; a++) {
        for (let b = 0; b < N; b++) {
          const p = [[x, a, b], [a, x, b], [a, b, x]][axis];
          const q = [[x + 1, a, b], [a, x + 1, b], [a, b, x + 1]][axis];
          most = Math.max(most, Math.abs(at(p[0], p[1], p[2]) - at(q[0], q[1], q[2])));
        }
      }
      return most;
    };
    for (const axis of [0, 1, 2]) {
      const inside = Math.max(...Array.from({ length: N - 1 }, (_, x) => step(x, axis)));
      expect(step(N - 1, axis)).toBeLessThanOrEqual(inside);
    }
  });

  it('is the same every time', () => {
    expect(billowField()).toEqual(field);
  });

  it('has voxels to spare for its smallest bulges', () => {
    expect(N / (BILLOW_CELLS * 2)).toBeGreaterThan(4);
  });
});

describe('the cloud layer', () => {
  it('stays below the high clouds', () => {
    expect(LOWEST_KM + LAYER_KM).toBeLessThan(HIGHEST_KM);
    expect(HIGHEST_KM).toBeLessThanOrEqual(HIGH_DECK_KM - VEIL_BELOW_KM);
  });

  it('gets finer from one quality to the next', () => {
    const steps = Object.values(QUALITY).map((q) => q.clouds);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].steps).toBeGreaterThan(steps[i - 1].steps);
      expect(steps[i].coarse).toBeLessThanOrEqual(steps[i - 1].coarse);
      expect(steps[i].light).toBeGreaterThanOrEqual(steps[i - 1].light);
      expect(steps[i].veil).toBeGreaterThan(steps[i - 1].veil);
    }
  });
});
