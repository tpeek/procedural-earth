/** Pictures of twigs, drawn leaf by leaf when the page opens. Red holds how light a leaf is,
 *  green how yellow, blue how brown, alpha its outline. */
import * as THREE from 'three';
import { Rng } from '../../core/rng';

/** Which cell of the texture shows what. */
export const TWIG = { leaves: 0, needles: 1, sprig: 2, small: 3, frond: 4, heather: 5, reed: 6, bulrush: 7 } as const;
/** Cells side by side, and above each other. */
export const TWIG_COLUMNS = 4;
export const TWIG_ROWS = 2;

const CELL = 256;
const WIDTH = CELL * TWIG_COLUMNS;
const HEIGHT = CELL * TWIG_ROWS;
/** Left lower corner of a cell, counted in cells. */
export const twigCell = (cell: number): [number, number] => [cell % TWIG_COLUMNS, Math.floor(cell / TWIG_COLUMNS)];

export function drawTwigs(): Uint8Array {
  const out = new Uint8Array(WIDTH * HEIGHT * 4);
  // Whatever is transparent takes the average, so that blurred edges do not darken.
  for (let i = 0; i < out.length; i += 4) out.set([176, 110, 0, 0], i);
  const rng = new Rng(5);

  /** A leaf from (x, y), in units of the cell, `wide` across at its middle. */
  const leaf = (cell: number, x: number, y: number, angle: number, long: number, wide: number, light: number, yellow: number) => {
    const [ox, oy] = twigCell(cell).map((v) => v * CELL);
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
        const o = ((oy + j) * WIDTH + ox + i) * 4;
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

  // A desert shrub's sprig: bare twigs that fork from one end, with thin leaves far apart.
  for (let k = 0; k < 9; k++) {
    const angle = -0.62 + (1.24 * k) / 8 + rng.range(-0.05, 0.05);
    const long = 0.92 * (1 - 0.35 * Math.abs(angle) ** 1.5) * rng.range(0.82, 1);
    leaf(TWIG.sprig, 0.02, 0.5, angle, long, 0.013, 0.42, 0.9);
    for (let q = 0.28; q < 1; q += 0.075) {
      const [px, py] = [0.02 + Math.cos(angle) * long * q, 0.5 + Math.sin(angle) * long * q];
      for (const side of [-1, 1]) leaf(TWIG.sprig, px, py, angle + side * rng.range(0.5, 0.95), rng.range(0.075, 0.11), 0.026, 0.55 + 0.3 * q + rng.range(-0.1, 0.1), rng.range(0.3, 0.8));
    }
  }

  // Heather: upright stems side by side, scaly with tiny leaves up to their tips.
  for (let k = 0; k < 17; k++) {
    const y = 0.13 + (0.74 * k) / 16;
    const long = rng.range(0.6, 0.93) * (1 - 0.9 * Math.abs(y - 0.5) ** 1.6);
    const angle = (y - 0.5) * 0.7 + rng.range(-0.07, 0.07);
    const foot = 0.5 + (y - 0.5) * 0.45;
    for (let q = 0.05; q < 1; q += 0.02 / long) {
      const [px, py] = [0.02 + Math.cos(angle) * long * q, foot + Math.sin(angle) * long * q];
      for (const side of [-1, 1]) leaf(TWIG.heather, px, py, angle + side * rng.range(0.4, 0.8), 0.042 * (1.1 - 0.5 * q), 0.017, 0.4 + 0.45 * q + rng.range(-0.1, 0.1), rng.range(0.1, 0.8));
    }
  }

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

  /** A stroke along a curve through three points, with its radius at both ends and in the middle. Reeds
   *  are drawn on cards half as wide as long, so across it has to be twice as thick. */
  const stroke = (cell: number, points: readonly (readonly [number, number])[], radius: (t: number) => number, light: number, yellow: number, brown: number) => {
    const [ox, oy] = twigCell(cell).map((v) => v * CELL);
    const [a, b, c] = points;
    const steps = Math.ceil(1.5 * CELL * (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const [x, y] = [0, 1].map((q) => ((1 - t) ** 2 * a[q] + 2 * t * (1 - t) * b[q] + t * t * c[q]) * CELL);
      const r = radius(t) * CELL;
      if (r <= 0) continue;
      for (let j = Math.max(2, Math.floor(y - 2 * r - 1)); j <= Math.min(CELL - 3, Math.ceil(y + 2 * r + 1)); j++) {
        for (let i = Math.max(2, Math.floor(x - r - 1)); i <= Math.min(CELL - 3, Math.ceil(x + r + 1)); i++) {
          const inside = Math.min(1, Math.min(1, 2 * r) * (r - Math.hypot(i + 0.5 - x, (j + 0.5 - y) / 2)) + 0.5);
          if (inside <= 0) continue;
          const o = ((oy + j) * WIDTH + ox + i) * 4;
          // The side away from the light is darker, so that even thin stems look round.
          const l = light * (1 + 0.16 * Math.max(-1, Math.min(1, (j + 0.5 - y) / (2 * r + 0.5))));
          [255 * l, 255 * yellow, 255 * brown].forEach((v, q) => (out[o + q] = Math.round(out[o + q] + (Math.min(255, v) - out[o + q]) * inside)));
          out[o + 3] = Math.max(out[o + 3], Math.round(255 * inside));
        }
      }
    }
  };
  // Common reed: stems with long leaves that hang over, each under a feathery plume.
  for (let k = 0; k < 9; k++) {
    const t = ((k * 5) % 9) / 8;
    const foot = 0.3 + 0.4 * t + rng.range(-0.03, 0.03);
    const tall = rng.range(0.74, 0.93);
    const lean = (t - 0.5) * 0.28 + rng.range(-0.05, 0.05);
    const at = (q: number): [number, number] => [tall * q, foot + lean * q * q];
    const light = 0.4 + 0.04 * k;
    stroke(TWIG.reed, [at(0), [tall / 2, foot], at(1)], (q) => 0.0048 - 0.0024 * q, light, 0.75, 0);
    for (let q = 0.24 + rng.range(0, 0.06), side = k % 2 ? 1 : -1; q < 0.93; q += rng.range(0.075, 0.105), side = -side) {
      const [x, y] = at(q);
      const long = rng.range(0.19, 0.29) * (1.1 - 0.4 * q);
      const out1 = side * rng.range(0.1, 0.17);
      stroke(TWIG.reed, [[x, y], [x + 0.75 * long, y + out1], [x + long * rng.range(0.55, 1), y + 2.1 * out1]], (v) => 0.0082 * Math.min(1, 0.35 + 4 * v) * (1 - v) ** 0.7, light + rng.range(-0.08, 0.14), rng.range(0.1, 0.6), 0);
    }
    const nod = rng.next() < 0.5 ? -1 : 1;
    const [tx, ty] = at(1);
    for (let q = 0; q < 26; q++) {
      const up = q / 25;
      const long = 0.085 * (1.05 - up) + 0.014;
      const x = tx - 0.08 + 0.13 * up;
      const away = (q % 2 ? 1 : -1) * rng.range(0.15, 0.6) * long + nod * 0.35 * long;
      stroke(TWIG.reed, [[x, ty + nod * 0.03 * up * up], [x + 0.6 * long, ty + nod * 0.03 * up + 0.5 * away], [x + long * 0.7, ty + nod * 0.04 * up + 1.3 * away]], (v) => 0.0042 * (1 - 0.6 * v), 0.72 + rng.range(-0.15, 0.2), 0.8, 0.62);
    }
  }
  // Bulrush: stiff blades from the root, and stems that carry a brown cob with a thin spike on top.
  for (let k = 0; k < 21; k++) {
    const t = ((k * 8) % 21) / 20;
    const foot = 0.36 + 0.28 * t;
    const tall = rng.range(0.6, 0.97) * (1 - 0.3 * Math.abs(t - 0.5));
    const lean = (t - 0.5) * 0.62 + rng.range(-0.08, 0.08);
    const light = 0.4 + 0.016 * k + rng.range(-0.05, 0.05);
    if (k % 9 !== 4) {
      stroke(TWIG.bulrush, [[0, foot], [tall * 0.55, foot + 0.15 * lean], [tall, foot + lean]], (v) => 0.0062 * Math.min(1, 1.6 * (1 - v)), light, rng.range(0.05, 0.45), 0);
      continue;
    }
    const at = (q: number): [number, number] => [0.86 * q * (0.9 + 0.1 * t), foot + 0.45 * lean * q * q];
    stroke(TWIG.bulrush, [at(0), [0.43, foot], at(0.99)], () => 0.0036, light + 0.08, 0.7, 0);
    const [bottom, top] = [at(0.82), at(0.92)];
    stroke(TWIG.bulrush, [bottom, [(bottom[0] + top[0]) / 2, (bottom[1] + top[1]) / 2], top], (v) => 0.0068 * Math.min(1, 0.55 + 4 * v, 0.55 + 4 * (1 - v)), 0.3, 1, 1);
  }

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
  const t = new THREE.DataTexture(drawTwigs(), WIDTH, HEIGHT, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
