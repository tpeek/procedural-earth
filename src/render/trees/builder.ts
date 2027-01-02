/** Tools to grow plants from: limbs, and flat cards that carry pictures of twigs. A plant is one
 *  unit tall and stands at the origin, with y pointing up. */
import type { Vec3 } from '../../core/math';
import type { Rng } from '../../core/rng';
import { TWIG_COLUMNS, TWIG_ROWS, twigCell } from './twigTexture';

export interface TreeModel {
  position: Float32Array;
  /** Not the cards' own: they point out of the crown, so that it is lit as one round body. */
  normal: Float32Array;
  /** Where in the twig texture, or x = -1 for bark. Then y says more about it: see `BARK`. */
  uv: Float32Array;
  /** How much daylight gets there, 0..1. */
  open: Float32Array;
  /** From each corner to the middle of its card; zero for bark. */
  inward: Float32Array;
  index: Uint16Array;
}

/** Bark of a living tree, freshly broken wood, roots with earth on them, and a trunk under moss. */
export const BARK = { live: -1, broken: -2, earth: -0.5, mossy: 1 } as const;

export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Place within a cell of the twig texture, a little off its border: there the neighbour
 *  would show through. */
const inset = (x: number) => 0.02 + 0.96 * x;
/** Evenly spread directions. */
export const spread = (i: number, n: number, turn: number): Vec3 => {
  const y = 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963 + turn;
  return [r * Math.cos(a), y, r * Math.sin(a)];
};

export class Builder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  private readonly open: number[] = [];
  private readonly inward: number[] = [];
  private readonly index: number[] = [];

  vertex(p: Vec3, n: Vec3, u: number, v: number, open: number, middle: Vec3 = p): number {
    this.inward.push(...add(middle, p, -1));
    this.position.push(...p);
    this.normal.push(...n);
    this.uv.push(u, v);
    this.open.push(open);
    return this.open.length - 1;
  }

  /** A rectangle with a twig on it. `along` and `across` are its half axes, `lit` gives the
   *  light normal and openness at a point. */
  card(at: Vec3, along: Vec3, across: Vec3, cell: number, lit: (p: Vec3) => [Vec3, number]): void {
    const first = this.open.length;
    const [cu, cv] = twigCell(cell);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = add(add(at, along, a), across, b);
      const [n, open] = lit(p);
      this.vertex(p, n, (cu + inset((a + 1) / 2)) / TWIG_COLUMNS, (cv + inset((b + 1) / 2)) / TWIG_ROWS, open, at);
    }
    this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** A twig that grows from `foot` along `dir`, on a card turned at random around it.
   *  @param wide width of the card as a share of its length */
  sprig(rng: Rng, foot: Vec3, dir: Vec3, long: number, wide: number, cell: number, lit: (p: Vec3) => [Vec3, number]): void {
    const side = unit(cross(dir, unit([rng.gauss(), rng.gauss(), rng.gauss()])));
    const h = long / 2;
    const w = h * wide;
    this.card(add(foot, dir, h), [dir[0] * h, dir[1] * h, dir[2] * h], [side[0] * w, side[1] * w, side[2] * w], cell, lit);
  }

  /** One piece of a frond: from `at` along `dir`, showing the twig from u0 to u1.
   *  @param widths share of `across` at both ends */
  strip(at: Vec3, dir: Vec3, across: Vec3, u0: number, u1: number, cell: number, normal: Vec3, open: number, widths: readonly [number, number] = [1, 1]): void {
    const first = this.open.length;
    const [cu, cv] = twigCell(cell);
    for (const [end, side] of [[0, -1], [1, -1], [1, 1], [0, 1]]) {
      this.vertex(add(add(at, dir, end), across, side * widths[end]), normal, (cu + inset(end ? u1 : u0)) / TWIG_COLUMNS, (cv + inset((side + 1) / 2)) / TWIG_ROWS, open, add(at, dir, 0.5));
    }
    this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** A tapering limb through the given points.
   *  @param bark what covers it, see `BARK` */
  limb(points: Vec3[], from: number, to: number, sides: number, open: (p: Vec3) => number, bark: number = BARK.live): void {
    let last = 0;
    points.forEach((p, k) => {
      const dir = unit(add(points[Math.min(points.length - 1, k + 1)], points[Math.max(0, k - 1)], -1));
      const a = unit(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const b = cross(dir, a);
      const r = from + (to - from) * (k / (points.length - 1));
      const ring = this.open.length;
      for (let s = 0; s < sides; s++) {
        const w = (s / sides) * 2 * Math.PI;
        const n = add([a[0] * Math.cos(w), a[1] * Math.cos(w), a[2] * Math.cos(w)], b, Math.sin(w));
        this.vertex(add(p, n, r), n, -1, bark, open(p));
      }
      if (k) {
        for (let s = 0; s < sides; s++) {
          const t = (s + 1) % sides;
          this.index.push(last + s, last + t, ring + t, last + s, ring + t, ring + s);
        }
      }
      last = ring;
    });
  }

  face(a: number, b: number, c: number): void {
    this.index.push(a, b, c);
  }

  finish(): TreeModel {
    return {
      position: new Float32Array(this.position), normal: new Float32Array(this.normal), uv: new Float32Array(this.uv),
      open: new Float32Array(this.open), inward: new Float32Array(this.inward), index: new Uint16Array(this.index),
    };
  }
}

export interface Crown {
  center: Vec3;
  /** Half axes. */
  size: Vec3;
  /** Tufts of leaves, their radius, and the cards in each. */
  tufts: number;
  tuft: number;
  cards: number;
  cell: number;
  /** How far out the tufts sit, and how far below the centre they still grow. */
  out: number;
  floor: number;
}

/** A crown of round tufts, each reached by a limb that leaves the trunk at `fork`. */
export function leafy(rng: Rng, trunk: { width: number; fork: number; lean: number }, crown: Crown): TreeModel {
  const b = new Builder();
  const { center: c, size } = crown;
  /** 0 at the crown's heart, 1 at its surface. */
  const depth = (p: Vec3) => Math.hypot((p[0] - c[0]) / size[0], (p[1] - c[1]) / size[1], (p[2] - c[2]) / size[2]);
  const light = (p: Vec3) => clamp01(0.18 + 0.62 * depth(p) ** 1.6 + 0.3 * ((p[1] - c[1]) / size[1]));
  const lean = rng.range(0, 6.28);
  const bend = (y: number): Vec3 => [trunk.lean * y * y * Math.cos(lean), y, trunk.lean * y * y * Math.sin(lean)];
  const top = c[1] + size[1] * 0.45;
  b.limb([[0, -0.06, 0], bend(0.05), bend(trunk.fork), bend((trunk.fork + top) / 2), bend(top)], trunk.width * 1.25, trunk.width * 0.25, 7, light);

  const turn = rng.range(0, 6.28);
  for (let k = 0; k < crown.tufts; k++) {
    const d = spread(k, crown.tufts, turn);
    if (d[1] < crown.floor) continue;
    const far = crown.out * rng.range(0.82, 1.06);
    const at: Vec3 = [c[0] + d[0] * size[0] * far, c[1] + d[1] * size[1] * far, c[2] + d[2] * size[2] * far];
    const root = bend(Math.min(at[1] - 0.02, trunk.fork + (top - trunk.fork) * rng.range(0, 0.55)));
    const knee = add(mix(root, at, 0.5), [0, rng.range(-0.02, 0.03), 0]);
    b.limb([root, knee, at], trunk.width * 0.42, trunk.width * 0.1, 4, light);
    const r = crown.tuft * rng.range(0.85, 1.2);
    for (let q = 0; q < crown.cards; q++) {
      const e = unit(add(spread(q, crown.cards, rng.range(0, 6.28)), d, 0.35));
      const p = add(at, e, r * 0.5);
      const face = unit(add(e, [rng.gauss() * 0.35, rng.gauss() * 0.35 + 0.2, rng.gauss() * 0.35]));
      const side = unit(cross(face, unit([rng.gauss(), rng.gauss(), rng.gauss()])));
      const up = cross(side, face);
      const h = r * rng.range(0.8, 1.1);
      b.card(p, [side[0] * h, side[1] * h, side[2] * h], [up[0] * h, up[1] * h, up[2] * h], crown.cell, (x) => {
        const outward = unit([(x[0] - c[0]) / size[0], (x[1] - c[1]) / size[1] + 0.25, (x[2] - c[2]) / size[2]]);
        return [unit(add(outward, unit(add(x, at, -1)), 0.8)), light(x)];
      });
    }
  }
  return b.finish();
}
