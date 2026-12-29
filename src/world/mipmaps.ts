/** Mipmaps: smaller copies of a tile's textures, for ground seen from afar.
 *
 *  The graphics card can make them, but takes over a millisecond per tile for it, on the time
 *  of the picture. Workers have that time. This is the reference; `mipmapsWasm.ts` does the
 *  same with four channels at a time, in 32-bit floats, hence all the rounding here. */
import { fromHalf, mipLevels, toHalf, type Grid } from './texels';

const round = Math.fround;

/** Turns `toHalf`, which rounds toward zero, into rounding to the nearest. */
export const NEAREST = 1 + 1 / 2048;

/** The level being shrunk, as numbers that can be averaged. */
let from = new Float32Array(0);

/** Averages one level of `from`.
 *  @param write takes the place in the new level and the average */
function halve(w: number, write: (o: number, v: number) => void): void {
  const q = w >> 1;
  const row = w * 4;
  // An odd width has one texel more than two per new texel, so every new one covers a little
  // of a third.
  const odd = (w & 1) === 1;
  const middle = odd ? round(q / w) : 0.5;
  for (let j = 0, o = 0; j < q; j++) {
    const top = odd ? round((q - j) / w) : 0.5;
    const bottom = round((j + 1) / w);
    for (let i = 0; i < q; i++) {
      const left = odd ? round((q - i) / w) : 0.5;
      const right = round((i + 1) / w);
      for (let k = 0; k < 4; k++, o++) {
        const a = 2 * j * row + i * 8 + k;
        const b = a + row;
        let r0 = round(round(left * from[a]) + round(middle * from[a + 4]));
        let r1 = round(round(left * from[b]) + round(middle * from[b + 4]));
        if (!odd) {
          write(o, round(round(top * r0) + round(middle * r1)));
          continue;
        }
        const c = b + row;
        r0 = round(r0 + round(right * from[a + 8]));
        r1 = round(r1 + round(right * from[b + 8]));
        const r2 = round(round(round(left * from[c]) + round(middle * from[c + 4])) + round(right * from[c + 8]));
        write(o, round(round(round(top * r0) + round(middle * r1)) + round(bottom * r2)));
      }
    }
  }
}

/** Fills in every level below the first in `color` and `data`. */
export function shrinkTexels({ color, data }: Grid, width: number): void {
  if (from.length < width * width * 4) from = new Float32Array(width * width * 4);
  for (const { start, width: w } of mipLevels(width)) {
    const n = w * w * 4;
    const next = start + n;
    // Colours mix as light, for which squares are close enough and quick. The fourth channel
    // is a plain number.
    for (let o = 0; o < n; o++) from[o] = (o & 3) === 3 ? color[start + o] : color[start + o] * color[start + o];
    halve(w, (o, v) => {
      color[next + o] = round(((o & 3) === 3 ? v : round(Math.sqrt(v))) + 0.5);
    });
    for (let o = 0; o < n; o++) from[o] = fromHalf(data[start + o]);
    halve(w, (o, v) => {
      data[next + o] = toHalf(v * NEAREST);
    });
  }
}
