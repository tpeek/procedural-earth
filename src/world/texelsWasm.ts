/** `texels.ts` and `surface.ts` in WebAssembly, two texels at a time. Read those first: they
 *  explain what the steps are for, and this file mirrors them operation by operation.
 *
 *  Where the reference leaves early or skips a step, both texels usually go the same way but
 *  need not. So most steps run regardless: their weights come out as 0, and mixing in 0 of a
 *  colour changes nothing. The rest choose between two results with a mask. */
import {
  add, and, any, choose, div, floatsToInts, floor, Func, int, ints, lane, le, load, loadByte, loadFloats, loadHalf, loadSplat, lt,
  gt, ltInts, mul, mulFloats, notEqualInts, or, pair, plus, pmax, pmin, product, shiftRight, shuffle, sqrt, sub, subInts, sum,
  times, toFloats, toInts, widenLowSigned, without, code, saturate, smoothstep, type Code, type Value,
} from '../core/wasm';
import { FACES } from '../core/cubeSphere';
import { SINE } from '../core/exact';
import { GRID_START } from './layout';
import { COLORS as C, LAPSE, prepare, type RGB } from './surface';
import { DRY, FIELD, GRID, GRID_WIDTH, MARGIN, reliefBoost, type Grid, type PaintJob } from './texels';

/** Constants of one tile, in doubles from the start of the job block. */
const JOB = {
  ex: 0, ey: 1, ez: 2, radius: 3, boost: 4, dry: 5, margin: 6, salt: 7, hidden: 8, band: 9, strand: 10, bed: 11,
  /** 1 where the spacing is fine enough for rock bands, and for silt on beds. */
  banded: 12, silted: 13,
} as const;

export function writeJob(g: Grid, { face, radius, spacing }: PaintJob): void {
  const at = prepare(spacing);
  const [ex, ey, ez] = FACES[face].u;
  const J = g.job;
  J[JOB.ex] = ex;
  J[JOB.ey] = ey;
  J[JOB.ez] = ez;
  J[JOB.radius] = radius;
  J[JOB.boost] = reliefBoost(spacing);
  J[JOB.dry] = spacing * DRY;
  J[JOB.margin] = spacing * MARGIN;
  J[JOB.salt] = at.salt;
  J[JOB.hidden] = at.hidden;
  J[JOB.band] = at.band;
  J[JOB.strand] = at.strand;
  J[JOB.bed] = at.bed;
  J[JOB.banded] = spacing < 400 ? 1 : 0;
  J[JOB.silted] = spacing < 2500 ? 1 : 0;
}

const ZERO = pair(0);
const ONE = pair(1);
/** `a * x + b * y + …`, left to right. */
const weigh = (...terms: [Value, Value][]): Code => {
  const [first, ...rest] = terms.map(([a, b]) => mul(code(a), code(b)));
  return sum(first, ...rest);
};

function sine(fn: Func, x: Code): Code {
  const a = fn.let(x);
  const k = fn.let(floor(add(mul(a, pair(SINE.perHalfTurn)), pair(0.5))));
  const r = fn.let(sub(sub(a, mul(k, pair(SINE.halfTurn))), mul(k, pair(SINE.rest))));
  const q = fn.let(mul(r, r));
  const p = SINE.series.slice(1).reduce<Code>((acc, c) => add(mul(acc, q), pair(c)), pair(SINE.series[0]));
  return fn.let(mul(add(r, product(r, q, p)), sub(ONE, mul(pair(2), sub(k, mul(pair(2), floor(mul(k, pair(0.5)))))))));
}

interface Sample {
  slope: Code;
  surface: Code;
  /** All ones where the ground is submerged. */
  wet: Code;
  field: (name: keyof typeof FIELD) => Code;
  job: (slot: number) => Code;
}

/** `shadeSurface`. Returns red, green, blue and texture, then clarity and a mask of sea ice. */
function shade(fn: Func, s: Sample) {
  const ramp = (e0: Value, e1: Value, x: Code) => smoothstep(fn, e0, e1, x);
  const [low, mid, high] = [s.field('varLow'), s.field('varMid'), s.field('varHigh')];
  const [temperature, riparian, mountain] = [s.field('temperature'), s.field('riparian'), s.field('mountain')];
  const [waterLevel, dunes, slope] = [s.field('waterLevel'), s.field('dunes'), s.slope];

  // climate
  const h = fn.let(pmax(ZERO, s.surface));
  const t = fn.let(sub(temperature, mul(pair(LAPSE), h)));
  const vale = fn.let(pmax(pair(-1), pmin(ONE, s.field('vale'))));
  const oasis = mul(riparian, ramp(3, 14, t));
  const jitter = fn.let(weigh([0.55, mid], [0.45, high]));
  const demand = add(pair(0.22), mul(pair(0.052), pmax(ZERO, add(t, pair(2)))));
  const humidity = saturate(div(s.field('precipitation'), mul(demand, pair(1.35))));
  const hum = fn.let(saturate(sum(humidity, mul(pair(0.09), mid), mul(pair(0.05), high), mul(pair(0.06), low), mul(pair(0.42), oasis), mul(pair(0.07), vale))));
  const warm = ramp(9, 21, t);
  const cold = ramp(7, 0, t);
  const summer = fn.let(sub(t, mul(pair(8), ramp(6, 24, temperature))));

  const clear = fn.let(saturate(sub(add(mul(ramp(8, 26, temperature), add(pair(0.72), mul(pair(0.5), low))), pair(0.12)), mul(pair(0.5), riparian))));
  const silty = mul(clear, sub(pair(0.6), mul(pair(0.45), riparian)));
  const clarity = fn.let(choose(silty, clear, gt(waterLevel, pair(0.5))));
  const white = fn.let(and(s.field('strand'), s.wet));
  fn.set(clarity, sub(clarity, mul(white, add(ONE, clarity))));

  // bareGround
  const redness = fn.let(mul(pair(0.8), ramp(-0.2, 0.7, add(low, mul(pair(0.12), mid)))));
  const mix = [...[0, 1, 2].map((k) => fn.let(add(pair(C.sand[k]), mul(pair(C.sandRed[k] - C.sand[k]), redness)))), fn.let(pair(0.5))];
  const blend = (c: RGB, texture: number, weight: Code) => {
    const w = fn.let(saturate(weight));
    [...c, texture].forEach((v, k) => fn.set(mix[k], add(mix[k], mul(sub(pair(v), mix[k]), w))));
  };
  /** Runs a step only if either texel gives it any weight. */
  const where = (weight: Code, step: () => void) => fn.when(any(gt(weight, ZERO)), step);
  const firm = fn.let(sub(ONE, dunes));
  const stony = ramp(-0.5, 0.7, sub(sub(add(mul(pair(0.3), mid), mul(pair(0.8), mountain)), mul(pair(0.3), low)), mul(pair(0.8), vale)));
  blend(C.gravel, 0.6, product(stony, pair(0.55), firm));
  blend(C.gravelDark, 0.68, product(ramp(0.05, 0.9, sub(weigh([0.35, mid], [0.5, high]), mul(pair(0.8), vale))), pair(0.55), firm));
  where(dunes, () => blend(C.sandPale, 0.5, product(dunes, ramp(0.3, -0.3, high), pair(0.45))));
  fn.when(any(and(lt(mid, pair(-0.45)), lt(hum, pair(0.25)))), () =>
    blend(C.salt, 0.52, product(ramp(-0.45, -0.8, mid), ramp(0.12, 0.02, slope), ramp(0.25, 0.1, hum), s.job(JOB.salt), ramp(-0.1, -0.5, low), pair(0.5))));

  // grassland
  blend(C.steppe, 0.4, ramp(0.1, 0.24, hum));
  const grassy = fn.let(mul(ramp(0.2, 0.42, hum), pair(0.9)));
  where(grassy, () => {
    blend(C.grass, 0.28, grassy);
    blend(C.savanna, 0.28, mul(grassy, warm));
  });
  blend(C.grass, 0.25, ramp(0.36, 0.56, add(hum, mul(pair(0.08), jitter))));

  // woodland
  const patch = fn.let(weigh([0.2, mid], [0.22, high]));
  const trees = fn.let(ramp(0.44, 0.7, add(hum, patch)));
  where(trees, () => {
    fn.set(trees, product(trees, ramp(-5.5, 1.5, sum(summer, mul(pair(2.2), high), mul(pair(1.5), vale))), ramp(0.95, 0.6, slope)));
    const thin = fn.let(mul(trees, pair(0.75)));
    blend(C.broadleafDry, 0.08, thin);
    blend(C.boreal, 0.08, mul(thin, cold));
    const dense = fn.let(mul(ramp(0.58, 0.88, add(hum, mul(pair(0.8), patch))), trees));
    where(dense, () => {
      const vary = fn.let(saturate(sum(pair(0.5), mul(pair(0.8), high), mul(pair(0.4), mid))));
      blend(C.broadleaf, 0.02, mul(dense, sub(ONE, cold)));
      blend(C.borealDark, 0.02, mul(dense, cold));
      blend(C.boreal, 0.02, product(dense, cold, vary, pair(0.6)));
      blend(C.rainforest, 0, mul(dense, warm));
      blend(C.rainforestLight, 0, product(dense, warm, vary, pair(0.5)));
    });
  });
  const tundra = ramp(1.5, -5, summer);
  where(tundra, () => {
    blend(C.tundra, 0.35, product(tundra, pair(0.9), sub(ONE, mul(pair(0.6), trees))));
    blend(C.tundraDark, 0.4, product(tundra, ramp(-0.2, 0.5, jitter), pair(0.6)));
  });

  // wetland
  where(riparian, () => {
    const flat = ramp(0.05, 0.008, slope);
    blend(C.wetland, 0.15, product(riparian, flat, ramp(0.35, 0.65, hum), ramp(0, 8, t), pair(0.65)));
  });

  // saltFlat
  const salt = s.field('salt');
  where(salt, () => {
    blend(C.playa, 0.5, mul(salt, pair(1.6)));
    blend(C.crust, 0.97, product(ramp(0.35, 0.8, sum(salt, mul(pair(0.22), mid), mul(pair(0.16), high))), salt, pair(0.96)));
  });

  // stone
  const hidden = mul(s.job(JOB.hidden), saturate(mul(mountain, pair(1.3))));
  const seen = add(slope, mul(hidden, add(pair(0.75), mul(pair(0.5), jitter))));
  const hold = fn.let(product(pair(0.42), hum, ramp(-4, 4, summer)));
  const steep = ramp(fn.let(add(pair(0.5), hold)), fn.let(add(pair(0.85), hold)), sum(seen, mul(pair(0.42), high), mul(pair(0.08), mid)));
  const alpine = mul(ramp(2, -3, t), ramp(0.15, 0.5, mountain));
  const arid = ramp(0.35, 0.1, hum);
  const rock = fn.let(pmax(steep, mul(alpine, pair(0.7))));
  where(rock, () => {
    blend(C.rock, 0.78, rock);
    blend(C.rockWarm, 0.76, product(rock, arid, pair(0.85)));
    blend(C.rockDark, 0.8, product(rock, ramp(-0.1, 0.6, jitter), pair(0.55)));
    const banded = fn.let(and(and(gt(arid, ZERO), gt(rock, pair(0.05))), gt(s.job(JOB.banded), ZERO)));
    fn.when(any(banded), () => {
      const band = fn.let(add(
        mul(sine(fn, add(mul(h, pair(0.105)), mul(pair(2.2), low))), pair(0.6)),
        mul(sine(fn, add(mul(h, pair(0.29)), pair(1.3))), pair(0.4)),
      ));
      const k = fn.let(add(ONE, product(pair(0.17), band, rock, arid, s.job(JOB.band))));
      const tint = [k, mul(k, sub(ONE, mul(pair(0.02), band))), mul(k, sub(ONE, mul(pair(0.05), band)))];
      tint.forEach((v, i) => fn.set(mix[i], choose(mul(mix[i], v), mix[i], banded)));
    });
  });
  const lava = s.field('lava');
  where(lava, () => blend(C.lava, 0.72, product(lava, add(pair(0.55), mul(pair(0.45), ramp(-0.2, 0.3, jitter))), ramp(0.95, 0.45, hum), pair(0.85))));

  // shore
  const coastal = fn.let(le(waterLevel, pair(0.01)));
  const sandy = fn.let(choose(sub(ONE, mul(pair(0.85), riparian)), ONE, coastal));
  const near = fn.let(without(
    ramp(fn.let(mul(pair(9), sandy)), fn.let(mul(pair(2.5), sandy)), add(sub(s.field('height'), waterLevel), product(pair(3), sandy, high))), s.wet,
  ));
  where(near, () => {
    const strand = fn.let(product(near, ramp(0.32, 0.1, slope), s.job(JOB.strand)));
    blend(C.beach, 0.5, and(mul(strand, ramp(-4, 4, t)), coastal));
    blend(C.mud, 0.5, without(product(strand, pair(0.35), sub(ONE, salt), sub(ONE, riparian)), coastal));
  });

  // bars
  const bars = fn.let(without(s.field('strand'), s.wet));
  where(bars, () => {
    const cover = fn.let(mul(bars, add(pair(0.8), mul(pair(0.4), jitter))));
    blend(C.gravel, 0.6, cover);
    blend(C.beach, 0.5, mul(cover, add(pair(0.25), mul(pair(0.4), warm))));
  });

  // ice
  const firn = fn.let(sum(t, mul(pair(2.6), mid), mul(pair(2.2), high), mul(pair(9), pmax(ZERO, sub(slope, pair(0.55))))));
  fn.when(any(lt(firn, pair(-3.5))), () => {
    const snow = ramp(-7, -10.5, add(firn, mul(pair(2.2), arid)));
    const dust = mul(ramp(-3.5, -9, firn), pair(0.42));
    blend(C.snow, 1, mul(pmax(snow, dust), ramp(1.25, 0.75, slope)));
    blend(C.ice, 0.96, product(snow, ramp(0.1, 0.5, sub(ZERO, mid)), pair(0.5)));
  });
  const river = s.field('riverCover');
  where(river, () => blend(C.river, 0.3, product(river, ramp(-6, -2, t), pair(0.92))));

  const frozen = fn.let(ZERO);
  fn.when(any(s.wet), () => {
    // waterBed
    blend(C.seabed, 0.5, and(s.job(JOB.bed), s.wet));
    fn.set(mix[3], choose(pair(0.5), mix[3], s.wet));
    const silt = add(mul(ramp(0.1, 0.5, mid), pair(0.5)), and(pair(0.5), gt(waterLevel, pair(0.01))));
    blend(C.mud, 0.5, and(silt, and(s.wet, gt(s.job(JOB.silted), ZERO))));
    where(salt, () => blend(C.crust, 0.5, and(product(salt, s.job(JOB.bed), pair(0.7)), s.wet)));

    const freezing = lt(sum(temperature, mul(pair(3.2), mid), mul(pair(2.4), high), mul(pair(1.5), low)), pair(-11.5));
    fn.set(frozen, and(and(s.wet, freezing), lt(waterLevel, ONE)));
    fn.when(any(frozen), () => {
      const w = fn.let(mul(ramp(0, 0.6, jitter), pair(0.8)));
      const ice = [...C.ice, 0.95];
      [...C.snow, 1].forEach((v, k) => fn.set(mix[k], choose(add(pair(v), mul(sub(pair(ice[k]), pair(v)), w)), mix[k], frozen)));
    });
  });
  return { mix, clarity, frozen };
}

/** Lanes 0 and 1 of two vectors, side by side. */
const LOW_HALVES = [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23];
/** Takes the low 16 bits of eight integers, first texel first. */
const PACK = [0, 1, 8, 9, 16, 17, 24, 25, 4, 5, 12, 13, 20, 21, 28, 29];

/** `toHalf` for two pairs of doubles: 16-bit results in four 32-bit lanes. */
const toHalves = (fn: Func, a: Code, b: Code): Code => halfBits(fn, fn.let(shuffle(toFloats(a), toFloats(b), LOW_HALVES)));

/** The same for a local that holds four floats. */
export function halfBits(fn: Func, v: Code): Code {
  const size = fn.let(and(v, ints(0x7fffffff)));
  const sign = and(shiftRight(v, 16), ints(0x8000));
  // Small numbers have a fixed step of 2^-24, so they convert like integers.
  const small = floatsToInts(mulFloats(size, ints(0x4b800000)));
  const normal = subInts(shiftRight(size, 13), ints(112 << 10));
  const fits = choose(normal, ints(0x7bff), ltInts(size, ints(143 << 23)));
  return fn.let(or(choose(small, fits, ltInts(size, ints(113 << 23))), sign));
}

export function buildPaint(): Func {
  const fn = new Func('paint', ['i32']);
  const at = (block: number) => GRID_START + block;
  const row = GRID_WIDTH * 8;
  const constants = Object.values(JOB).map((slot) => fn.let(loadSplat(int(at(GRID.job)), slot * 8)));
  const job = (slot: number) => constants[slot];
  const R = job(JOB.radius);
  const width = fn.param(0);
  fn.each(int(0), width, 1, (j) => {
    // Addresses: samples of 8 and of 4 bytes, then colours of 4 bytes and data of 8.
    const g0 = fn.let(times(plus(times(plus(j, int(1)), int(GRID_WIDTH)), int(1)), int(4)), 'i32');
    const k0 = fn.let(times(times(j, width), int(4)), 'i32');
    fn.each(int(0), width, 2, (i) => {
      const q = fn.let(plus(g0, times(i, int(4))), 'i32');
      const p = fn.let(times(q, int(2)), 'i32');
      const out = fn.let(plus(k0, times(i, int(4))), 'i32');
      const planes = [GRID.x, GRID.y, GRID.z].map(at);
      const e = [JOB.ex, JOB.ey, JOB.ez].map(job);
      const u = planes.map((o) => fn.let(load(p, o)));
      const dot = (a: Code[], b: Code[]) => fn.let(weigh([a[0], b[0]], [a[1], b[1]], [a[2], b[2]]));
      const du = dot(e, u);
      const raw = u.map((v, k) => fn.let(sub(e[k], mul(du, v))));
      const tl = fn.let(div(ONE, sqrt(dot(raw, raw))));
      const T = raw.map((v) => fn.let(mul(v, tl)));
      const B = [[1, 2], [2, 0], [0, 1]].map(([a, b]) => fn.let(sub(mul(u[a], T[b]), mul(u[b], T[a]))));
      const between = (o: number, step: number) => sub(load(p, o + step), load(p, o - step));
      const a = planes.map((o) => fn.let(mul(between(o, 8), R)));
      const c = planes.map((o) => fn.let(mul(between(o, row), R)));
      const [a1, b1, a2, b2] = [dot(a, T), dot(a, B), dot(c, T), dot(c, B)];
      const h1 = fn.let(between(at(GRID.surface), 8));
      const h2 = fn.let(between(at(GRID.surface), row));
      const det = fn.let(div(ONE, sub(mul(a1, b2), mul(a2, b1))));
      const gT = fn.let(mul(sub(mul(h1, b2), mul(h2, b1)), det));
      const gB = fn.let(mul(sub(mul(a1, h2), mul(a2, h1)), det));

      const fields = new Map<string, Code>();
      const plane = (name: keyof typeof FIELD) => at(GRID.fields) + FIELD[name] * GRID.plane;
      for (const name of Object.keys(FIELD) as (keyof typeof FIELD)[]) if (name !== 'wet') fields.set(name, fn.let(loadFloats(q, plane(name))));
      const field = (name: keyof typeof FIELD) => fields.get(name)!;
      const wet = fn.let(gt(loadFloats(q, plane('wet')), ZERO));
      const { mix, clarity, frozen } = shade(fn, {
        slope: fn.let(sqrt(add(mul(gT, gT), mul(gB, gB)))), surface: fn.let(load(p, at(GRID.surface))), wet, field, job,
      });

      const steps = mix.slice(0, 3).map((v) => fn.let(toInts(mul(saturate(v), pair(4096)))));
      const texture = fn.let(toInts(floor(add(mul(pair(255), saturate(mix[3])), pair(0.5)))));
      for (const l of [0, 1]) {
        steps.forEach((v, k) => fn.storeByte(out, at(GRID.color) + l * 4 + k, loadByte(lane(v, l), at(GRID.srgb))));
        fn.storeByte(out, at(GRID.color) + l * 4 + 3, lane(texture, l));
      }

      const above = fn.let(sub(field('height'), field('waterLevel')));
      const up = GRID_WIDTH * 4;
      const beside = [-4, 4, -up, up, -up - 4, -up + 4, up - 4, up + 4].map((o) => loadHalf(q, plane('wet') + o));
      const shore = widenLowSigned(notEqualInts(or(beside[0], ...beside.slice(1)), ints(0)));
      const damp = pmin(job(JOB.dry), pmax(above, job(JOB.margin)));
      const depth = choose(pmin(above, pair(-0.01)), choose(damp, job(JOB.dry), shore), without(wet, frozen));
      const slopes = toHalves(fn, mul(gT, job(JOB.boost)), mul(gB, job(JOB.boost)));
      const water = toHalves(fn, pmax(pair(-9000), pmin(pair(9000), depth)), clarity);
      fn.store(times(out, int(2)), at(GRID.data), shuffle(slopes, water, PACK));
    });
  });
  return fn;
}
