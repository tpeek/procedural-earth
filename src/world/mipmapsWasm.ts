/** `mipmaps.ts` in WebAssembly, one texel at a time with its four channels side by side.
 *  Read that first: this file mirrors it operation by operation. */
import {
  addFloats, and, choose, divFloats, floats, floatsToInts, Func, hasBits, halve as half, int, ints, intsToFloats, loadBytes, loadShorts,
  minus, mulFloats, or, plus, setLane, shiftLeft, shuffle, splatInts, sqrtFloats, times, type Code,
} from '../core/wasm';
import { GRID_START } from './layout';
import { NEAREST } from './mipmaps';
import { GRID } from './texels';
import { halfBits } from './texelsWasm';

const COLORS = ints(-1, -1, -1, 0);
/** One 32-bit lane in all four places. */
const spread = (v: Code, i: number): Code => shuffle(v, v, Array.from({ length: 16 }, (_, b) => i * 4 + (b & 3)));
/** The low bytes, or low halves, of four integers. */
const BYTES = [0, 4, 8, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const SHORTS = [0, 1, 4, 5, 8, 9, 12, 13, 0, 0, 0, 0, 0, 0, 0, 0];

/** Makes the level below the one that starts at number `start` and has `w` texels per row. */
export function buildShrink(): Func {
  const fn = new Func('shrink', ['i32', 'i32']);
  const [start, w] = [fn.param(0), fn.param(1)];
  const q = fn.let(half(w), 'i32');
  const end = fn.let(plus(start, times(times(w, w), int(4))), 'i32');
  const row = fn.let(times(w, int(4)), 'i32');

  const readColor = (o: Code, x: number) => {
    const v = fn.let(intsToFloats(loadBytes(o, GRID_START + GRID.color + x * 4)));
    return mulFloats(v, choose(v, floats(1), COLORS));
  };
  const readData = (o: Code, x: number) => {
    const h = fn.let(loadShorts(times(o, int(2)), GRID_START + GRID.data + x * 8));
    // Exponents of the two formats start 112 apart. Scaling also turns the smallest halves,
    // which have no leading one, into ordinary floats.
    return or(mulFloats(shiftLeft(and(h, ints(0x7fff)), 13), floats(2 ** 112)), and(h, ints(-0x80000000)));
  };

  for (const odd of [true, false]) {
    fn.when(odd ? hasBits(w, 1) : minus(int(1), hasBits(w, 1)), () => {
      const size = fn.let(intsToFloats(splatInts(w)));
      const shares = (i: Code): Code[] => {
        if (!odd) return [floats(0.5), floats(0.5)];
        const all = fn.let(divFloats(intsToFloats(setLane(setLane(splatInts(minus(q, i)), 1, q), 2, plus(i, int(1)))), size));
        return [0, 1, 2].map((n) => fn.let(spread(all, n)));
      };
      fn.each(int(0), q, 1, (j) => {
        const down = shares(j);
        const from = fn.let(plus(start, times(times(j, int(2)), row)), 'i32');
        const to = fn.let(plus(end, times(times(j, q), int(4))), 'i32');
        fn.each(int(0), q, 1, (i) => {
          const across = shares(i);
          const o = fn.let(plus(from, times(i, int(8))), 'i32');
          const rows = down.map((_, y) => fn.let(y === 0 ? o : plus(o, times(row, int(y))), 'i32'));
          const mean = (read: (o: Code, x: number) => Code) => {
            const line = (y: number) => across.map((a, x) => mulFloats(a, read(rows[y], x))).reduce(addFloats);
            return fn.let(down.map((d, y) => mulFloats(d, line(y))).reduce(addFloats));
          };
          const out = fn.let(plus(to, times(i, int(4))), 'i32');
          const c = mean(readColor);
          const bytes = fn.let(floatsToInts(addFloats(choose(sqrtFloats(c), c, COLORS), floats(0.5))));
          fn.storeStart(out, GRID_START + GRID.color, 4, shuffle(bytes, bytes, BYTES));
          const h = halfBits(fn, fn.let(mulFloats(mean(readData), floats(NEAREST))));
          fn.storeStart(times(out, int(2)), GRID_START + GRID.data, 8, shuffle(h, h, SHORTS));
        });
      });
    });
  }
  return fn;
}
