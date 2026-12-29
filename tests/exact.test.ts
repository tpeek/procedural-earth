import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as exact from '../src/core/exact';

const { acos, asin, atan, atan2, cos, exp, hypot, log, pow, sin, tan } = exact;
/** `count` numbers from `lo` to `hi`, off the round values. */
const spread = (lo: number, hi: number, count = 20_000) => Array.from({ length: count }, (_, i) => lo + ((hi - lo) * (i + 0.31)) / count);

describe('exact functions', () => {
  it('are as good as the built-in ones', () => {
    const worst = (mine: (x: number) => number, theirs: (x: number) => number, lo: number, hi: number, relative = true) =>
      Math.max(...spread(lo, hi).map((x) => Math.abs(mine(x) - theirs(x)) / (relative ? Math.abs(theirs(x)) : 1)));
    expect(worst(sin, Math.sin, -3000, 3000, false)).toBeLessThan(1e-15);
    expect(worst(cos, Math.cos, -3000, 3000, false)).toBeLessThan(1e-15);
    expect(worst(tan, Math.tan, -0.7853, 0.7853)).toBeLessThan(1e-15);
    expect(worst(exp, Math.exp, -700, 700)).toBeLessThan(1e-15);
    expect(worst(log, Math.log, 1e-6, 50, false)).toBeLessThan(1e-15);
    expect(worst(atan, Math.atan, -5, 5)).toBeLessThan(1e-15);
    expect(worst(asin, Math.asin, -1, 1)).toBeLessThan(1e-15);
    expect(worst(acos, Math.acos, -1, 1, false)).toBeLessThan(1e-15);
    for (const y of [0.7, 1 / 2.4, 1.3, 2.4]) expect(worst((x) => pow(x, y), (x) => Math.pow(x, y), 0, 1)).toBeLessThan(1e-14);
    for (const a of spread(-3.1, 3.1, 500)) expect(Math.abs(atan2(Math.sin(a), Math.cos(a)) - a)).toBeLessThan(1e-15);
  });

  it('meet the round values', () => {
    expect([sin(0), cos(0), exp(0), log(1), pow(0, 2.3), pow(1, 2.3), acos(1)]).toEqual([0, 1, 1, 0, 0, 1, 0]);
    expect([atan(1), atan(-1), asin(1), acos(-1), atan2(1, 0), atan2(-1, 0), atan2(0, 0)]).toEqual([Math.PI / 4, -Math.PI / 4, Math.PI / 2, Math.PI, Math.PI / 2, -Math.PI / 2, 0]);
    expect([exp(-800), exp(800), log(0), hypot(3, 4), hypot(2, 3, 6)]).toEqual([0, Infinity, -Infinity, 5, 7]);
    expect([log(-1), sin(NaN), atan(NaN)].every(Number.isNaN)).toBe(true);
  });

  it('give an arctangent that never falls', () => {
    const next = new Float64Array(1);
    const bits = new BigInt64Array(next.buffer);
    for (const x of [...spread(0.001, 1.2, 3000), ...Array.from({ length: 9 }, (_, i) => i / 8 + 1 / 16)]) {
      next[0] = x;
      let last = 0;
      for (let i = 0; i < 12; i++, bits[0]++) {
        expect(atan(next[0])).toBeGreaterThanOrEqual(last);
        last = atan(next[0]);
      }
    }
  });

  it('give the same bits on every machine', () => {
    const samples = [
      ...spread(-20, 20, 500).flatMap((x) => [sin(x), cos(x), tan(x / 26), exp(x), atan(x), log(x + 20), pow(x + 20, 0.7), hypot(x, 1.7, 0.3)]),
      ...spread(-1, 1, 500).flatMap((x) => [asin(x), acos(x), atan2(x, 0.4), atan2(0.4, x)]),
    ];
    let h = 2166136261;
    for (const byte of new Uint8Array(Float64Array.from(samples).buffer)) h = Math.imul(h ^ byte, 16777619);
    expect(h >>> 0).toBe(1224282645);
  });

  it('are the only ones that shape the planet', () => {
    const vague = /Math\.(sin|cos|tan|a?sinh?|a?cosh?|a?tanh?|atan2|exp|expm1|log|log2|log10|log1p|pow|hypot|cbrt)\(|\)\s*\*\*/;
    const files = ['src/core', 'src/world', 'src/world/atlas'].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((line, i) => expect(vague.test(line) ? `${f}:${i + 1} ${line.trim()}` : '').toBe(''));
  });
});
