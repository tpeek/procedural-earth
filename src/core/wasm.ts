/** A very small WebAssembly assembler, just large enough for number crunching.
 *
 *  Code is an array of bytes that leaves one value on the stack, so expressions nest like
 *  function calls: `mul(a, add(b, c))`. Anything used twice should go through `fn.let`,
 *  which stores it in a local. Vectors are pairs of doubles or four 32-bit integers.
 *  There is no type checker here; `WebAssembly.validate` rejects mistakes. */

export type Code = readonly number[];
type Type = 'i32' | 'f64' | 'v128';
const TYPE = { i32: 0x7f, f64: 0x7c, v128: 0x7b } as const;

function unsigned(n: number): number[] {
  const out: number[] = [];
  do {
    const b = n & 0x7f;
    n >>>= 7;
    out.push(n ? b | 0x80 : b);
  } while (n);
  return out;
}

function signed(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if ((n === 0 && !(b & 0x40)) || (n === -1 && b & 0x40)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

const simd = (op: number, ...args: Code[]): Code => [...args.flat(), 0xfd, ...unsigned(op)];
/** Alignment is only a hint: 2^3 bytes. */
const at = (offset: number): number[] => [3, ...unsigned(offset)];
const bytesOf = (view: ArrayBufferView): number[] => [...new Uint8Array(view.buffer, view.byteOffset, view.byteLength)];

// Memory. Addresses are in bytes.
export const load = (p: Code, offset = 0): Code => [...p, 0xfd, 0, ...at(offset)];
/** One double, copied to both lanes. */
export const loadSplat = (p: Code, offset = 0): Code => [...p, 0xfd, 10, ...at(offset)];
/** One integer, copied to all four lanes. */
export const loadSplat32 = (p: Code, offset = 0): Code => [...p, 0xfd, 9, 2, ...unsigned(offset)];
export const loadInt = (p: Code, offset = 0): Code => [...p, 0x28, 2, ...unsigned(offset)];
export const loadByte = (p: Code, offset = 0): Code => [...p, 0x2d, 0, ...unsigned(offset)];
/** Eight bytes into the low half; the high half becomes 0. */
export const loadHalf = (p: Code, offset = 0): Code => [...p, 0xfd, 93, ...at(offset)];
/** Four bytes, or four 16-bit integers with their sign, as 32-bit integers. */
export const loadBytes = (p: Code, offset = 0): Code => simd(0xa9, simd(0x89, [...p, 0xfd, 92, 2, ...unsigned(offset)]));
export const loadShorts = (p: Code, offset = 0): Code => [...p, 0xfd, 3, ...at(offset)];
/** Two 32-bit floats, widened to doubles. */
export const loadFloats = (p: Code, offset = 0): Code => simd(0x5f, loadHalf(p, offset));
/** One 32-bit float, widened and copied to both lanes. */
export const loadFloat = (p: Code, offset = 0): Code => simd(0x5f, loadSplat32(p, offset));

// Constants.
export const int = (n: number): Code => [0x41, ...signed(n | 0)];
export const pair = (a: number, b = a): Code => [0xfd, 12, ...bytesOf(new Float64Array([a, b]))];
export const ints = (a: number, b = a, c = a, d = b): Code => [0xfd, 12, ...bytesOf(new Int32Array([a, b, c, d]))];
export const bytes = (list: readonly number[]): Code => [0xfd, 12, ...list];

// Pairs of doubles. Each lane rounds exactly as the same JavaScript operator does.
export const add = (a: Code, b: Code): Code => simd(0xf0, a, b);
export const sub = (a: Code, b: Code): Code => simd(0xf1, a, b);
export const mul = (a: Code, b: Code): Code => simd(0xf2, a, b);
export const div = (a: Code, b: Code): Code => simd(0xf3, a, b);
export const sqrt = (a: Code): Code => simd(0xef, a);
export const abs = (a: Code): Code => simd(0xec, a);
export const floor = (a: Code): Code => simd(0x75, a);
/** b < a ? b : a, and a < b ? b : a. */
export const pmin = (a: Code, b: Code): Code => simd(0xf6, a, b);
export const pmax = (a: Code, b: Code): Code => simd(0xf7, a, b);
export const splat = (a: Code): Code => simd(0x14, a);
/** Comparisons fill a lane with ones where they hold. */
export const lt = (a: Code, b: Code): Code => simd(0x49, a, b);
export const gt = (a: Code, b: Code): Code => simd(0x4a, a, b);
export const le = (a: Code, b: Code): Code => simd(0x4b, a, b);
export const equal = (a: Code, b: Code): Code => simd(0x47, a, b);
export const notEqual = (a: Code, b: Code): Code => simd(0x48, a, b);
/** Adds left to right, as a chain of `+` does. */
export const sum = (first: Code, ...rest: Code[]): Code => rest.reduce((a, b) => add(a, b), first);
export const product = (first: Code, ...rest: Code[]): Code => rest.reduce((a, b) => mul(a, b), first);

// Integers and bits.
/** Two doubles to integers in lanes 0 and 1; lanes 2 and 3 become 0. */
export const toInts = (a: Code): Code => simd(0xfc, a);
/** The first two integers as doubles. */
export const fromInts = (a: Code): Code => simd(0xfe, a);
export const addInts = (a: Code, b: Code): Code => simd(0xae, a, b);
export const subInts = (a: Code, b: Code): Code => simd(0xb1, a, b);
export const mulInts = (a: Code, b: Code): Code => simd(0xb5, a, b);
/** Signed comparison of 32-bit lanes. */
export const ltInts = (a: Code, b: Code): Code => simd(0x39, a, b);
export const notEqualInts = (a: Code, b: Code): Code => simd(0x38, a, b);
export const lane = (a: Code, i: number): Code => [...a, 0xfd, 27, i];
export const setLane = (a: Code, i: number, v: Code): Code => [...a, ...v, 0xfd, 28, i];
/** Two doubles to 32-bit floats in lanes 0 and 1. */
export const toFloats = (a: Code): Code => simd(0x5e, a);
/** Four 32-bit floats. Each lane rounds as `Math.fround` around the same operator does. */
export const addFloats = (a: Code, b: Code): Code => simd(0xe4, a, b);
export const mulFloats = (a: Code, b: Code): Code => simd(0xe6, a, b);
export const divFloats = (a: Code, b: Code): Code => simd(0xe7, a, b);
export const sqrtFloats = (a: Code): Code => simd(0xe3, a);
export const floats = (a: number, b = a, c = a, d = b): Code => [0xfd, 12, ...bytesOf(new Float32Array([a, b, c, d]))];
export const intsToFloats = (a: Code): Code => simd(0xfa, a);
/** Four 32-bit floats to integers, dropping the fraction. */
export const floatsToInts = (a: Code): Code => simd(0xf8, a);
export const splatInts = (a: Code): Code => simd(0x11, a);
export const shiftLeft = (a: Code, bits: number): Code => simd(0xab, a, int(bits));
export const shiftRight = (a: Code, bits: number): Code => simd(0xad, a, int(bits));
export const shiftLeft64 = (a: Code, bits: number): Code => simd(0xcb, a, int(bits));
/** Widens lanes 0 and 1, or 2 and 3, to 64 bits. */
export const widenLow = (a: Code): Code => simd(0xc9, a);
export const widenHigh = (a: Code): Code => simd(0xca, a);
/** Widens lanes 0 and 1 with their sign, so that masks stay masks. */
export const widenLowSigned = (a: Code): Code => simd(0xc7, a);
export const xor = (a: Code, b: Code): Code => simd(0x51, a, b);
export const and = (a: Code, b: Code): Code => simd(0x4e, a, b);
/** a, except where b has ones. */
export const without = (a: Code, b: Code): Code => simd(0x4f, a, b);
export const or = (a: Code, ...rest: Code[]): Code => rest.reduce((x, y) => simd(0x50, x, y), a);
/** a where the mask has ones, else b. */
export const choose = (a: Code, b: Code, mask: Code): Code => simd(0x52, a, b, mask);
/** A plain flag: whether any bit is set. */
export const any = (a: Code): Code => simd(0x53, a);
export const shuffle = (a: Code, b: Code, lanes: readonly number[]): Code => [...a, ...b, 0xfd, 13, ...lanes];
/** Lane 0, or lane 1, of two pairs of doubles side by side. */
export const lows = (a: Code, b: Code): Code => shuffle(a, b, [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23]);
export const highs = (a: Code, b: Code): Code => shuffle(a, b, [8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 26, 27, 28, 29, 30, 31]);
/** Looks up each byte of `index` in a 16-byte table; 0 where the index is over 15. */
export const lookup = (table: Code, index: Code): Code => simd(14, table, index);

// Plain integers, for addresses and flags.
export const plus = (a: Code, b: Code): Code => [...a, ...b, 0x6a];
export const minus = (a: Code, b: Code): Code => [...a, ...b, 0x6b];
export const times = (a: Code, b: Code): Code => [...a, ...b, 0x6c];
export const hasBits = (a: Code, mask: number): Code => [...a, ...int(mask), 0x71];
export const halve = (a: Code): Code => [...a, ...int(1), 0x76];
/** A plain integer as a double in both lanes. */
export const splatInt = (a: Code): Code => splat([...a, 0xb7]);
/** Unsigned, so that -1 is not below anything. */
export const below = (a: Code, b: Code): Code => [...a, ...b, 0x49];

// Formulas shared by the ports.
const ZERO = pair(0);
const ONE = pair(1);
/** A number, or code that yields one. */
export type Value = number | Code;
export const code = (v: Value): Code => (typeof v === 'number' ? pair(v) : v);
export const saturate = (v: Code): Code => pmin(pmax(v, ZERO), ONE);

export function smoothstep(fn: Func, e0: Value, e1: Value, x: Code): Code {
  const width = typeof e0 === 'number' && typeof e1 === 'number' ? pair(e1 - e0) : sub(code(e1), code(e0));
  const t = fn.let(saturate(div(sub(x, code(e0)), width)));
  return fn.let(product(t, t, sub(pair(3), mul(pair(2), t))));
}

export class Func {
  readonly body: number[] = [];
  readonly locals: Type[] = [];
  constructor(readonly name: string, readonly params: readonly Type[]) {}

  param(i: number): Code {
    return [0x20, ...unsigned(i)];
  }
  private local(type: Type): number {
    this.locals.push(type);
    return this.params.length + this.locals.length - 1;
  }
  /** Evaluates once and returns a read of the result. */
  let(value: Code, type: Type = 'v128'): Code {
    const i = unsigned(this.local(type));
    this.body.push(...value, 0x21, ...i);
    return [0x20, ...i];
  }
  /** Overwrites a local made by `let`. */
  set(variable: Code, value: Code): void {
    this.body.push(...value, 0x21, ...variable.slice(1));
  }
  store(p: Code, offset: number, value: Code): void {
    this.body.push(...p, ...value, 0xfd, 11, ...at(offset));
  }
  storeByte(p: Code, offset: number, value: Code): void {
    this.body.push(...p, ...value, 0x3a, 0, ...unsigned(offset));
  }
  /** Stores the first 4 or 8 bytes of a vector. */
  storeStart(p: Code, offset: number, count: 4 | 8, value: Code): void {
    this.body.push(...p, ...value, 0xfd, count === 4 ? 0x5a : 0x5b, 2, ...unsigned(offset), 0);
  }
  when(condition: Code, then: () => void, otherwise?: () => void): void {
    this.body.push(...condition, 0x04, 0x40);
    then();
    if (otherwise) {
      this.body.push(0x05);
      otherwise();
    }
    this.body.push(0x0b);
  }
  /** Steps a new address from `start` while it is below `end`. */
  each(start: Code, end: Code, step: number | Code, body: (p: Code) => void): void {
    const p = this.let(start, 'i32');
    this.when(below(p, end), () => {
      this.body.push(0x03, 0x40);
      body(p);
      this.set(p, plus(p, typeof step === 'number' ? int(step) : step));
      this.body.push(...below(p, end), 0x0d, 0, 0x0b);
    });
  }
}

/** A module that imports its memory as `env.memory` and exports every function. */
export function assemble(funcs: readonly Func[], pages: number): Uint8Array<ArrayBuffer> {
  const text = (s: string) => [...unsigned(s.length), ...[...s].map((c) => c.charCodeAt(0))];
  const list = (items: readonly Code[]) => [...unsigned(items.length), ...items.flat()];
  const section = (id: number, items: readonly Code[]) => {
    const body = list(items);
    return [id, ...unsigned(body.length), ...body];
  };
  const code = funcs.map((f) => {
    const body = [...list(f.locals.map((t) => [1, TYPE[t]])), ...f.body, 0x0b];
    return [...unsigned(body.length), ...body];
  });
  return new Uint8Array([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, funcs.map((f) => [0x60, ...list(f.params.map((t) => [TYPE[t]])), 0])),
    ...section(2, [[...text('env'), ...text('memory'), 2, 0, ...unsigned(pages)]]),
    ...section(3, funcs.map((_, i) => unsigned(i))),
    ...section(7, funcs.map((f, i) => [...text(f.name), 0, ...unsigned(i)])),
    ...section(10, code),
  ]);
}
