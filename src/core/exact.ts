/** Functions that give the same bits in every browser. The language leaves the last digit of
 *  `Math.sin`, `Math.exp` and the like to each browser, and one digit can move a river. These
 *  use only + − × ÷ and square roots, which all must round alike. Good to about 15 digits.
 *  Everything that shapes the planet uses them; `exact.test.ts` keeps it that way. */

/** Terms of a Taylor series, highest power first. */
const taylor = (from: number, step: number, count: number, term: (n: number, factorial: number) => number): number[] => {
  const out: number[] = [];
  for (let i = 0, n = from; i < count; i++, n += step) {
    let factorial = 1;
    for (let k = 2; k <= n; k++) factorial *= k;
    out.unshift(term(n, factorial));
  }
  return out;
};
const sum = (terms: readonly number[], x: number): number => {
  let p = terms[0];
  for (let i = 1; i < terms.length; i++) p = p * x + terms[i];
  return p;
};

/** π in two parts, the first short enough that whole multiples of it are exact; then the
 *  series from the 19th power down to the 3rd. `texelsWasm.ts` repeats `sin` from these. */
export const SINE = {
  perHalfTurn: 1 / Math.PI, halfTurn: 3.1415926534682512, rest: 1.2154201013012384e-10,
  series: taylor(3, 2, 9, (n, f) => (n % 4 === 3 ? -1 : 1) / f),
};
const COSINE = taylor(2, 2, 10, (n, f) => (n % 4 === 2 ? -1 : 1) / f);

/** For |x| up to some thousands. */
export function sin(x: number): number {
  const k = Math.floor(x * SINE.perHalfTurn + 0.5);
  const r = x - k * SINE.halfTurn - k * SINE.rest;
  const q = r * r;
  return (r + r * q * sum(SINE.series, q)) * (1 - 2 * (k - 2 * Math.floor(k * 0.5)));
}
/** For |x| up to some thousands. */
export function cos(x: number): number {
  const k = Math.floor(x * SINE.perHalfTurn + 0.5);
  const r = x - k * SINE.halfTurn - k * SINE.rest;
  const q = r * r;
  return (1 + q * sum(COSINE, q)) * (1 - 2 * (k - 2 * Math.floor(k * 0.5)));
}
export const tan = (x: number): number => sin(x) / cos(x);

/** ln 2 in two parts, split like π. */
const LN2 = 0.6931471803691238;
const LN2_REST = 1.9082149292705877e-10;
const EXP = taylor(0, 1, 14, (_, f) => 1 / f);
/** 2^k for k from −1074 to 1023. */
const POWERS = new Float64Array(2098);
POWERS[1074] = 1;
for (let i = 1075; i < POWERS.length; i++) POWERS[i] = POWERS[i - 1] * 2;
for (let i = 1073; i >= 0; i--) POWERS[i] = POWERS[i + 1] / 2;

export function exp(x: number): number {
  if (x > 709) return Infinity;
  if (x < -744) return 0;
  const k = Math.floor(x * Math.LOG2E + 0.5);
  return sum(EXP, x - k * LN2 - k * LN2_REST) * POWERS[k + 1074];
}

const LOG = Array.from({ length: 11 }, (_, i) => 1 / (23 - 2 * i));
/** Natural logarithm. */
export function log(x: number): number {
  if (!(x > 0 && x < Infinity)) return x === 0 ? -Infinity : x > 0 ? x : NaN;
  let k = 0;
  for (; x > Math.SQRT2; x /= 2) k++;
  for (; x < Math.SQRT1_2; x *= 2) k--;
  const f = (x - 1) / (x + 1);
  const q = f * f;
  return k * LN2 + (k * LN2_REST + 2 * (f + f * q * sum(LOG, q)));
}
/** x to the power y, for x ≥ 0 and y > 0. */
export const pow = (x: number, y: number): number => (x === 0 ? 0 : exp(y * log(x)));

/** Arctangents of 0, 1/8, 2/8 … 1. */
const ANGLES = [
  0, 0.12435499454676144, 0.24497866312686414, 0.3587706702705722, 0.4636476090008061,
  0.5585993153435624, 0.6435011087932844, 0.7188299996216245, 0.7853981633974483,
];
const ATAN = Array.from({ length: 6 }, (_, i) => (i % 2 ? -1 : 1) / (13 - 2 * i));
/** Never falls as x grows, not even in the last digit; that keeps points in the right cell. */
export function atan(x: number): number {
  const a = Math.abs(x);
  const slope = a > 1 ? 1 / a : a;
  const k = Math.floor(slope * 8 + 0.5);
  // What is left after the nearest known angle is so small that a short series does.
  const t = (slope - k / 8) / (1 + (slope * k) / 8);
  const q = t * t;
  const small = ANGLES[k] + (t + t * q * sum(ATAN, q));
  const y = a > 1 ? Math.PI / 2 - small : small;
  return x < 0 ? -y : y;
}
export function atan2(y: number, x: number): number {
  if (x > 0) return atan(y / x);
  if (x < 0) return atan(y / x) + (y < 0 ? -Math.PI : Math.PI);
  return y > 0 ? Math.PI / 2 : y < 0 ? -Math.PI / 2 : 0;
}
export const asin = (x: number): number => atan2(x, Math.sqrt((1 - x) * (1 + x)));
export const acos = (x: number): number => atan2(Math.sqrt((1 - x) * (1 + x)), x);

export const hypot = (x: number, y: number, z = 0): number => Math.sqrt(x * x + y * y + z * z);
