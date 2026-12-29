/** Pictures of twigs, drawn leaf by leaf when the page opens. Red holds how light a leaf is,
 *  green how yellow, alpha its outline. */
import * as THREE from 'three';
import { Rng } from '../../core/rng';

/** Which quarter of the texture shows what. */
export const TWIG = { leaves: 0, needles: 1, small: 2, frond: 3 } as const;

const CELL = 256;
const SIZE = CELL * 2;

export function drawTwigs(): Uint8Array {
  const out = new Uint8Array(SIZE * SIZE * 4);
  // Whatever is transparent takes the average, so that blurred edges do not darken.
  for (let i = 0; i < out.length; i += 4) out.set([176, 110, 0, 0], i);
  const rng = new Rng(5);

  /** A leaf from (x, y), in units of the cell, `wide` across at its middle. */
  const leaf = (cell: number, x: number, y: number, angle: number, long: number, wide: number, light: number, yellow: number) => {
    const [ox, oy] = [(cell & 1) * CELL, (cell >> 1) * CELL];
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const from = (v: number, d: number) => Math.max(2, Math.floor((v + Math.min(0, d * long) - wide / 2) * CELL));
    const to = (v: number, d: number) => Math.min(CELL - 3, Math.ceil((v + Math.max(0, d * long) + wide / 2) * CELL));
    for (let j = from(y, s); j <= to(y, s); j++) {
      for (let i = from(x, c); i <= to(x, c); i++) {
        const dx = (i + 0.5) / CELL - x;
        const dy = (j + 0.5) / CELL - y;
        const a = (dx * c + dy * s) / long;
        if (a <= 0 || a >= 1) continue;
        const b = dy * c - dx * s;
        // Widest a third of the way along, pointed at the end.
        const half = 1.3 * wide * Math.sqrt(a) * (1 - a);
        const inside = Math.min(1, (half - Math.abs(b)) * CELL + 0.5);
        if (inside <= 0) continue;
        const o = ((oy + j) * SIZE + ox + i) * 4;
        // One side of the rib catches more light than the other.
        const l = light * (b > 0 ? 1.06 : 0.9) * (0.86 + 0.2 * a);
        out[o] = Math.round(out[o] + (Math.min(255, 255 * l) - out[o]) * inside);
        out[o + 1] = Math.round(out[o + 1] + (255 * yellow - out[o + 1]) * inside);
        out[o + 3] = Math.max(out[o + 3], Math.round(255 * inside));
      }
    }
  };

  const tuft = (cell: number, count: number, long: number, wide: number) => {
    for (let k = 0; k < count; k++) {
      // Inner leaves first, in the shade of those that follow.
      const t = k / count;
      const r = 0.4 * Math.sqrt(rng.next()) * (0.55 + 0.45 * t);
      const a = rng.range(0, 2 * Math.PI);
      const size = long * rng.range(0.75, 1.2);
      const [x, y] = [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)];
      const turn = a + rng.range(-1.1, 1.1);
      leaf(cell, x - (Math.cos(turn) * size) / 2, y - (Math.sin(turn) * size) / 2, turn, size, wide * rng.range(0.8, 1.15), 0.42 + 0.46 * t + rng.range(-0.08, 0.1), rng.range(0.25, 0.65));
    }
  };
  tuft(TWIG.leaves, 330, 0.088, 0.046);
  tuft(TWIG.small, 330, 0.07, 0.034);

  // A bough: twigs leave the stem at an angle, shorter toward the tip, all of them in needles.
  for (let k = 0; k < 15; k++) {
    const t = k / 14;
    const x = 0.02 + 0.9 * t;
    for (const side of [-1, 1]) {
      const long = 0.44 * (1 - t) ** 0.7 * Math.min(1, 0.45 + 3 * t) + 0.04;
      const angle = side * rng.range(0.62, 0.86);
      for (let q = 0; q < 1; q += 0.013 / long) {
        const [px, py] = [x + Math.cos(angle) * long * q, 0.5 + Math.sin(angle) * long * q];
        for (const tip of [-0.7, 0.7]) leaf(TWIG.needles, px, py, angle + tip + rng.range(-0.2, 0.2), 0.036, 0.0105, 0.5 + 0.36 * q + rng.range(-0.1, 0.1), rng.range(0.1, 0.4));
      }
    }
  }
  leaf(TWIG.needles, 0.0, 0.5, 0, 0.97, 0.02, 0.4, 0.8);

  // A frond: narrow leaflets on both sides of a rib.
  for (let k = 0; k < 74; k++) {
    const t = k / 73;
    const long = 0.47 * Math.min(1, 0.35 + 4 * t) * (1 - 0.75 * t ** 3);
    for (const side of [-1, 1]) leaf(TWIG.frond, 0.01 + 0.93 * t, 0.5, side * rng.range(0.95, 1.12), long, 0.021, 0.66 + rng.range(-0.14, 0.16), rng.range(0.2, 0.7));
  }
  leaf(TWIG.frond, 0, 0.5, 0, 0.99, 0.022, 0.75, 0.95);
  return out;
}

export function createTwigTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(drawTwigs(), SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
