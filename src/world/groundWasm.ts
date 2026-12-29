/** `ground.ts` in WebAssembly, two points at a time. Read that file first: it explains what
 *  the steps are for, and this one mirrors it operation by operation.
 *
 *  Where the reference skips a step, a pair does so only if neither point needs it. Otherwise
 *  both go through and masks keep the result from the point that should have skipped. */
import {
  abs, add, and, any, below, choose, div, equal, floor, Func, gt, halve, hasBits, highs, int, lane, le, load, loadByte, loadFloat, loadFloats,
  loadInt, loadSplat, loadSplat32, lows, lt, minus, mul, notEqual, or, pair, plus, pmax, pmin, product, shuffle, smoothstep, splatInt, sqrt,
  sub, sum, times, toFloats, toInts, without, xor, type Code, type Value,
} from '../core/wasm';
import { CH, CHANNELS, NO_LAKE, RIVER_POINTS, RIVER_STRIDE } from './atlas/format';
import { BALL, HEAD, NEAR } from './atlasMemory';
import { BENCH, CALM, LEVELLED, SOFT, SOURCE, STEEP, TAME, YIELD } from './ground';
import { AT, ATLAS_START, BATCH, CELL, DUNE, GRID_START, LAND, MEANDER, OUT, S } from './layout';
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
  const [lake, reach, near, courses, balls, edges, P] = [HEAD.lake, HEAD.reach, HEAD.near, HEAD.rivers, HEAD.balls, HEAD.edges, HEAD.stride].map((s) => address(fn, s));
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
        const vale = get(S.vale);
        const { past, bz, bw, firm, open, shift } = shapeValleys(fn, { point: [wx, wy, wz], h, m, mid, vale, wet, level, cell, at, here, R, spacing, reach, courses, balls, P });
        const inside = fn.let(gt(firm, ZERO));
        fn.when(any(inside), () => {
          const d = fn.let(add(past, bw));
          const valley = fn.let(add(mul(add(pair(1500), mul(pair(9), bw)), open), bw));
          const clear = fn.let(and(inside, or(not(wet), gt(bz, add(level, pair(4))))));
          fn.when(any(clear), () => {
            const narrow = ramp(mul(spacing, pair(1.7)), mul(spacing, pair(0.9)), bw);
            const thin = fn.let(gt(narrow, pair(0.5)));
            const onLand = fn.let(gt(past, ZERO));
            const ground = fn.let(add(h, shift));
            const table = fn.let(choose(level, pmax(level, pmin(bz, sub(ground, pair(0.5)))), wet));
            const r = fn.let(div(d, bw));
            const bed = sub(bz, mul(add(pair(2.2), mul(pair(0.018), bw)), sub(ONE, mul(r, r))));
            const course = fn.let(add(h, mul(sub(choose(add(bz, pair(1.6)), bed, thin), h), firm)));
            const water = fn.let(mul(bz, firm));
            raise(choose(ground, course, onLand), clear);
            fn.set(level, choose(choose(table, water, onLand), level, clear));
            fn.set(wet, choose(choose(lt(ground, table), lt(course, water), onLand), wet, clear));
            const size = fn.let(pmax(bw, mul(spacing, pair(0.75))));
            const cover = product(narrow, pmin(ONE, div(mul(bw, pair(1.5)), spacing)), ramp(mul(size, pair(1.4)), mul(size, pair(0.5)), d));
            fn.set(riverCover, and(cover, clear));
          });
          const ribbon = fn.let(mul(valley, pair(0.85)));
          const shown = fn.let(pmax(ribbon, mul(spacing, pair(1.3))));
          const green = product(sub(ONE, ramp(mul(shown, pair(0.15)), shown, d)), pmin(ONE, mul(div(ribbon, shown), pair(1.25))), firm);
          fn.set(riparian, choose(pmax(riparian, green), riparian, inside));
        });
      });
    });

    for (const [field, value] of [
      [OUT.surface, choose(level, h, wet)], [OUT.height, h], [OUT.waterLevel, level], [OUT.wet, and(ONE, wet)],
      [OUT.riparian, riparian], [OUT.riverCover, riverCover], [OUT.dunes, sand], [OUT.salt, salt],
    ] as const) fn.store(p, out(field), value);
  });
  return fn;
}

interface Search {
  point: Code[];
  h: Code;
  m: Code;
  mid: Code;
  vale: Code;
  wet: Code;
  level: Code;
  cell: Code;
  /** The cells again, as plain integers. */
  at: Code[];
  /** Mask of the points that have rivers around. */
  here: Code;
  R: Code;
  spacing: Code;
  reach: Code;
  courses: Code;
  balls: Code;
  P: Code;
}

/** Distance to the nearest river bank, negative on the water, with that river's level and half
 *  width and whether it stands there at all; and how far all rivers around move the ground. */
function shapeValleys(fn: Func, { point, h, m, mid, vale, wet, level, cell, at, here, R, spacing, reach, courses, balls, P }: Search) {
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
  const square = (v: Code[]) => sum(mul(v[0], v[0]), mul(v[1], v[1]), mul(v[2], v[2]));
  const wl = fn.let(div(ONE, sqrt(square(bent))));
  const q = bent.map((v) => fn.let(mul(v, wl)));

  const vary = fn.let(add(ONE, mul(pair(0.45), mid)));
  const open = fn.let(sub(pair(1.15), mul(pair(0.75), pmin(ONE, m))));
  const uneven = sub(add(pair(0.92), mul(pair(0.6), mid)), mul(pair(0.12), vale));
  const steep = fn.let(mul(pair(STEEP), pmin(pair(1.2), pmax(pair(0.5), uneven))));
  const past = fn.let(pair(Infinity));
  const bz = fn.let(ZERO);
  const bw = fn.let(ONE);
  const firm = fn.let(ZERO);
  const cut = fn.let(ZERO);
  const lift = fn.let(ZERO);

  // Both points usually share a cell. Where they do not, each cell takes a turn.
  const together = fn.let(equal(cell, lows(cell, cell)));
  const mine = fn.let(and(here, together));
  const other = fn.let(without(here, together));
  const c = fn.let(at[0], 'i32');
  const row = fn.let(times(P, int(4)), 'i32');
  fn.each(int(0), plus(int(1), any(other)), 1, () => {
    const corner = fn.let(plus(reach, times(minus(minus(c, P), int(1)), int(4))), 'i32');
    fn.each(corner, plus(corner, times(row, int(4))), row, (from) => {
      fn.each(from, plus(from, int(16)), 4, (vertex) => {
        const id = fn.let(loadInt(vertex), 'i32');
        fn.when(below(id, int(-1)), () => {
          const ball = fn.let(plus(balls, times(id, int(BALL.size * 8))), 'i32');
          const limit = (name: keyof typeof BALL) => loadSplat(ball, BALL[name] * 8);
          const away = [limit('x'), limit('y'), limit('z')].map((v, k) => fn.let(sub(q[k], v)));
          const widest = fn.let(mul(limit('half'), vary));
          const deepest = add(pmax(sub(h, limit('low')), sub(limit('high'), h)), pair(20));
          const side = pmax(
            pmax(add(mul(add(pair(1500), mul(pair(9), widest)), open), widest), mul(spacing, pair(1.4))),
            div(deepest, mul(steep, pair(1 - SOFT))),
          );
          const bound = fn.let(add(div(add(widest, side), R), limit('radius')));
          const pass = fn.let(without(without(mine, gt(square(away), mul(bound, bound))), and(lt(h, pair(-8)), lt(limit('high'), pair(10)))));
          fn.when(any(pass), () => {
            const best = fn.let(pair(Infinity));
            const z = fn.let(ZERO);
            const w = fn.let(ZERO);
            const first = fn.let(plus(courses, times(id, int(RIVER_STRIDE * 4))), 'i32');
            fn.each(first, plus(first, int((RIVER_POINTS - 1) * 20)), 20, (o) => {
              const a = [0, 1, 2].map((k) => fn.let(loadFloat(o, k * 4)));
              const e = a.map((v, k) => fn.let(sub(loadFloat(o, 20 + k * 4), v)));
              const to = a.map((v, k) => fn.let(sub(q[k], v)));
              const along = sum(mul(to[0], e[0]), mul(to[1], e[1]), mul(to[2], e[2]));
              const t = fn.let(pmin(pmax(div(along, add(square(e), pair(1e-18))), ZERO), ONE));
              const d2 = fn.let(square(to.map((v, k) => fn.let(sub(v, mul(e[k], t))))));
              const closer = fn.let(lt(d2, best));
              const mix = (slot: number) => {
                const start = fn.let(loadFloat(o, slot * 4));
                return add(start, mul(sub(loadFloat(o, 20 + slot * 4), start), t));
              };
              fn.set(best, choose(d2, best, closer));
              fn.set(z, choose(mix(3), z, closer));
              fn.set(w, choose(mix(4), w, closer));
            });
            fn.set(w, mul(w, vary));
            const off = fn.let(sub(mul(sqrt(best), R), w));
            const solid = fn.let(pmax(ramp(-8, 0, h), ramp(10, 60, z)));
            const nearer = fn.let(and(pass, lt(off, past)));
            fn.set(past, choose(off, past, nearer));
            fn.set(bz, choose(z, bz, nearer));
            fn.set(bw, choose(w, bw, nearer));
            fn.set(firm, choose(solid, firm, nearer));

            const shapes = fn.let(without(pass, and(wet, not(gt(z, add(level, pair(4)))))));
            const reachOut = fn.let(pmax(ZERO, off));
            const t = fn.let(ramp(0, add(mul(add(pair(1500), mul(pair(9), w)), open), w), reachOut));
            const above = fn.let(sub(h, sum(z, pair(1.6), mul(pair(0.0035), reachOut))));
            const higher = fn.let(gt(above, ZERO));
            const size = fn.let(abs(above));
            const rise = fn.let(mul(size, choose(mul(t, add(pair(0.35), mul(pair(0.65), t))), t, higher)));
            const hold = fn.let(add(pair(0.5), mul(steep, reachOut)));
            const over = fn.let(pmax(ZERO, sub(mul(pair(SOFT), hold), abs(sub(rise, hold)))));
            const edge = fn.let(sub(pmin(rise, hold), div(mul(over, over), mul(pair(4 * SOFT), hold))));
            const moved = fn.let(sub(size, edge));
            fn.set(cut, pmax(cut, and(moved, and(shapes, higher))));
            fn.set(lift, pmax(lift, and(mul(moved, solid), without(shapes, higher))));
          });
        });
      });
    });
    fn.set(c, at[1]);
    fn.set(mine, other);
  });
  return { past, bz, bw, firm, open, shift: sub(lift, cut) };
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
