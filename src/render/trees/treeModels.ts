/** Grows the models of the trees: a trunk with limbs, and a crown of flat cards that carry pictures
 *  of twigs. */
import type { Vec3 } from '../../core/math';
import { Rng } from '../../core/rng';
import { KIND, KINDS } from '../../world/trees';
import { add, Builder, clamp01, cross, leafy, type TreeModel, unit } from './builder';
import { type PlantKinds, SHAPES } from './plantKinds';
import { TWIG } from './twigTexture';

/** A spire of drooping boughs, shorter toward the top.
 *  @param wide radius at the foot  @param from height of the lowest boughs  @param drop how far they hang */
function conifer(rng: Rng, wide: number, from: number, hang: number): TreeModel {
  const b = new Builder();
  const width = (y: number) => wide * (1 - y) ** 0.8 + 0.012;
  const light = (p: Vec3) => clamp01(0.25 + 0.75 * (Math.hypot(p[0], p[2]) / width(Math.min(0.99, Math.max(0, p[1])))) ** 1.3) * (0.62 + 0.38 * clamp01(p[1] * 1.4));
  b.limb([[0, -0.05, 0], [0, 0.4, 0], [0, 0.97, 0]], 0.017, 0.002, 6, light);
  const levels = 25;
  for (let k = 0; k < levels; k++) {
    const boughs = k > levels - 6 ? 4 : 7;
    for (let q = 0; q < boughs; q++) {
      // Never quite level with their neighbours, or the tree would look like a stack of plates.
      const y = from + (0.97 - from) * Math.min(1, Math.max(0, (k + rng.range(-0.75, 0.75)) / (levels - 1))) ** 0.84;
      const a = ((q + rng.range(-0.25, 0.25)) / boughs + k * 0.37) * 2 * Math.PI;
      const long = width(y) * rng.range(0.72, 1.22);
      const drop = -hang + (hang + 0.33) * y * y + rng.range(-0.08, 0.08);
      const out = unit([Math.cos(a), drop, Math.sin(a)]);
      const level = unit(cross(out, [0, 1, 0]));
      const at = add([0, y, 0], out, long * 0.5);
      const half = long * 0.36 + 0.014;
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

/** Arching fronds on a slender, curving trunk.
 *  @param lean how far the crown stands from the foot */
function palm(rng: Rng, lean: number, fronds: number): TreeModel {
  const b = new Builder();
  const bend = (y: number): Vec3 => [lean * y * y, y, 0.03 * y * y];
  const crown = bend(0.76);
  b.limb([bend(-0.05), bend(0.18), bend(0.4), bend(0.6), crown], 0.021, 0.013, 7, (p) => clamp01(1 - 0.45 * p[1]));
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

function growTrees(): TreeModel[] {
  const models: TreeModel[] = [];
  const put = (kind: number, ...shapes: TreeModel[]) => shapes.forEach((m, k) => (models[kind * SHAPES + k] = m));
  put(KIND.broadleaf,
    leafy(new Rng(11), { width: 0.021, fork: 0.26, lean: 0.03 }, {
      center: [0, 0.58, 0], size: [0.37, 0.37, 0.37], tufts: 24, tuft: 0.135, cards: 9, cell: TWIG.leaves, out: 0.74, floor: -0.8,
    }),
    // Taller, looser, with the crown to one side.
    leafy(new Rng(12), { width: 0.02, fork: 0.34, lean: 0.1 }, {
      center: [0.05, 0.63, -0.02], size: [0.29, 0.34, 0.33], tufts: 19, tuft: 0.14, cards: 9, cell: TWIG.leaves, out: 0.8, floor: -0.7,
    }));
  put(KIND.conifer, conifer(new Rng(23), 0.2, 0.09, 0.42), conifer(new Rng(24), 0.145, 0.17, 0.62));
  put(KIND.rainforest,
    leafy(new Rng(37), { width: 0.019, fork: 0.56, lean: 0.04 }, {
      center: [0, 0.76, 0], size: [0.35, 0.21, 0.35], tufts: 26, tuft: 0.105, cards: 8, cell: TWIG.leaves, out: 0.8, floor: -0.45,
    }),
    leafy(new Rng(38), { width: 0.017, fork: 0.62, lean: -0.05 }, {
      center: [-0.03, 0.79, 0.02], size: [0.27, 0.2, 0.31], tufts: 20, tuft: 0.11, cards: 8, cell: TWIG.leaves, out: 0.84, floor: -0.35,
    }));
  put(KIND.acacia,
    leafy(new Rng(41), { width: 0.026, fork: 0.3, lean: 0.08 }, {
      center: [0, 0.7, 0], size: [0.68, 0.16, 0.68], tufts: 30, tuft: 0.15, cards: 6, cell: TWIG.small, out: 0.82, floor: -0.25,
    }),
    leafy(new Rng(42), { width: 0.028, fork: 0.22, lean: 0.16 }, {
      center: [0.06, 0.68, 0], size: [0.52, 0.2, 0.6], tufts: 24, tuft: 0.17, cards: 6, cell: TWIG.small, out: 0.84, floor: -0.35,
    }));
  put(KIND.palm, palm(new Rng(53), 0.09, 19), palm(new Rng(54), 0.2, 15));
  return models;
}

export const TREES: PlantKinds = {
  kinds: KINDS, reach: [0.63, 0.59, 0.66, 0.86, 0.58], near: [1, 1, 1, 1, 1], stones: [KINDS, KINDS], sunk: [1, 1, 1, 1, 1], lying: KINDS,
  girth: [0.88, 1.16], lens: [2.5, 8], sway: [0.012, 0.012, 0.012, 0.012, 0.012], grow: growTrees,
};
