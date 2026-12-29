/** Grows one model per kind of tree: a trunk with limbs, and a crown of flat cards that carry
 *  pictures of twigs. A tree is one unit tall and stands at the origin, with y pointing up. */
import type { Vec3 } from '../../core/math';
import { Rng } from '../../core/rng';
import { KIND, KINDS } from '../../world/trees';
import { TWIG } from './twigTexture';

/** Radius of the sphere around (0, 0.5, 0) that holds the whole tree, by kind. */
export const REACH: readonly number[] = [0.63, 0.59, 0.63, 0.9, 0.62];

export interface TreeModel {
  position: Float32Array;
  /** Not the cards' own: they point out of the crown, so that it is lit as one round body. */
  normal: Float32Array;
  /** Where in the twig texture, or far outside it for bark. */
  uv: Float32Array;
  /** How much daylight gets there, 0..1. */
  open: Float32Array;
  /** From each corner to the middle of its card; zero for bark. */
  inward: Float32Array;
  index: Uint16Array;
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Place within a quarter of the twig texture, a little off its border: there the neighbour
 *  would show through. */
const inset = (x: number) => 0.01 + 0.48 * x;
/** Evenly spread directions. */
const spread = (i: number, n: number, turn: number): Vec3 => {
  const y = 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963 + turn;
  return [r * Math.cos(a), y, r * Math.sin(a)];
};

class Builder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  private readonly open: number[] = [];
  private readonly inward: number[] = [];
  private readonly index: number[] = [];

  private vertex(p: Vec3, n: Vec3, u: number, v: number, open: number, middle: Vec3 = p): number {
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
    const [cu, cv] = [(cell & 1) / 2, (cell >> 1) / 2];
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = add(add(at, along, a), across, b);
      const [n, open] = lit(p);
      this.vertex(p, n, cu + inset((a + 1) / 2), cv + inset((b + 1) / 2), open, at);
    }
    this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** One piece of a frond: from `at` along `dir`, showing the twig from u0 to u1. */
  strip(at: Vec3, dir: Vec3, across: Vec3, u0: number, u1: number, cell: number, normal: Vec3, open: number): void {
    const first = this.open.length;
    const [cu, cv] = [(cell & 1) / 2, (cell >> 1) / 2];
    for (const [end, side] of [[0, -1], [1, -1], [1, 1], [0, 1]]) {
      this.vertex(add(add(at, dir, end), across, side), normal, cu + inset(end ? u1 : u0), cv + inset((side + 1) / 2), open, add(at, dir, 0.5));
    }
    this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** A tapering limb through the given points. */
  limb(points: Vec3[], from: number, to: number, sides: number, open: (p: Vec3) => number): void {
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
        this.vertex(add(p, n, r), n, -1, -1, open(p));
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

  finish(): TreeModel {
    return {
      position: new Float32Array(this.position), normal: new Float32Array(this.normal), uv: new Float32Array(this.uv),
      open: new Float32Array(this.open), inward: new Float32Array(this.inward), index: new Uint16Array(this.index),
    };
  }
}

interface Crown {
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
function leafy(rng: Rng, trunk: { width: number; fork: number; lean: number }, crown: Crown): TreeModel {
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

/** A spire of drooping boughs, shorter toward the top. */
function conifer(rng: Rng): TreeModel {
  const b = new Builder();
  const width = (y: number) => 0.2 * (1 - y) ** 0.8 + 0.012;
  const light = (p: Vec3) => clamp01(0.25 + 0.75 * (Math.hypot(p[0], p[2]) / width(Math.min(0.99, Math.max(0, p[1])))) ** 1.3) * (0.62 + 0.38 * clamp01(p[1] * 1.4));
  b.limb([[0, -0.05, 0], [0, 0.4, 0], [0, 0.97, 0]], 0.017, 0.002, 6, light);
  const levels = 25;
  for (let k = 0; k < levels; k++) {
    const y = 0.09 + 0.88 * (k / (levels - 1)) ** 0.84;
    const boughs = k > levels - 6 ? 4 : 7;
    for (let q = 0; q < boughs; q++) {
      const a = ((q + rng.range(-0.25, 0.25)) / boughs + k * 0.37) * 2 * Math.PI;
      const long = width(y) * rng.range(0.85, 1.18);
      const drop = -0.42 + 0.75 * y * y + rng.range(-0.08, 0.08);
      const out = unit([Math.cos(a), drop, Math.sin(a)]);
      const level = unit(cross(out, [0, 1, 0]));
      const at = add([0, y, 0], out, long * 0.5);
      const half = long * 0.36 + 0.008;
      const lit = (p: Vec3): [Vec3, number] => [unit([p[0] / width(0) * 1.4, 0.42, p[2] / width(0) * 1.4]), light(p)];
      const along: Vec3 = [out[0] * long * 0.54, out[1] * long * 0.54, out[2] * long * 0.54];
      // Two cards per bough, tilted against each other, so that none vanishes edge on.
      for (const tilt of [0.55, -0.55]) {
        const over = unit(add(level, cross(level, out), tilt));
        b.card(at, along, [over[0] * half, over[1] * half, over[2] * half], TWIG.needles, lit);
      }
    }
  }
  return b.finish();
}

/** Arching fronds on a slender, curving trunk. */
function palm(rng: Rng): TreeModel {
  const b = new Builder();
  const bend = (y: number): Vec3 => [0.09 * y * y, y, 0.03 * y * y];
  const crown = bend(0.76);
  b.limb([bend(-0.05), bend(0.18), bend(0.4), bend(0.6), crown], 0.021, 0.013, 7, (p) => clamp01(1 - 0.45 * p[1]));
  const fronds = 19;
  for (let k = 0; k < fronds; k++) {
    const a = k * 2.399963 + rng.range(-0.15, 0.15);
    const flat: Vec3 = [Math.cos(a), 0, Math.sin(a)];
    const across: Vec3 = [-flat[2] * 0.075, 0, flat[0] * 0.075];
    let pitch = 1.15 - 1.5 * (k / fronds) + rng.range(-0.1, 0.1);
    let p = crown;
    const parts = 5;
    const long = rng.range(0.38, 0.46) / parts;
    for (let s = 0; s < parts; s++) {
      const dir: Vec3 = [flat[0] * Math.cos(pitch) * long, Math.sin(pitch) * long, flat[2] * Math.cos(pitch) * long];
      b.strip(p, dir, across, s / parts, (s + 1) / parts, TWIG.frond, unit([flat[0] * 0.55, 0.85, flat[2] * 0.55]), 0.5 + 0.1 * s);
      p = add(p, dir);
      pitch -= 0.36 + 0.06 * s;
    }
  }
  return b.finish();
}

/** The models by kind. The same every time: they belong to the program, not to the planet. */
export function growTrees(): TreeModel[] {
  const models: TreeModel[] = new Array(KINDS);
  models[KIND.broadleaf] = leafy(new Rng(11), { width: 0.021, fork: 0.26, lean: 0.03 }, {
    center: [0, 0.58, 0], size: [0.37, 0.37, 0.37], tufts: 24, tuft: 0.135, cards: 9, cell: TWIG.leaves, out: 0.74, floor: -0.8,
  });
  models[KIND.conifer] = conifer(new Rng(23));
  models[KIND.rainforest] = leafy(new Rng(37), { width: 0.019, fork: 0.56, lean: 0.04 }, {
    center: [0, 0.76, 0], size: [0.35, 0.21, 0.35], tufts: 26, tuft: 0.105, cards: 8, cell: TWIG.leaves, out: 0.8, floor: -0.45,
  });
  models[KIND.acacia] = leafy(new Rng(41), { width: 0.026, fork: 0.3, lean: 0.08 }, {
    center: [0, 0.7, 0], size: [0.68, 0.16, 0.68], tufts: 30, tuft: 0.15, cards: 6, cell: TWIG.small, out: 0.82, floor: -0.25,
  });
  models[KIND.palm] = palm(new Rng(53));
  return models;
}
