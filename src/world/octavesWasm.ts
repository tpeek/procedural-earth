/** `octaves.ts` in WebAssembly, two points at a time. Read that file first: it explains what
 *  the steps are for, and this one mirrors it operation by operation. */
import {
  abs, add, addInts, and, bytes, div, floor, Func, hasBits, int, ints, load, loadInt, loadSplat, loadSplat32, lookup,
  mul, mulInts, pair, plus, pmax, pmin, product, shiftLeft64, shiftRight, shuffle, splat, sqrt, sub, sum, times, toInts,
  widenHigh, widenLow, xor, type Code,
} from '../core/wasm';
import { cubic } from '../core/math';
import { AT, BATCH, FLAG, NODE_ROW, NODE_STEP, S, STATE, STEP, WARP, WARP_OCTAVES } from './layout';
import { CREST, DETAIL_FOLLOW, STRIPE_TURNS } from './octaves';

const ONE = pair(1);
const HALF = pair(0.5);
/** Copies lane 0 of a pair of integers to lanes 0 and 2, and lane 1 to 1 and 3. */
const TWICE = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7];
/** One lattice step in the lanes that hold the far side. */
const FAR = ints(0, 0, 1, 1);
const HX = ints(0x27d4eb2d);
const HY = ints(0x165667b1);
const HZ = ints(0x1b873593);
const SIGN = ints(0, 0x80000000 | 0);

/** Lattice cell of a point: position inside it and hashed corner coordinates. The x hashes
 *  hold both corners, near side in lanes 0 and 1. The others hold one corner each. */
function cell(fn: Func, x: Code, y: Code, z: Code, seed: Code) {
  const [fx, fy, fz] = [x, y, z].map((v) => fn.let(floor(v)));
  const corner = (v: Code) => fn.let(toInts(v));
  const [ix, iy, iz] = [corner(fx), corner(fy), corner(fz)];
  const dup = (v: Code) => shuffle(v, v, TWICE);
  return {
    p: [sub(x, fx), sub(y, fy), sub(z, fz)].map((v) => fn.let(v)),
    x: fn.let(xor(mulInts(addInts(dup(ix), FAR), HX), seed)),
    y: [dup(iy), addInts(dup(iy), ints(1))].map((v) => fn.let(mulInts(v, HY))),
    z: [dup(iz), addInts(dup(iz), ints(1))].map((v) => fn.let(mulInts(v, HZ))),
  };
}

/** The two multiplying rounds shared by both noises. */
function scramble(fn: Func, x: Code, y: Code, z: Code): Code {
  const a = fn.let(xor(xor(x, y), z));
  const b = fn.let(mulInts(xor(a, shiftRight(a, 15)), ints(0x2c1b3c6d)));
  return fn.let(mulInts(xor(b, shiftRight(b, 12)), ints(0x297a2d39)));
}

/** Gradients by hash, times two: the top byte of 2, -2 or 0 is the only one that is not
 *  zero, so a single byte lookup produces the whole number. */
const table = (signs: string) => bytes([...signs].map((c) => (c === '+' ? 0x40 : c === '-' ? 0xc0 : 0)));
const GX = table('+-+-+-+-0000+-00');
const GY = table('++--0000+-+-++--');
const GZ = table('0000++--++--00+-');
const NOWHERE = ints(-1);
/** Moves byte `lane * 4` to the top of each double, and an index past the table elsewhere. */
const TOP = (lane: number) => [16, 16, 16, 16, 16, 16, 16, lane * 4, 16, 16, 16, 16, 16, 16, 16, lane * 4 + 4];

interface Noise { v: Code; x: Code; y: Code; z: Code }

/** `gnoise`. Works on doubled gradients and halves the results, which loses nothing. */
export function gnoise(fn: Func, x: Code, y: Code, z: Code, seed: Code, gradient: true): Noise;
export function gnoise(fn: Func, x: Code, y: Code, z: Code, seed: Code, gradient: boolean): Partial<Noise> & { v: Code };
export function gnoise(fn: Func, x: Code, y: Code, z: Code, seed: Code, gradient: boolean): Partial<Noise> & { v: Code } {
  const c = cell(fn, x, y, z, seed);
  const [px, py, pz] = c.p;
  const [qx, qy, qz] = c.p.map((p) => fn.let(sub(p, ONE)));
  // Corners a…h, in the order of the reference: x fastest, then y, then z.
  const g: Code[][] = [];
  const dot: Code[] = [];
  for (let k = 0; k < 2; k++) {
    for (let j = 0; j < 2; j++) {
      const h = scramble(fn, c.x, c.y[j], c.z[k]);
      const id = fn.let(and(xor(h, shiftRight(h, 15)), ints(15)));
      for (let i = 0; i < 2; i++) {
        const index = fn.let(shuffle(id, NOWHERE, TOP(i * 2)));
        const [gx, gy, gz] = [GX, GY, GZ].map((t) => fn.let(lookup(t, index)));
        g.push([gx, gy, gz]);
        dot.push(fn.let(sum(mul(gx, i ? qx : px), mul(gy, j ? qy : py), mul(gz, k ? qz : pz))));
      }
    }
  }
  const [va, vb, vc, vd, ve, vf, vg, vh] = dot;
  const [ux, uy, uz] = c.p.map((p) => fn.let(mul(product(p, p, p), add(mul(p, sub(mul(p, pair(6)), pair(15))), pair(10)))));
  const [wx0, wy0, wz0] = [ux, uy, uz].map((u) => fn.let(sub(ONE, u)));
  const w00 = fn.let(mul(wy0, wz0));
  const w10 = fn.let(mul(uy, wz0));
  const w01 = fn.let(mul(wy0, uz));
  const w11 = fn.let(mul(uy, uz));
  const [ba, dc, fe, hg] = [sub(vb, va), sub(vd, vc), sub(vf, ve), sub(vh, vg)].map((v) => fn.let(v));
  const [l00, l10, l01, l11] = [[va, ba], [vc, dc], [ve, fe], [vg, hg]].map(([v, d]) => fn.let(add(v, mul(ux, d))));
  const half = (v: Code) => fn.let(mul(v, HALF));
  const v = half(sum(mul(l00, w00), mul(l10, w10), mul(l01, w01), mul(l11, w11)));
  if (!gradient) return { v };
  const [dx, dy, dz] = c.p.map((p) => fn.let(mul(product(pair(30), p, p), add(mul(p, sub(p, pair(2))), ONE))));
  const mix = (a: number, axis: number) => add(mul(g[a][axis], wx0), mul(g[a + 1][axis], ux));
  const blend = (axis: number) => [mul(w00, mix(0, axis)), mul(w10, mix(2, axis)), mul(w01, mix(4, axis)), mul(w11, mix(6, axis))];
  return {
    v,
    x: half(sum(mul(dx, sum(mul(ba, w00), mul(dc, w10), mul(fe, w01), mul(hg, w11))), ...blend(0))),
    y: half(sum(mul(dy, add(mul(sub(l10, l00), wz0), mul(sub(l11, l01), uz))), ...blend(1))),
    z: half(sum(mul(dz, add(mul(sub(l01, l00), wy0), mul(sub(l11, l10), uy))), ...blend(2))),
  };
}

function sinTurn(fn: Func, turns: Code): Code {
  const a = fn.let(turns);
  const t = fn.let(sub(a, floor(add(a, HALF))));
  const y = fn.let(sub(mul(pair(8), t), product(pair(16), t, abs(t))));
  return fn.let(add(mul(pair(0.225), sub(mul(y, abs(y)), y)), y));
}

function stripes(fn: Func, x: Code, y: Code, z: Code, sx: Code, sy: Code, sz: Code, seed: Code): { c: Code; s: Code } {
  const cl = cell(fn, x, y, z, seed);
  const [px, py, pz] = cl.p;
  const [ux, uy, uz] = cl.p.map((p) => fn.let(product(p, p, sub(pair(3), mul(pair(2), p)))));
  const [vx, vy, vz] = [ux, uy, uz].map((u) => fn.let(sub(ONE, u)));
  const F = pair(STRIPE_TURNS);
  const quarter = pair(0.25);
  const p0 = fn.let(mul(sum(mul(px, sx), mul(py, sy), mul(pz, sz)), F));
  const c0 = sinTurn(fn, add(p0, quarter));
  const s0 = sinTurn(fn, p0);
  const [[cxr, cxi], [cyr, cyi], [czr, czi]] = [sx, sy, sz].map((s) => {
    const f = fn.let(mul(s, F));
    return [sinTurn(fn, add(f, quarter)), fn.let(xor(sinTurn(fn, f), SIGN))];
  });
  const step = (r: Code, i: Code, br: Code, bi: Code) => [fn.let(sub(mul(r, br), mul(i, bi))), fn.let(add(mul(r, bi), mul(i, br)))];
  let c: Code | null = null;
  let s: Code | null = null;
  for (let l = 0; l < 2; l++) {
    const [zr, zi] = l ? step(c0, s0, czr, czi) : [c0, s0];
    for (let j = 0; j < 2; j++) {
      const [yr, yi] = j ? step(zr, zi, cyr, cyi) : [zr, zi];
      const wy = fn.let(mul(l ? uz : vz, j ? uy : vy));
      const h = scramble(fn, cl.x, cl.y[j], cl.z[l]);
      for (let i = 0; i < 2; i++) {
        const [xr, xi] = i ? step(yr, yi, cxr, cxi) : [yr, yi];
        // Bit 8 of the hash becomes the sign.
        const flip = and(shiftLeft64((i ? widenHigh : widenLow)(h), 55), SIGN);
        const w = fn.let(xor(mul(wy, i ? ux : vx), flip));
        c = fn.let(c ? add(c, mul(w, xr)) : mul(w, xr));
        s = fn.let(s ? add(s, mul(w, xi)) : mul(w, xi));
      }
    }
  }
  const m = fn.let(div(ONE, add(pair(0.45), mul(pair(0.55), sqrt(add(mul(c!, c!), mul(s!, s!)))))));
  return { c: fn.let(mul(c!, m)), s: fn.let(mul(s!, m)) };
}

const STATE_BYTES = AT.state * 8;
const state = (field: number) => STATE_BYTES + field * 8;

export function buildWarp(): Func {
  const fn = new Func('warp', ['i32', 'i32']);
  fn.each(int(0), fn.param(0), 16, (p) => {
    const [x, y, z] = [0, 1, 2].map((k) => fn.let(load(p, k * BATCH * 8)));
    const [wx, wy, wz] = [x, y, z].map((v) => fn.let(v));
    const low = fn.let(pair(0));
    fn.each(int(AT.warp * 8), fn.param(1), WARP.size * 8, (o) => {
      const f = fn.let(loadSplat(o, WARP.freq * 8));
      const at = (v: Code, shift: number) => fn.let(add(mul(v, f), loadSplat(o, shift * 8)));
      const n = gnoise(fn, at(x, WARP.x), at(y, WARP.y), at(z, WARP.z), fn.let(loadSplat32(o)), true);
      const a = fn.let(loadSplat(o, WARP.strain * 8));
      fn.set(wx, add(wx, mul(a, n.x)));
      fn.set(wy, add(wy, mul(a, n.y)));
      fn.set(wz, add(wz, mul(a, n.z)));
      fn.set(low, add(low, mul(n.v, loadSplat(o, WARP.low * 8))));
    });
    fn.store(p, state(S.dx), wx);
    fn.store(p, state(S.dy), wy);
    fn.store(p, state(S.dz), wz);
    fn.store(p, state(S.low), low);
    const region = int((AT.warp + WARP_OCTAVES * WARP.size) * 8);
    const rf = fn.let(loadSplat(region, WARP.freq * 8));
    const at = (v: Code) => fn.let(v);
    const r = gnoise(fn, at(add(mul(x, rf), pair(5.2))), at(mul(y, rf)), at(sub(mul(z, rf), pair(8.8))), fn.let(loadSplat32(region)), false);
    fn.store(p, state(S.rugged), r.v);
  });
  return fn;
}

export function buildOctaves(): Func {
  const fn = new Func('octaves', ['i32', 'i32', 'i32', 'i32']);
  fn.each(fn.param(0), fn.param(1), 16, (p) => {
    const get = (field: number) => fn.let(load(p, state(field)));
    const [x, y, z] = [0, 1, 2].map((k) => fn.let(load(p, k * BATCH * 8)));
    const [fx, fy, fz] = [[x, S.dx], [y, S.dy], [z, S.dz]].map(([v, d]) => fn.let(add(v as Code, mul(load(p, state(d as number)), pair(DETAIL_FOLLOW)))));
    const cut = get(S.cut);
    const stir = get(S.low);
    const bold = get(S.bold);
    const calm = get(S.calm);
    const steepness = fn.let(mul(pair(0.62), pmin(ONE, mul(load(p, state(S.m)), pair(1.25)))));
    const h = get(S.h);
    const Gx = get(S.gx);
    const Gy = get(S.gy);
    const Gz = get(S.gz);
    const ah = get(S.ah);
    const am = get(S.am);
    const weight = get(S.weight);
    const mid = get(S.mid);
    const high = get(S.high);
    const vale = get(S.vale);

    fn.each(fn.param(2), fn.param(3), STEP.size * 8, (o) => {
      const flags = fn.let(loadInt(o), 'i32');
      const con = (slot: number) => loadSplat(o, slot * 8);

      const noise = (gradient: boolean) => {
        const D = Array.from({ length: 9 }, (_, i) => fn.let(con(STEP.matrix + i)));
        const row = (i: number) => fn.let(sum(mul(D[i], fx), mul(D[i + 1], fy), mul(D[i + 2], fz)));
        const seed = fn.let(loadSplat32(o, STEP.seed * 4));
        const [nx, ny, nz] = [row(0), row(3), row(6)];
        const N: Partial<Noise> & { v: Code } = gnoise(fn, nx, ny, nz, seed, gradient);
        const n = N.v;
        const an = fn.let(sqrt(add(mul(n, n), pair(CREST))));
        const r = fn.let(pmax(sub(ONE, mul(pair(1.55), an)), pair(0)));
        const r2 = fn.let(mul(r, r));
        const roll = fn.let(con(STEP.roll));
        const tall = fn.let(mul(am, weight));
        fn.set(h, add(h, mul(con(STEP.w), add(mul(ah, n), mul(tall, add(mul(roll, n), mul(con(STEP.ridged), sub(r2, pair(0.36)))))))));
        if (N.x && N.y && N.z) {
          const g = fn.let(mul(con(STEP.grad), add(ah, mul(tall, sub(roll, div(product(con(STEP.pull), r, n), an))))));
          const [gx, gy, gz] = [N.x, N.y, N.z];
          const along = (i: number) => mul(g, sum(mul(D[i], gx), mul(D[i + 3], gy), mul(D[i + 6], gz)));
          fn.set(Gx, add(Gx, along(0)));
          fn.set(Gy, add(Gy, along(1)));
          fn.set(Gz, add(Gz, along(2)));
        }
        const keep = pmin(ONE, sum(mul(con(STEP.keepR), r2), con(STEP.keep), mul(con(STEP.keepN), n)));
        fn.set(weight, add(pair(0.3), product(pair(0.7), keep, weight)));
        fn.set(mid, add(mid, mul(n, con(STEP.mid))));
        fn.set(high, add(high, mul(n, con(STEP.high))));
        fn.set(ah, mul(ah, add(con(STEP.fade), mul(calm, con(STEP.mixHills)))));
        fn.set(am, mul(am, add(pair(0.36), mul(calm, con(STEP.mixPeaks)))));
      };
      fn.when(hasBits(flags, FLAG.noise), () => fn.when(hasBits(flags, FLAG.gradient), () => noise(true), () => noise(false)));

      fn.when(hasBits(flags, FLAG.gullies), () => {
        const rad = fn.let(sum(mul(Gx, x), mul(Gy, y), mul(Gz, z)));
        const [tx, ty, tz] = [[Gx, x], [Gy, y], [Gz, z]].map(([G, v]) => fn.let(sub(G, mul(rad, v))));
        const s2 = fn.let(sum(mul(tx, tx), mul(ty, ty), mul(tz, tz)));
        const b = fn.let(add(con(STEP.boldA), mul(con(STEP.boldB), bold)));
        const soft = fn.let(mul(con(STEP.soft), b));
        const inv = fn.let(div(ONE, sqrt(add(s2, mul(soft, soft)))));
        const stray = fn.let(product(con(STEP.stray), add(stir, mid), inv));
        const across = (a: Code, bz: Code, c: Code, by: Code, t: Code) => fn.let(add(mul(sub(mul(a, bz), mul(c, by)), inv), mul(t, stray)));
        const sx = across(y, tz, z, ty, tx);
        const sy = across(z, tx, x, tz, ty);
        const sz = across(x, ty, y, tx, tz);
        const f = fn.let(con(STEP.cell));
        const at = (v: Code) => fn.let(mul(v, f));
        const T = stripes(fn, at(fx), at(fy), at(fz), sx, sy, sz, fn.let(loadSplat32(o, STEP.gullySeed * 4)));
        const steep = add(mul(sqrt(pmin(pair(0.8), sqrt(s2))), pair(0.75)), steepness);
        const gather = fn.let(div(s2, add(s2, mul(con(STEP.gather), mul(b, b)))));
        const a = fn.let(product(con(STEP.depth), cut, steep, gather));
        fn.set(h, add(h, mul(a, sub(T.c, pair(0.85)))));
        fn.set(vale, sub(vale, product(con(STEP.vale), gather, T.c)));
        const turn = fn.let(product(con(STEP.steer), a, T.s));
        fn.set(Gx, add(Gx, mul(sx, turn)));
        fn.set(Gy, add(Gy, mul(sy, turn)));
        fn.set(Gz, add(Gz, mul(sz, turn)));
      });
    });

    for (const [field, value] of [
      [S.h, h], [S.gx, Gx], [S.gy, Gy], [S.gz, Gz], [S.ah, ah], [S.am, am], [S.weight, weight], [S.mid, mid], [S.high, high], [S.vale, vale],
    ] as const) fn.store(p, state(field), value);
  });
  return fn;
}

export function buildInterpolate(): Func {
  const fn = new Func('interpolate', ['i32', 'i32', 'f64', 'f64', 'f64', 'f64']);
  const row = STATE * NODE_ROW * 8;
  const weights = [2, 3, 4, 5].map((i) => fn.let(splat(fn.param(i))));
  const mix = (w: readonly Code[], v: (i: number) => Code) => sum(mul(w[0], v(0)), mul(w[1], v(1)), mul(w[2], v(2)), mul(w[3], v(3)));
  fn.each(int(0), int(row), 16, (q) => {
    const from = fn.let(plus(q, fn.param(0)), 'i32');
    fn.store(q, AT.columns * 8, mix(weights, (i) => load(from, i * row)));
  });
  // Fractions 0, ¼, ½ and ¾ past a node, in two pairs.
  const across = [0, 2].map((u) => {
    const a = cubic(u / NODE_STEP);
    const b = cubic((u + 1) / NODE_STEP);
    return a.map((v, i) => pair(v, b[i]));
  });
  fn.each(int(0), fn.param(1), 8, (p) => {
    const to = fn.let(times(p, int(NODE_STEP)), 'i32');
    for (let f = 0; f < STATE; f++) {
      const c = [0, 1, 2, 3].map((i) => fn.let(loadSplat(p, (AT.columns + f * NODE_ROW + i) * 8)));
      across.forEach((w, half) => fn.store(to, state(f * BATCH) + half * 16, mix(w, (i) => c[i])));
    }
  });
  return fn;
}
