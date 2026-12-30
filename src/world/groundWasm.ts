/** `ground.ts` in WebAssembly, two points at a time. Read that file first: it explains what
 *  the steps are for, and this one mirrors it operation by operation.
 *
 *  Where the reference skips a step, a pair does so only if neither point needs it. Otherwise
 *  both go through and masks keep the result from the point that should have skipped. */
import {
  abs, add, and, any, choose, div, equal, floor, fromInts, Func, gt, halve, hasBits, highs, int, ints, lane, le, load, loadByte, loadFloat,
  loadFloats, loadInt, loadSplat, loadSplat32, lows, lt, minus, mul, mulInts, notEqual, or, pair, plus, pmax, pmin, product, shiftLeft64, shiftRight,
  shuffle, smoothstep, splatInt, sqrt, sub, sum, times, toFloats, toInts, widenLow, without, xor, type Code, type Value,
} from '../core/wasm';
import { CH, CHANNELS, KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE } from './atlas/format';
import { BALL, HEAD, NEAR } from './atlasMemory';
import { BANK, BARS, BENCH, BRIM, CALM, FRAY, LEVELLED, RAGGED, SHORE, SOFT, SOURCE, STEEP, TAME, THREAD, TRY, YIELD } from './ground';
import { AT, ATLAS_START, BATCH, CELL, DUNE, GRID_START, LAND, MEANDER, OUT, S } from './layout';
import { BEND, BRAID, BRINK, CHURN, DROP, LEAN, LOOP, PLAIN, ROUND, SIZE } from './meander';
import { gnoise } from './octavesWasm';
import { FIELD, GRID } from './texels';

const ZERO = pair(0);
const ONE = pair(1);
const SIGN = pair(-0);
const ALL = equal(ZERO, ZERO);
const negate = (v: Code): Code => xor(v, SIGN);
const not = (mask: Code): Code => xor(mask, ALL);

/** Byte offsets from a point's own address. */
const state = (field: number) => (AT.state + field) * 8;
const cells = (field: number) => (AT.cells + field) * 8;
const out = (field: number) => (AT.out + field) * 8;

/** Reads the atlas header: addresses and whole numbers, or doubles for both lanes. */
const address = (fn: Func, slot: number): Code => fn.let(loadInt(int(ATLAS_START + slot * 8)), 'i32');
const constant = (fn: Func, slot: number): Code => fn.let(loadSplat(int(ATLAS_START + slot * 8)));

export function buildSurvey(): Func {
  const fn = new Func('survey', ['i32']);
  const [fields, lake, P] = [HEAD.fields, HEAD.lake, HEAD.stride].map((s) => address(fn, s));
  const vertex = CHANNELS * 4;
  const row = fn.let(times(P, int(vertex)), 'i32');
  const lakeRow = fn.let(times(P, int(4)), 'i32');
  fn.each(int(0), fn.param(0), 16, (p) => {
    const get = (field: number) => fn.let(load(p, cells(field)));
    const cell = fn.let(toInts(get(CELL.cell)));
    const u = get(CELL.u);
    const v = get(CELL.v);
    const cubic = (t: Code) => [
      mul(t, add(pair(-0.5), mul(t, sub(ONE, mul(pair(0.5), t))))),
      add(ONE, product(t, t, add(pair(-2.5), mul(pair(1.5), t)))),
      mul(t, add(pair(0.5), mul(t, sub(pair(2), mul(pair(1.5), t))))),
      product(t, t, add(pair(-0.5), mul(pair(0.5), t))),
    ].map((w) => fn.let(w));
    const [cx, cy] = [cubic(u), cubic(v)];
    const [nu, nv] = [u, v].map((t) => fn.let(sub(ONE, t)));
    const corners = [mul(nu, nv), mul(u, nv), mul(nu, v), mul(u, v)].map((w) => fn.let(w));

    // Channels lie side by side, so here each lane is a channel and points take turns.
    const [first, second] = [0, 1].map((i) => {
      const own = (w: Code) => fn.let((i ? highs : lows)(w, w));
      const o = fn.let(plus(fields, times(lane(cell, i), int(vertex))), 'i32');
      const [wx, wy] = [cx, cy].map((c) => c.map(own));
      let relief: Code | null = null;
      for (let b = 0; b < 4; b++) {
        const from = fn.let(plus(minus(o, int(vertex)), times(row, int(b - 1))), 'i32');
        const [f0, ...rest] = wx.map((w, a) => mul(w, loadFloats(from, a * vertex)));
        const part = mul(wy[b], sum(f0, ...rest));
        relief = fn.let(relief ? add(relief, part) : part);
      }
      const next = fn.let(plus(o, row), 'i32');
      const w = corners.map(own);
      const between = (channel: number) => fn.let(sum(
        mul(loadFloats(o, channel * 4), w[0]), mul(loadFloats(o, vertex + channel * 4), w[1]),
        mul(loadFloats(next, channel * 4), w[2]), mul(loadFloats(next, vertex + channel * 4), w[3])));
      const l = fn.let(plus(lake, times(lane(cell, i), int(4))), 'i32');
      return { relief: relief!, pairs: [2, 4, 6].map(between), lakes: [loadFloats(l), loadFloats(plus(l, lakeRow))].map((x) => fn.let(x)) };
    });
    const channel = (c: number) => {
      const of = (s: typeof first) => (c < 2 ? s.relief : s.pairs[(c >> 1) - 1]);
      return (c & 1 ? highs : lows)(of(first), of(second));
    };

    const lakes = [lows(first.lakes[0], second.lakes[0]), highs(first.lakes[0], second.lakes[0]), lows(first.lakes[1], second.lakes[1]), highs(first.lakes[1], second.lakes[1])];
    const [c0, ...cs] = lakes.map((level, k) => and(corners[k], notEqual(level, pair(NO_LAKE))));
    const lakeCover = fn.let(sum(c0, ...cs));
    const M = pmin(pmax(channel(CH.mountain), ZERO), pair(1.25));
    const m = mul(M, sub(ONE, mul(pair(0.88), smoothstep(fn, 0, 0.7, lakeCover))));
    for (const [field, value] of [
      [S.h, channel(CH.elevation)], [S.m, m], [S.lakeCover, lakeCover], [S.temperature, channel(CH.temperature)],
      [S.precipitation, pmax(channel(CH.precipitation), ZERO)], [S.salt, channel(CH.salt)],
      [S.gx, channel(CH.gradX)], [S.gy, channel(CH.gradY)], [S.gz, channel(CH.gradZ)], [S.lava, ZERO], [S.bold, ZERO],
    ] as const) fn.store(p, state(field), value);
  });
  return fn;
}

export function buildCharacter(): Func {
  const fn = new Func('character', ['i32']);
  fn.each(int(0), fn.param(0), 16, (p) => {
    const get = (field: number) => fn.let(load(p, state(field)));
    const ramp = (e0: number, e1: number, x: Code) => smoothstep(fn, e0, e1, x);
    const [h, m] = [get(S.h), get(S.m)];
    const rugged = ramp(-0.45, 0.5, get(S.rugged));
    const land = ramp(-700, 120, h);
    const dry = ramp(0.7, 0.15, get(S.precipitation));
    const hills = mul(sum(pair(14), product(pair(150), rugged, rugged), mul(pair(420), m)), add(pair(0.35), mul(pair(0.65), land)));
    const cut = product(
      sum(pair(0.34), mul(pair(0.8), pmin(ONE, mul(m, pair(1.4)))), mul(pair(0.3), get(S.lava))),
      add(pair(0.1), mul(pair(0.9), ramp(-60, 40, h))), add(pair(0.8), mul(pair(0.3), dry)));
    const bold = fn.let(add(pair(0.16), mul(pair(0.84), pmin(ONE, add(mul(m, pair(2.2)), mul(get(S.bold), pair(8)))))));
    const shore = ramp(0, 0.3, get(S.lakeCover));
    const calm = fn.let(product(pmin(ONE, mul(sub(ONE, bold), pair(CALM))), ramp(-20, 40, h), sub(ONE, shore)));
    const less = (share: number) => sub(ONE, mul(pair(share), calm));
    for (const [field, value] of [
      [S.ah, product(add(hills, mul(pair(190), sub(ONE, land))), sub(ONE, mul(pair(0.75), ramp(0, 0.7, get(S.lakeCover)))), less(YIELD.hills), sub(ONE, mul(pair(LEVELLED), ramp(0, 8, get(S.salt)))))],
      [S.am, product(pair(1750), m, add(pair(0.25), mul(pair(0.75), land)), less(YIELD.peaks))],
      [S.weight, ONE], [S.mid, ZERO], [S.high, ZERO], [S.vale, ZERO], [S.cut, cut],
      [S.dx, sub(get(S.dx), load(p))], [S.dy, sub(get(S.dy), load(p, BATCH * 8))], [S.dz, sub(get(S.dz), load(p, 2 * BATCH * 8))],
      [S.h, add(h, product(pair(740), m, land))], [S.rugged, rugged], [S.bold, bold], [S.calm, calm],
    ] as const) fn.store(p, state(field), value);
  });
  return fn;
}

/** `AtlasMemory.cellOf`, as whole numbers in doubles. */
function cellOf(fn: Func, x: Code, y: Code, z: Code, edges: Code): Code {
  const [row, face, scale] = [HEAD.row, HEAD.face, HEAD.scale].map((s) => constant(fn, s));
  const [ax, ay, az] = [x, y, z].map((v) => fn.let(abs(v)));
  const isX = fn.let(and(le(ay, ax), le(az, ax)));
  const isY = fn.let(without(le(az, ay), isX));
  /** The value for faces along x, y or z. */
  const by = (vx: Code, vy: Code, vz: Code) => choose(vx, choose(vy, vz, isY), isX);
  const major = fn.let(by(ax, ay, az));
  const front = fn.let(gt(by(x, y, z), ZERO));
  const away = fn.let(choose(negate(z), z, front));
  const a = fn.let(div(by(away, x, choose(x, negate(x), front)), major));
  const b = fn.let(div(by(y, away, y), major));
  const columnOf = (v: Code) => {
    const slice = fn.let(toInts(mul(add(v, ONE), scale)));
    const [e0, e1] = [0, 1].map((i) => fn.let(load(plus(edges, times(lane(slice, i), int(16))))));
    return add(lows(e0, e1), and(le(highs(e0, e1), v), ONE));
  };
  const side = add(by(ZERO, pair(2), pair(4)), choose(ZERO, ONE, front));
  return fn.let(sum(mul(side, face), mul(add(columnOf(b), ONE), row), columnOf(a), ONE));
}

/** Parameters: first and last point, then the ends of the lists of dunes and of meanders. */
export function buildLand(): Func {
  const fn = new Func('land', ['i32', 'i32', 'i32', 'i32']);
  const [lake, first, passing, near, courses, balls, edges, P] = [HEAD.lake, HEAD.first, HEAD.passing, HEAD.near, HEAD.rivers, HEAD.balls, HEAD.edges, HEAD.stride].map((s) => address(fn, s));
  const lakeRow = fn.let(times(P, int(4)), 'i32');
  const [R, spacing, benches, coast] = [LAND.radius, LAND.spacing, LAND.bench, LAND.coast].map((s) => fn.let(loadSplat(int((AT.land + s) * 8))));
  const ramp = (e0: Value, e1: Value, x: Code) => smoothstep(fn, e0, e1, x);

  fn.each(fn.param(0), fn.param(1), 16, (p) => {
    const get = (field: number) => fn.let(load(p, state(field)));
    const [wx, wy, wz] = [S.dx, S.dy, S.dz].map((d, k) => fn.let(add(load(p, k * BATCH * 8), load(p, state(d)))));
    const [m, rugged, low, mid, lakeCover, h] = [S.m, S.rugged, S.low, S.mid, S.lakeCover, S.h].map(get);
    const cell = cellOf(fn, wx, wy, wz, edges);
    const cellInts = fn.let(toInts(cell));
    const at = [0, 1].map((i) => fn.let(lane(cellInts, i), 'i32'));
    /** Replaces h where the mask holds. */
    const raise = (value: Code, mask: Code) => fn.set(h, choose(value, h, mask));

    const lakeLevel = fn.let(pair(NO_LAKE));
    fn.when(any(gt(lakeCover, ZERO)), () => {
      const highest = at.map((c) => {
        const l = fn.let(plus(lake, times(c, int(4))), 'i32');
        return fn.let(pmax(loadFloats(l), loadFloats(plus(l, lakeRow))));
      });
      fn.set(lakeLevel, choose(pmax(lows(highest[0], highest[1]), highs(highest[0], highest[1])), pair(NO_LAKE), gt(lakeCover, ZERO)));
    });
    const rise = get(S.salt);
    const brine = fn.let(and(ramp(0.5, 4, rise), notEqual(lakeLevel, pair(NO_LAKE))));
    const salt = fn.let(ZERO);
    fn.when(any(gt(brine, ZERO)), () => {
      fn.set(salt, and(mul(ramp(rise, fn.let(mul(rise, pair(0.4))), sub(h, lakeLevel)), brine), gt(brine, ZERO)));
    });

    const arid = fn.let(mul(ramp(0.42, 0.14, get(S.precipitation)), ramp(2, 10, sub(get(S.temperature), mul(pair(0.0062), h)))));
    const benched = fn.let(and(and(gt(arid, ZERO), gt(h, pair(60))), gt(benches, ZERO)));
    fn.when(any(benched), () => {
      const amount = fn.let(product(arid, ramp(0.1, 0.45, m), ramp(0.35, 0.75, rugged), benches, pair(0.72)));
      const q = fn.let(add(div(h, pair(BENCH)), mul(pair(0.35), low)));
      const b = fn.let(floor(q));
      const step = sub(add(b, ramp(0.52, 0.86, sub(q, b))), q);
      raise(add(h, product(amount, step, pair(BENCH))), and(benched, gt(amount, ZERO)));
    });

    const sand = fn.let(ZERO);
    const sandy = fn.let(and(and(gt(arid, pair(0.4)), lt(m, pair(0.35))), gt(h, pair(5))));
    fn.when(any(sandy), () => {
      const lie = add(sub(add(low, mul(pair(0.25), mid)), mul(pair(0.35), rugged)), pair(0.12));
      fn.set(sand, and(product(ramp(0.4, 0.9, arid), ramp(0.35, 0.12, m), ramp(0.02, 0.3, lie), sub(ONE, salt)), sandy));
      fn.when(any(gt(sand, ZERO)), () => {
        const height = fn.let(ZERO);
        const along = fn.let(mul(sum(mul(wx, pair(0.62)), mul(wy, pair(0.35)), mul(wz, pair(0.7))), R));
        fn.each(int(AT.dunes * 8), fn.param(2), DUNE.size * 8, (o) => {
          const f = fn.let(loadSplat(o, DUNE.freq * 8));
          const [nx, ny, nz] = [wx, wy, wz].map((v) => fn.let(mul(v, f)));
          const n = gnoise(fn, nx, ny, nz, fn.let(loadSplat32(o)), false).v;
          const q = fn.let(sum(div(along, loadSplat(o, DUNE.lambda * 8)), mul(n, pair(2.6)), mul(mid, loadSplat(o, DUNE.bend * 8))));
          const t = fn.let(sub(q, floor(q)));
          const shape = choose(ramp(0, 0.72, t), sub(ONE, ramp(0.72, 1, t)), lt(t, pair(0.72)));
          fn.set(height, add(height, product(loadSplat(o, DUNE.amp * 8), shape, add(pair(0.55), mul(pair(0.6), n)))));
        });
        raise(add(h, mul(sand, height)), gt(sand, ZERO));
      });
    });

    const shore = fn.let(and(and(gt(h, pair(-30)), lt(h, pair(60))), gt(coast, ZERO)));
    fn.when(any(shore), () => {
      const soft = mul(ramp(0.55, 0.25, rugged), ramp(0.5, 0.2, m));
      const flat = sub(ONE, product(pair(0.72), soft, coast, sub(ONE, ramp(0, 1, div(abs(h), pair(14))))));
      raise(mul(h, flat), and(shore, and(gt(h, pair(-12)), lt(h, pair(14)))));
      const cliff = mul(ramp(0.55, 0.9, rugged), coast);
      raise(add(h, product(cliff, pair(26), ramp(0.4, 5, h), ramp(60, 15, h))), and(shore, gt(h, ZERO)));
    });

    const level = fn.let(ZERO);
    const wet = fn.let(lt(h, ZERO));
    const riparian = fn.let(ZERO);
    const riverCover = fn.let(ZERO);
    const strand = fn.let(ZERO);
    const lakeside = fn.let(notEqual(lakeLevel, pair(NO_LAKE)));
    fn.when(any(lakeside), () => {
      const drop = fn.let(sub(ONE, ramp(0.15, 0.6, lakeCover)));
      const sill = fn.let(sum(lakeLevel, mul(pair(34), sub(pair(0.62), lakeCover)), mul(pair(9), mid)));
      const lift = product(sub(sill, h), ramp(0, 0.3, lakeCover), ramp(0.62, 0.42, lakeCover));
      raise(add(h, lift), and(lakeside, and(lt(lakeCover, pair(0.62)), lt(h, sill))));
      const local = fn.let(choose(sub(lakeLevel, mul(drop, pair(40))), pair(NO_LAKE), gt(lakeCover, pair(0.24))));
      const under = fn.let(and(lakeside, lt(h, local)));
      const beside = without(and(lakeside, and(gt(lakeLevel, ZERO), lt(h, add(lakeLevel, pair(400))))), under);
      fn.set(level, choose(local, and(pmax(ZERO, pmin(local, sub(h, pair(0.5)))), beside), under));
      fn.set(wet, or(wet, under));
      fn.set(riparian, and(pmax(ZERO, product(ramp(24, 0, sub(h, local)), sub(ONE, drop), pair(0.8), sub(ONE, brine))), lakeside));
    });

    const flags = at.map((c) => fn.let(hasBits(loadByte(plus(near, c)), NEAR.river), 'i32'));
    fn.when(plus(flags[0], flags[1]), () => {
      const here = fn.let(lows(...(flags.map((f) => notEqual(splatInt(f), ZERO)) as [Code, Code])));
      fn.when(any(here), () => {
        const point = { at: [wx, wy, wz], h, m, mid, vale: get(S.vale), high: get(S.high), wet, level };
        const { past, bz, bw, firm, built, mid: middle, bend, braid, bars, rush, green, raised, lift, cut } = shapeValleys(fn, point, { cell, at, here, R, spacing, first, passing, courses, balls });
        const grown = fn.let(gt(raised, ZERO));
        raise(add(h, raised), grown);
        fn.set(wet, choose(lt(h, level), wet, grown));
        const clear = fn.let(and(gt(firm, ZERO), or(not(wet), gt(bz, add(level, pair(4))), gt(built, ZERO))));
        fn.when(any(clear), () => {
          const narrow = ramp(mul(spacing, pair(1.7)), mul(spacing, pair(0.9)), bw);
          const onLand = fn.let(gt(past, ZERO));
          const r = fn.let(div(middle, bw));
          // Beside the river.
          const dry = pmax(ramp(0, SHORE, sub(h, level)), ramp(500, 60, past));
          const more = fn.let(sub(lift, raised));
          const ground = fn.let(add(h, sub(sub(more, mul(pmin(more, pair(SHORE)), sub(ONE, dry))), cut)));
          const bar = fn.let(and(product(bend, bw, pair(1.3)), lt(r, ZERO)));
          const slope = fn.let(pmax(bar, mul(pair(BRIM.width), ramp(BRIM.from, BRIM.full, spacing))));
          const close = fn.let(and(lt(past, slope), gt(ground, bz)));
          const sunk = add(ground, product(sub(add(bz, pair(0.15)), ground), sub(ONE, ramp(ZERO, slope, past)), firm));
          fn.set(ground, choose(sunk, ground, close));
          const bare = and(mul(ramp(bar, fn.let(mul(bar, pair(0.7))), past), sub(ONE, narrow)), and(close, lt(past, bar)));
          const table = fn.let(choose(level, pmax(level, pmin(bz, sub(ground, pair(0.05)))), or(wet, le(add(bw, mul(pair(3), spacing)), past))));
          // On the river.
          const deep = fn.let(product(add(pair(2.2), mul(pair(0.018), bw)), sub(ONE, mul(r, r)), add(ONE, product(pair(0.6), bend, r))));
          const rise = fn.let(sub(mul(mul(braid, bars), ramp(0.1, 0.35, braid)), mul(sub(ONE, braid), deep)));
          const bed = add(bz, rise);
          const change = fn.let(sub(choose(add(bz, pair(BANK)), bed, gt(narrow, pair(0.5))), h));
          const course = fn.let(add(h, mul(choose(pmin(ZERO, change), change, grown), firm)));
          const water = fn.let(mul(bz, firm));
          const afloat = fn.let(lt(course, water));
          const gravel = choose(ramp(0.02, 0.25, rush), mul(ramp(1.7, 1.1, rise), sub(ONE, narrow)), afloat);

          raise(choose(ground, course, onLand), clear);
          fn.set(strand, and(choose(bare, gravel, onLand), clear));
          fn.set(level, choose(choose(table, water, onLand), level, clear));
          fn.set(wet, choose(choose(lt(ground, table), afloat, onLand), wet, clear));
          const size = fn.let(pmax(bw, mul(spacing, pair(0.75))));
          const cover = product(narrow, pmin(ONE, div(mul(bw, pair(1.5)), spacing)), ramp(mul(size, pair(1.4)), mul(size, pair(0.5)), add(past, bw)));
          fn.set(riverCover, and(cover, clear));
        });
        fn.set(riparian, pmax(riparian, green));
      });
    });

    for (const [field, value] of [
      [OUT.surface, choose(level, h, wet)], [OUT.height, h], [OUT.waterLevel, level], [OUT.wet, and(ONE, wet)],
      [OUT.riparian, riparian], [OUT.riverCover, riverCover], [OUT.dunes, sand], [OUT.salt, salt], [OUT.strand, strand],
    ] as const) fn.store(p, out(field), value);
  });
  return fn;
}

/** What is known of a pair of points by the time rivers come in. */
interface Point {
  /** Macro coordinates. */
  at: Code[];
  h: Code;
  m: Code;
  mid: Code;
  vale: Code;
  high: Code;
  wet: Code;
  level: Code;
}
interface Search {
  cell: Code;
  /** The cells again, as plain integers. */
  at: Code[];
  /** Mask of the points that have rivers around. */
  here: Code;
  R: Code;
  spacing: Code;
  first: Code;
  passing: Code;
  courses: Code;
  balls: Code;
}

/** The river with the nearest bank: distance past that bank, negative on the water, its level and
 *  so on, as in the reference; then how green the point is, and how far all rivers around move
 *  the ground. */
function shapeValleys(fn: Func, { at: point, h, m, mid, vale, high, wet, level }: Point, { cell, at, here, R, spacing, first: starts, passing, courses, balls }: Search) {
  const ramp = (e0: Value, e1: Value, x: Code) => smoothstep(fn, e0, e1, x);
  const bent = point.map((v) => fn.let(v));
  const loose = fn.let(sub(ONE, mul(pair(TAME), pmin(ONE, mul(m, pair(1.6))))));
  fn.each(int(AT.meanders * 8), fn.param(3), MEANDER.size * 8, (o) => {
    const f = fn.let(loadSplat(o, MEANDER.freq * 8));
    const [nx, ny, nz] = point.map((v) => fn.let(mul(v, f)));
    const n = gnoise(fn, nx, ny, nz, fn.let(loadSplat32(o)), true);
    const a = fn.let(div(product(pair(0.085), loose, loadSplat(o, MEANDER.lambda * 8)), R));
    [n.x, n.y, n.z].forEach((g, k) => fn.set(bent[k], add(bent[k], mul(a, g))));
  });
  const dot = (a: Code[], b: Code[]) => sum(mul(a[0], b[0]), mul(a[1], b[1]), mul(a[2], b[2]));
  const square = (v: Code[]) => dot(v, v);
  const wl = fn.let(div(ONE, sqrt(square(bent))));
  const q = bent.map((v) => fn.let(mul(v, wl)));

  const vary = fn.let(add(ONE, mul(pair(0.45), mid)));
  const open = fn.let(sub(pair(1.15), mul(pair(0.75), pmin(ONE, m))));
  const uneven = sub(add(pair(0.92), mul(pair(0.6), mid)), mul(pair(0.12), vale));
  const steep = fn.let(mul(pair(STEEP), pmin(pair(1.2), pmax(pair(0.5), uneven))));
  const near = {
    past: fn.let(pair(Infinity)), bz: fn.let(ZERO), bw: fn.let(ONE), mid: fn.let(ZERO), bend: fn.let(ZERO), braid: fn.let(ZERO), bars: fn.let(ZERO),
    firm: fn.let(ZERO), built: fn.let(ZERO), rush: fn.let(ZERO),
  };
  const [cut, lift, raised, green] = [ZERO, ZERO, ZERO, ZERO].map((v) => fn.let(v));
  /** Width of a valley floor's rise to the sides, for a river this wide. */
  const broad = (w: Code) => add(mul(add(pair(1500), mul(pair(9), w)), open), w);

  // Both points usually share a cell. Where they do not, each cell takes a turn.
  const together = fn.let(equal(cell, lows(cell, cell)));
  const mine = fn.let(and(here, together));
  const other = fn.let(without(here, together));
  const c = fn.let(at[0], 'i32');
  fn.each(int(0), plus(int(1), any(other)), 1, () => {
    const list = fn.let(plus(starts, times(c, int(4))), 'i32');
    const item = (o: number) => plus(passing, times(loadInt(list, o), int(4)));
    fn.each(item(0), item(4), 4, (entry) => {
      const id = fn.let(loadInt(entry), 'i32');
      const ball = fn.let(plus(balls, times(id, int(BALL.size * 8))), 'i32');
      const limit = (name: keyof typeof BALL) => loadSplat(ball, BALL[name] * 8);
      const off = [limit('x'), limit('y'), limit('z')].map((v, k) => fn.let(sub(q[k], v)));
      const widest = fn.let(mul(limit('half'), vary));
      const deepest = add(pmax(sub(h, limit('low')), sub(limit('high'), h)), pair(20));
      const side = pmax(pmax(broad(widest), mul(spacing, pair(1.4))), div(deepest, mul(steep, pair(1 - SOFT))));
      const bound = fn.let(add(div(add(pmax(widest, limit('belt')), side), R), limit('radius')));
      const drowned = and(and(lt(h, pair(-8)), lt(limit('high'), pair(10))), equal(limit('built'), ZERO));
      const pass = fn.let(without(without(mine, gt(square(off), mul(bound, bound))), drowned));
      fn.when(any(pass), () => {
        const best = fn.let(pair(Infinity));
        const [segment, t, beyond, weights, levels] = [ZERO, ZERO, ZERO, ZERO, ZERO].map((v) => fn.let(v));
        const far = fn.let(ONE);
        const r = [ZERO, ZERO, ZERO].map((v) => fn.let(v));
        const step = KNOT.size * 4;
        const first = fn.let(plus(courses, times(id, int(RIVER_STRIDE * 4))), 'i32');
        const planeAt = (o: Code, offset: number) =>
          sum(...([0, 1, 2].map((k) => mul(sub(q[k], loadFloat(o, offset + k * 4)), loadFloat(o, offset + (KNOT.tx + k) * 4))) as [Code, Code, Code]));
        const behind = fn.let(planeAt(first, 0));
        fn.each(first, plus(first, int((RIVER_POINTS - 1) * step)), step, (o) => {
          const ahead = fn.let(planeAt(o, step));
          const before = fn.let(le(behind, ZERO));
          const after = fn.let(le(ZERO, ahead));
          const u = fn.let(without(choose(ONE, div(behind, sub(behind, ahead)), after), before));
          const start = [0, 1, 2].map((k) => fn.let(loadFloat(o, k * 4)));
          const e = start.map((v, k) => fn.let(sub(loadFloat(o, step + k * 4), v)));
          const chord = fn.let(sqrt(square(e)));
          const rest = fn.let(sub(ONE, u));
          const g0 = fn.let(product(u, rest, rest));
          const g1 = fn.let(product(u, u, rest));
          const g = fn.let(add(sub(u, g0), g1));
          const off = start.map((v, k) => {
            const bend = sub(mul(g0, loadFloat(o, (KNOT.tx + k) * 4)), mul(g1, loadFloat(o, step + (KNOT.tx + k) * 4)));
            return fn.let(sub(sub(sub(q[k], v), mul(e[k], g)), mul(bend, chord)));
          });
          const d2 = fn.let(square(off));
          const d4 = fn.let(add(mul(d2, d2), pair(1e-24)));
          const weight = fn.let(div(ONE, mul(d4, d4)));
          fn.set(weights, add(weights, weight));
          const z = fn.let(loadFloat(o, KNOT.level * 4));
          fn.set(levels, add(levels, mul(weight, add(z, mul(sub(loadFloat(o, step + KNOT.level * 4), z), u)))));
          const closer = fn.let(lt(d2, best));
          fn.set(best, choose(d2, best, closer));
          fn.set(segment, choose(splatInt(minus(o, first)), segment, closer));
          fn.set(t, choose(u, t, closer));
          fn.set(beyond, choose(choose(negate(behind), and(ahead, after), before), beyond, closer));
          fn.set(far, choose(chord, far, closer));
          off.forEach((v, k) => fn.set(r[k], choose(v, r[k], closer)));
          fn.set(behind, ahead);
        });
        const places = fn.let(toInts(segment));
        const froms = [0, 1].map((i) => fn.let(plus(first, lane(places, i)), 'i32'));
        const knot = (slot: number, next: 0 | 1) => fn.let(lows(loadFloat(froms[0], next * step + slot * 4), loadFloat(froms[1], next * step + slot * 4)));
        const d = [0, 1, 2].map((k) => {
          const from = knot(KNOT.tx + k, 0);
          return fn.let(add(from, mul(sub(knot(KNOT.tx + k, 1), from), t)));
        });
        const leftward = [[1, 2], [2, 0], [0, 1]].map(([a, b]) => sub(mul(q[a], d[b]), mul(q[b], d[a])));
        const left = fn.let(mul(div(dot(r, leftward), sqrt(add(square(d), pair(1e-18)))), R));
        const beyondM = fn.let(mul(beyond, R));
        const value = (slot: number) => {
          const from = knot(slot, 0);
          return fn.let(add(from, mul(sub(knot(slot, 1), from), t)));
        };
        const half = value(KNOT.half);
        const free = value(KNOT.loose);
        const split = value(KNOT.split);
        const phase = value(KNOT.phase);
        const z = value(KNOT.level);
        const rush = fn.let(div(abs(sub(knot(KNOT.level, 1), knot(KNOT.level, 0))), mul(far, R)));
        const built = value(KNOT.built);
        const builds = fn.let(gt(built, ZERO));
        const settled = fn.let(ZERO);
        const plain = fn.let(add(
          mul(half, sum(ONE, mul(pair(BRAID), split), mul(pair(BEND.swing * (SIZE.least + SIZE.more)), free))),
          mul(pmin(ONE, div(built, pair(PLAIN.ebb))), add(pair(PLAIN.least), mul(pair(PLAIN.more), half))),
        ));
        fn.when(any(builds), () => {
          const [a, b] = [FRAY.freq, FRAY.fine].map((f) => {
            const [x, y, zz] = q.map((v) => fn.let(mul(v, pair(f))));
            return gnoise(fn, x, y, zz, ints(FRAY.seed), false).v;
          });
          const fray = fn.let(add(a, mul(pair(0.5), b)));
          fn.set(plain, choose(mul(plain, add(ONE, mul(built, fray))), plain, builds));
          const aside = fn.let(div(left, plain));
          const firm = sub(product(pair(2.5), built, add(ONE, mul(pair(0.2), fray))), mul(pair(0.9), pmin(ONE, mul(aside, aside))));
          fn.set(settled, and(pmax(ZERO, pmin(ONE, firm)), builds));
        });
        const w = fn.let(mul(half, vary));
        const out = fn.let(sub(mul(sqrt(best), R), pmax(w, plain)));
        const away = fn.let(pmax(ZERO, out));
        const run = fn.let(z);
        const bottom = fn.let(add(z, mul(sub(div(levels, weights), z), ramp(0, 900, away))));
        const fall = value(KNOT.fall);
        const falls = fn.let(gt(fall, ZERO));
        fn.when(any(falls), () => {
          const cross = fn.let(div(left, w));
          const hollow = add(mul(pair(0.7), pmin(pair(4), mul(cross, cross))), mul(pair(1.6), mid));
          const ledge = ledgeAt(fn, fn.let(add(z, mul(rush, add(mul(w, hollow), mul(pair(RAGGED), high))))));
          const drop = fn.let(pmin(ZERO, mul(fall, sub(ledge.level, z))));
          fn.set(run, choose(add(z, drop), run, falls));
          fn.set(rush, choose(mul(rush, add(ONE, mul(fall, sub(ledge.steep, ONE)))), rush, falls));
          const gorge = sub(ONE, ramp(0, add(pair(120), mul(pair(2), w)), away));
          fn.set(bottom, choose(add(bottom, mul(drop, gorge)), bottom, falls));
        });
        const solid = fn.let(pmax(pmax(ramp(-8, 0, h), ramp(10, 60, z)), settled));
        const ribbon = fn.let(mul(broad(w), pair(0.85)));
        const shown = fn.let(pmax(ribbon, mul(spacing, pair(1.3))));
        const lush = product(sub(ONE, ramp(mul(shown, pair(0.15)), shown, add(away, w))), pmin(ONE, mul(div(ribbon, shown), pair(1.25))), solid);
        fn.set(green, pmax(green, and(lush, pass)));

        const nearer = fn.let(and(pass, lt(out, near.past)));
        fn.when(any(nearer), () => {
          const bank = findBank(fn, { w: half, left, beyond: beyondM, free, split, phase, vary, spacing });
          const past = fn.let(pmax(bank.past, out));
          fn.set(nearer, and(nearer, lt(past, near.past)));
          const found = { past, bz: run, bw: bank.wide, mid: bank.mid, bend: bank.bend, braid: bank.braid, bars: bank.bars, firm: solid, built, rush };
          for (const k of Object.keys(near) as (keyof typeof near)[]) fn.set(near[k], choose(found[k], near[k], nearer));
        });

        const shapes = fn.let(without(pass, and(and(wet, not(gt(z, add(level, pair(4))))), not(builds))));
        const u = fn.let(ramp(0, broad(w), away));
        const above = fn.let(sub(h, sum(bottom, pair(BANK), mul(pair(0.0035), away))));
        const higher = fn.let(gt(above, ZERO));
        const size = fn.let(abs(above));
        const rise = fn.let(mul(size, choose(mul(u, add(pair(0.35), mul(pair(0.65), u))), u, higher)));
        const hold = fn.let(add(pair(0.5), mul(steep, away)));
        const over = fn.let(pmax(ZERO, sub(mul(pair(SOFT), hold), abs(sub(rise, hold)))));
        const edge = fn.let(sub(pmin(rise, hold), div(mul(over, over), mul(pair(4 * SOFT), hold))));
        const moved = fn.let(sub(size, edge));
        const flat = fn.let(sub(ONE, u));
        fn.set(moved, choose(add(moved, mul(sub(product(size, flat, flat), moved), settled)), moved, without(builds, higher)));
        fn.set(cut, pmax(cut, and(moved, and(shapes, higher))));
        fn.set(lift, pmax(lift, and(mul(moved, solid), without(shapes, higher))));
        fn.set(raised, pmax(raised, and(mul(moved, settled), and(builds, without(shapes, higher)))));
      });
    });
    fn.set(c, at[1]);
    fn.set(mine, other);
  });
  return { ...near, green, raised, lift, cut };
}

/** `chance` in `meander.ts`, for whole numbers held as doubles. */
function chance(fn: Func, i: Code): Code {
  const mixed = (h: Code, bits: number) => {
    const v = fn.let(h);
    return xor(v, shiftRight(v, bits));
  };
  let h = mulInts(toInts(i), ints(0x27d4eb2d));
  h = mulInts(mixed(h, 15), ints(0x2c1b3c6d));
  h = mulInts(mixed(h, 12), ints(0x297a2d39));
  return fn.let(div(fromInts(and(mixed(h, 15), ints(0xffff))), pair(65536)));
}

/** `ledge` in `meander.ts`. */
function ledgeAt(fn: Func, z: Code) {
  const h = fn.let(div(z, pair(DROP)));
  const k = fn.let(floor(h));
  const edge = (i: Code) => add(add(i, pair(0.2)), mul(pair(0.6), chance(fn, i)));
  const mine = fn.let(edge(k));
  const above = fn.let(le(mine, h));
  const next = fn.let(add(k, ONE));
  const other = fn.let(edge(fn.let(choose(next, sub(k, ONE), above))));
  const low = fn.let(choose(mine, other, above));
  const gap = fn.let(sub(choose(other, mine, above), low));
  const soft = lt(chance(fn, fn.let(add(choose(next, k, above), pair(500)))), pair(BRINK.soft));
  const brink = fn.let(choose(pair(BRINK.rapids), pair(BRINK.fall), soft));
  const t = fn.let(div(sub(div(sub(h, low), gap), sub(ONE, brink)), brink));
  const s = fn.let(pmax(ZERO, t));
  const foot = fn.let(lt(t, ZERO));
  const churn = fn.let(without(choose(add(ONE, mul(pair(0.5), t)), sub(ONE, s), foot), lt(t, pair(-2))));
  return {
    level: fn.let(mul(add(low, product(gap, s, s, sub(pair(3), mul(pair(2), s)))), pair(DROP))),
    steep: fn.let(add(div(product(pair(6), s, sub(ONE, s)), brink), product(pair(CHURN), churn, churn))),
  };
}

/** `course` in `meander.ts`. */
function course(fn: Func, phase: Code, loose: Code) {
  const j = fn.let(floor(phase));
  const t = fn.let(sub(phase, j));
  const [before, after] = [j, fn.let(add(j, ONE))].map((i) => fn.let(add(pair(SIZE.least), mul(pair(SIZE.more), chance(fn, i)))));
  const late = fn.let(le(pair(0.5), t));
  const f = fn.let(choose(sub(t, ONE), t, late));
  const odd = and(toInts(add(j, and(ONE, late))), ints(1));
  const side = fn.let(shiftLeft64(widenLow(odd), 63));
  const more = fn.let(sub(after, before));
  const size = fn.let(add(before, mul(more, product(t, t, sub(pair(3), mul(pair(2), t))))));
  const grow = fn.let(mul(more, product(pair(6), t, sub(ONE, t))));
  const sq = fn.let(mul(f, f));
  const outer = fn.let(sub(ONE, mul(pair(4), sq)));
  const round = fn.let(sub(ONE, mul(pair(ROUND), sq)));
  const turn = fn.let(mul(outer, round));
  const dTurn = fn.let(mul(mul(pair(-2), f), add(mul(pair(4), round), mul(pair(ROUND), outer))));
  const loop = fn.let(mul(f, outer));
  const dLoop = sub(ONE, mul(pair(12), sq));
  const bulge = fn.let(add(mul(pair(LOOP), loop), mul(pair(LEAN), mul(turn, turn))));
  const dBulge = add(mul(pair(LOOP), dLoop), mul(pair(LEAN), mul(pair(2), mul(turn, dTurn))));
  return {
    along: fn.let(add(phase, product(loose, size, bulge))),
    dAlong: fn.let(add(ONE, mul(loose, add(mul(grow, bulge), mul(size, dBulge))))),
    across: fn.let(xor(mul(size, turn), side)),
    dAcross: fn.let(xor(add(mul(grow, turn), mul(size, dTurn)), side)),
    size, turn,
  };
}

/** `findBank` in the reference. `w` is the usual half width, `free` how loosely the river runs. */
function findBank(fn: Func, r: Record<'w' | 'left' | 'beyond' | 'free' | 'split' | 'phase' | 'vary' | 'spacing', Code>) {
  const { w, free } = r;
  const y = fn.let(div(r.left, w));
  const phase = fn.let(r.phase);
  const aside = fn.let(y);
  const bend = fn.let(ZERO);
  const winds = fn.let(gt(free, ZERO));
  fn.when(any(winds), () => {
    /** The course at a phase, and the way there from the point. */
    const look = (p: Code) => {
      const c = course(fn, p, free);
      const dx = fn.let(mul(sub(c.along, r.phase), pair(BEND.length)));
      const dy = fn.let(sub(product(c.across, free, pair(BEND.swing)), y));
      return { c, dx, dy };
    };
    const tangent = (c: ReturnType<typeof course>) => {
      const tx = fn.let(mul(c.dAlong, pair(BEND.length)));
      const ty = fn.let(product(c.dAcross, free, pair(BEND.swing)));
      return { tx, ty, tt: fn.let(sum(mul(tx, tx), mul(ty, ty), pair(1e-9))) };
    };
    const best = fn.let(pair(Infinity));
    const start = fn.let(add(r.phase, pair(TRY.from)));
    fn.each(int(0), int(TRY.count), 1, (k) => {
      const p = fn.let(add(start, mul(splatInt(k), pair(TRY.step))));
      const { dx, dy } = look(p);
      const d = fn.let(add(mul(dx, dx), mul(dy, dy)));
      const closer = fn.let(lt(d, best));
      fn.set(best, choose(d, best, closer));
      fn.set(phase, choose(p, phase, and(closer, winds)));
    });
    fn.each(int(0), int(TRY.close), 1, () => {
      const { c, dx, dy } = look(phase);
      const { tx, ty, tt } = tangent(c);
      const move = div(add(mul(dx, tx), mul(dy, ty)), tt);
      fn.set(phase, sub(phase, and(pmax(pair(-0.12), pmin(pair(0.12), move)), winds)));
    });
    const { c, dx, dy } = look(phase);
    const { tx, ty, tt } = tangent(c);
    const over = div(sub(mul(dx, ty), mul(dy, tx)), sqrt(tt));
    fn.set(aside, choose(xor(over, and(SIGN, lt(c.across, ZERO))), aside, winds));
    fn.set(bend, and(mul(pmin(ONE, mul(c.turn, c.size)), free), winds));
  });
  const wide = fn.let(product(w, r.vary, add(ONE, mul(pair(BRAID), r.split)), sub(ONE, mul(pair(0.1), bend))));
  const mid = fn.let(sub(mul(aside, w), product(pair(0.25), bend, wide)));
  const past = fn.let(sub(sqrt(add(mul(mid, mid), mul(r.beyond, r.beyond))), wide));
  const braid = fn.let(ZERO);
  const bars = fn.let(ZERO);
  const splits = fn.let(gt(r.split, ZERO));
  fn.when(any(splits), () => {
    const shown = smoothstep(fn, 1.2, 3.5, div(mul(pair(1.6), w), r.spacing));
    const u = fn.let(mul(phase, pair(1.7)));
    const v = fn.let(mul(aside, pair(0.62)));
    const turned = (a: number, b: number) => [fn.let(sub(mul(pair(a), u), mul(pair(b), v))), fn.let(add(mul(pair(b), u), mul(pair(a), v)))];
    const [x, y1] = turned(0.8, 0.6);
    const a = fn.let(gnoise(fn, x, y1, pair(3.7), ints(BARS), false).v);
    const [x2, y2] = turned(1.4, 1.8);
    const b = gnoise(fn, x2, y2, fn.let(add(pair(9.2), mul(pair(0.4), a))), ints(BARS + 1), false).v;
    fn.set(braid, and(pmin(ONE, mul(r.split, pair(1.5))), splits));
    const height = mul(sub(pmin(abs(a), mul(pair(1.3), abs(b))), pair(THREAD)), pair(13));
    fn.set(bars, and(mul(pmin(pair(2), height), shown), splits));
  });
  return { past, wide, mid, bend, braid, bars };
}

/** Parameters: address of the first point, bytes of points, and where the row starts, in samples.
 *  Four samples go at a time, so a row may spill into the spare column after it. */
export function buildRecord(): Func {
  const fn = new Func('record', ['i32', 'i32', 'i32']);
  const wide = fn.let(times(fn.param(2), int(8)), 'i32');
  const slim = fn.let(times(fn.param(2), int(4)), 'i32');
  fn.each(int(0), fn.param(1), 32, (p) => {
    const from = fn.let(plus(p, fn.param(0)), 'i32');
    const surface = fn.let(plus(p, wide), 'i32');
    for (const k of [0, 16]) fn.store(surface, GRID_START + GRID.surface + k, load(from, out(OUT.surface) + k));
    const to = fn.let(plus(halve(p), slim), 'i32');
    for (const name of Object.keys(SOURCE) as (keyof typeof SOURCE)[]) {
      const [a, b] = [0, 16].map((k) => toFloats(load(from, SOURCE[name] * 8 + k)));
      fn.store(to, GRID_START + GRID.fields + FIELD[name] * GRID.plane, shuffle(a, b, [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23]));
    }
  });
  return fn;
}
