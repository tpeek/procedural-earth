/** Grows the models of what stands below the trees, on open ground and at the water's edge: shrubs,
 *  ferns, reeds, fallen trunks and rocks. */
import type { Vec3 } from '../../core/math';
import { Rng } from '../../core/rng';
import { COVER, COVERS, LOG_HALF } from '../../world/undergrowth';
import { add, BARK, Builder, clamp01, cross, leafy, type TreeModel, unit } from '../trees/builder';
import { type PlantKinds, SHAPES } from '../trees/plantKinds';
import { TWIG } from '../trees/twigTexture';

/** Width of a fern's frond along its length: a lance. */
const TAPER = [0.45, 1, 0.92, 0.55, 0.06];

/** Fronds that rise from one root and arch over. */
function fern(rng: Rng, fronds: number, steep: number): TreeModel {
  const b = new Builder();
  for (let k = 0; k < fronds; k++) {
    const a = k * 2.399963 + rng.range(-0.25, 0.25);
    const flat: Vec3 = [Math.cos(a), 0, Math.sin(a)];
    const wide = rng.range(0.13, 0.17);
    const across: Vec3 = [-flat[2] * wide, 0, flat[0] * wide];
    // Inner fronds stand up, outer ones lie almost flat.
    let pitch = steep - 0.7 * (k / fronds) + rng.range(-0.12, 0.12);
    let p: Vec3 = [flat[0] * 0.02, -0.03, flat[2] * 0.02];
    const parts = 4;
    const long = rng.range(1.05, 1.3) / parts;
    for (let s = 0; s < parts; s++) {
      const dir: Vec3 = [flat[0] * Math.cos(pitch) * long, Math.sin(pitch) * long, flat[2] * Math.cos(pitch) * long];
      b.strip(p, dir, across, s / parts, (s + 1) / parts, TWIG.frond, unit([flat[0] * 0.4, 0.9, flat[2] * 0.4]), 0.35 + 0.2 * s, [TAPER[s], TAPER[s + 1]]);
      p = add(p, dir);
      pitch -= 0.26 + 0.12 * s;
    }
  }
  return b.finish();
}

/** Corners and faces of a ball made of triangles of about the same size. */
function ball(times: number): { points: Vec3[]; faces: [number, number, number][] } {
  const g = (1 + Math.sqrt(5)) / 2;
  const points = ([[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]] as Vec3[]).map(unit);
  let faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let k = 0; k < times; k++) {
    const middle = new Map<string, number>();
    const between = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (!middle.has(key)) middle.set(key, points.push(unit(add(points[a], points[b]))) - 1);
      return middle.get(key)!;
    };
    faces = faces.flatMap(([a, b, c]) => {
      const [d, e, f] = [between(a, b), between(b, c), between(c, a)];
      return [[a, d, f], [b, e, d], [c, f, e], [d, e, f]] as [number, number, number][];
    });
  }
  return { points, faces };
}

/** A rock, broken off along a few planes. Weather rounds its edges.
 *  @param planes number of sides  @param sharp how little they are rounded
 *  @param size half axes  @param sunk height of its middle above ground */
function rock(rng: Rng, planes: number, sharp: number, size: Vec3, sunk: number): TreeModel {
  const sides = Array.from({ length: planes }, (_, k) => {
    // Spread evenly, then moved at random, so that no direction is left without a side.
    const y = 1 - (2 * (k + 0.5)) / planes;
    const r = Math.sqrt(1 - y * y);
    const a = k * 2.399963;
    const n = unit([r * Math.cos(a) + rng.gauss() * 0.28, y + rng.gauss() * 0.28, r * Math.sin(a) + rng.gauss() * 0.28]);
    return { n, at: rng.range(0.72, 1) };
  });
  const b = new Builder();
  const { points, faces } = ball(2);
  const corner = points.map((d) => {
    let sum = 0;
    let g: Vec3 = [0, 0, 0];
    for (const { n, at } of sides) {
      const s = Math.max(0, d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / at;
      sum += s ** sharp;
      g = add(g, n, s ** (sharp - 1) / at);
    }
    // Where sides are missing a corner would run far out.
    const r = Math.min(1.25, sum ** (-1 / sharp));
    const p: Vec3 = [d[0] * r * size[0], Math.max(-0.35, d[1] * r * size[1] + sunk), d[2] * r * size[2]];
    const normal = unit([g[0] / size[0], g[1] / size[1], g[2] / size[2]]);
    // The foot lies in the shade of the rock and in the dust.
    return b.vertex(p, normal, -1, -1, clamp01(0.42 + 1.5 * p[1]) * (0.75 + 0.25 * clamp01(0.5 + 0.5 * normal[1])));
  });
  for (const [i, j, k] of faces) b.face(corner[i], corner[j], corner[k]);
  return b.finish();
}

/** A desert shrub: a handful of bare stems from the root, with thin sprigs along their upper part. */
function brush(rng: Rng, stems: number, wide: number): TreeModel {
  const b = new Builder();
  const light = (p: Vec3) => clamp01(0.4 + 0.6 * Math.hypot(p[0], p[2]) / wide + 0.35 * p[1]);
  for (let k = 0; k < stems; k++) {
    const a = k * 2.399963 + rng.range(-0.3, 0.3);
    const out = wide * Math.sqrt((k + 0.5) / stems) * rng.range(0.8, 1.05);
    const tip: Vec3 = [Math.cos(a) * out, rng.range(0.6, 0.85) * (1 - 0.35 * (out / wide) ** 2), Math.sin(a) * out];
    const knee: Vec3 = [tip[0] * 0.35 + rng.gauss() * 0.03, tip[1] * 0.5, tip[2] * 0.35 + rng.gauss() * 0.03];
    b.limb([[0, -0.05, 0], knee, tip], 0.012, 0.003, 3, light);
    const stem = unit(add(tip, knee, -1));
    for (let q = 0; q < 7; q++) {
      const t = 0.1 + (0.9 * q) / 6;
      const at: Vec3 = [knee[0] + (tip[0] - knee[0]) * t, knee[1] + (tip[1] - knee[1]) * t, knee[2] + (tip[2] - knee[2]) * t];
      b.sprig(rng, at, unit(add(stem, [rng.gauss(), 0.35 + rng.gauss(), rng.gauss()], 0.5)), rng.range(0.13, 0.2), 1, TWIG.sprig, (x) => [unit([x[0], 0.45 + x[1], x[2]]), light(x)]);
    }
  }
  return b.finish();
}

/** A cushion of heather: sprigs that fan out from the ground. */
function cushion(rng: Rng, sprigs: number, size: Vec3): TreeModel {
  const b = new Builder();
  for (let k = 0; k < sprigs; k++) {
    const a = k * 2.399963 + rng.range(-0.4, 0.4);
    const r = Math.sqrt((k + 0.5) / sprigs);
    // Deep enough that none floats on a slope.
    const foot: Vec3 = [Math.cos(a) * r * size[0] * 0.55, -0.28, Math.sin(a) * r * size[2] * 0.55];
    const dir = unit([Math.cos(a) * r * 0.75 + rng.gauss() * 0.14, 1, Math.sin(a) * r * 0.75 + rng.gauss() * 0.14]);
    b.sprig(rng, foot, dir, 0.25 + size[1] * (1.08 - 0.4 * r * r) * rng.range(0.8, 1.08), 0.7, TWIG.heather, (p) => [unit([p[0] / size[0], 0.35 + p[1], p[2] / size[2]]), clamp01(0.3 + 0.8 * p[1])]);
  }
  return b.finish();
}

/** A stand of reeds: upright cards, each a handful of stems side by side. They reach well
 *  below the ground, for banks slope. */
function reeds(rng: Rng, cards: number, wide: number, cell: number): TreeModel {
  const b = new Builder();
  const turn = rng.range(0, Math.PI);
  for (let k = 0; k < cards; k++) {
    const a = k * 2.399963 + rng.range(-0.3, 0.3);
    const r = ((k + 0.5) / cards) ** 0.6;
    const foot: Vec3 = [Math.cos(a) * r * wide, -0.25, Math.sin(a) * r * wide];
    const up = unit([Math.cos(a) * r * 0.2 + rng.gauss() * 0.07, 1, Math.sin(a) * r * 0.2 + rng.gauss() * 0.07]);
    // Ragged, not round: clumps have to close into belts.
    const tall = 0.25 + rng.range(0.7, 1.06) * (1 - 0.35 * r * r * rng.next());
    // Spread over all directions, so that none shows the clump from its thin side.
    const way = turn + k * 1.13;
    const side = unit(cross(up, [Math.cos(way), 0, Math.sin(way)]));
    const [h, w] = [tall / 2, tall / 4];
    b.card(add(foot, up, h), [up[0] * h, up[1] * h, up[2] * h], [side[0] * w, side[1] * w, side[2] * w], cell,
      (p) => [unit([p[0] * 0.9, 0.55 + 0.4 * p[1], p[2] * 0.9]), clamp01(0.22 + 0.85 * p[1])]);
  }
  return b.finish();
}

/** A tree that has fallen, along the x axis with its root at the far negative end.
 *  @param thick radius at the root and at the top  @param rooted whether it tore its roots out of the
 *  ground, or broke off  @param moss how much grows on it, 0..1 */
function log(rng: Rng, from: number, to: number, thick: [number, number], rooted: boolean, moss: number): TreeModel {
  const b = new Builder();
  const light = (p: Vec3) => clamp01(0.5 + 1.3 * p[1]);
  const bend = rng.range(-0.1, 0.1);
  const radius = (x: number) => thick[0] + ((thick[1] - thick[0]) * (x - from)) / (to - from);
  /** The middle of the trunk. It rests on the ground, a little sunk in, and its roots lift it there. */
  const axis = (x: number): Vec3 => {
    const t = (x - from) / (to - from);
    return [x, radius(x) * 0.72 + (rooted ? 0.16 * (1 - t) ** 3 : 0) + 0.012 * Math.sin(9 * t), bend * Math.sin(Math.PI * t)];
  };
  const along = Array.from({ length: 9 }, (_, k) => axis(from + ((to - from) * k) / 8));
  b.limb(along, thick[0], thick[1], 10, light, moss);
  // Where it broke, the heart of the wood shows, with splinters along one side.
  const broken = (x: number, out: number) => {
    const r = radius(x);
    const at = axis(x);
    const turn = rng.range(0, 6.28);
    const middle = b.vertex(add(at, [-out * r * 0.35, 0, 0]), [out, 0, 0], -1, BARK.broken, 0.35);
    const ring = Array.from({ length: 20 }, (_, k) => {
      const a = (k / 20) * 2 * Math.PI;
      const long = r * Math.max(0, 0.3 + 0.75 * Math.cos(a - turn) + 0.35 * (k % 2) + rng.gauss() * 0.25);
      const side: Vec3 = [0, Math.cos(a) * r * 0.97, Math.sin(a) * r * 0.97];
      return [b.vertex(add(at, side), unit([out * 0.7, side[1] / r, side[2] / r]), -1, BARK.live, light(add(at, side))),
        b.vertex(add(add(at, side, 0.93), [out * long, 0, 0]), unit([out, side[1] / r, side[2] / r]), -1, BARK.broken, 0.8)];
    });
    ring.forEach(([foot, tip], k) => {
      const [foot2, tip2] = ring[(k + 1) % ring.length];
      b.face(foot, foot2, tip2);
      b.face(foot, tip2, tip);
      b.face(middle, tip, tip2);
    });
  };
  broken(to, 1);
  if (!rooted) broken(from, -1);
  else {
    // The plate of earth and roots that came up with it, wider than high and torn at its rim.
    const heart = axis(from);
    const { points, faces } = ball(2);
    const corner = points.map((d) => {
      const a = Math.atan2(d[2], d[1]);
      const lump = 1 + 0.13 * Math.sin(3 * a + 1) + 0.1 * Math.sin(7 * a) + rng.gauss() * 0.05;
      const flat = 0.15 * (1 + 0.3 * Math.sin(4 * d[1] + 5 * d[2])) + 0.03 * rng.gauss();
      const q: Vec3 = [heart[0] + d[0] * flat, heart[1] + d[1] * 0.5 * lump, heart[2] + d[2] * 0.58 * lump];
      return b.vertex(q, unit([d[0] * 3, d[1] + rng.gauss() * 0.2, d[2] + rng.gauss() * 0.2]), -1, BARK.earth, 0.3 + 0.5 * clamp01(0.5 + d[1]));
    });
    for (const [i, j, k] of faces) b.face(corner[i], corner[j], corner[k]);
    for (let k = 0; k < 18; k++) {
      const a = k * 2.399963 + rng.range(-0.3, 0.3);
      const out: Vec3 = [rng.range(-0.35, 0.1), Math.cos(a), Math.sin(a) * 1.12];
      // Some hug the face of the plate, the others stick out at its rim and hang down.
      const rim = k % 3 > 0;
      const root = add(heart, [rim ? out[0] * 0.2 : -0.12, out[1], out[2]], rim ? 0.36 : 0.1);
      const knee = add(root, out, rng.range(0.12, 0.2));
      const end = add(knee, unit([out[0] - 0.3, out[1] * 0.7 - 0.45 + rng.gauss() * 0.3, out[2] * 0.8 + rng.gauss() * 0.4]), rng.range(0.06, 0.2));
      const r = rng.range(0.014, 0.034);
      b.limb([root, knee, end], r, r * 0.2, 4, light, BARK.earth);
    }
  }
  // What is left of its branches. Those it fell on have gone into the ground.
  for (let k = 0; k < 8; k++) {
    const x = from + (to - from) * (0.3 + 0.085 * k + rng.range(-0.03, 0.03));
    const a = (k * 2.399963) % (2 * Math.PI);
    const dir = unit([rng.range(0.35, 0.9), Math.abs(Math.cos(a)) + 0.05, Math.sin(a) * 1.3]);
    const r = radius(x);
    const at = axis(x);
    const long = rng.next() < 0.4 ? rng.range(0.4, 0.75) : rng.range(0.1, 0.24);
    const knee = add(add(at, dir, r * 0.7), dir, long * 0.5);
    b.limb([add(at, dir, r * 0.5), knee, add(knee, unit(add(dir, [0.35, rng.gauss() * 0.25, rng.gauss() * 0.25])), long * 0.55)], r * 0.24, r * 0.06, 4, light, moss * 0.5);
  }
  // Small plants take root in the moss.
  for (let k = 0; k < Math.round(26 * moss); k++) {
    const x = from + (to - from) * rng.range(0.03, 0.9);
    const tilt = rng.range(-0.8, 0.8);
    const r = radius(x);
    const foot = add(axis(x), [0, Math.cos(tilt) * r * 0.9, Math.sin(tilt) * r * 0.9]);
    b.sprig(rng, foot, unit([rng.gauss() * 0.4, 1, tilt + rng.gauss() * 0.4]), rng.range(0.06, 0.13), 0.9, k % 4 ? TWIG.heather : TWIG.small, (p) => [unit([p[0] - x, 1, p[2] - foot[2]]), 0.85]);
  }
  return b.finish();
}

function growUndergrowth(): TreeModel[] {
  const models: TreeModel[] = [];
  const put = (kind: number, ...shapes: TreeModel[]) => shapes.forEach((m, k) => (models[kind * SHAPES + k] = m));
  put(COVER.bush,
    leafy(new Rng(61), { width: 0.022, fork: 0.05, lean: 0.06 }, {
      center: [0, 0.5, 0], size: [0.5, 0.48, 0.5], tufts: 20, tuft: 0.2, cards: 8, cell: TWIG.leaves, out: 0.72, floor: -0.85,
    }),
    leafy(new Rng(62), { width: 0.02, fork: 0.08, lean: 0.1 }, {
      center: [0.04, 0.52, 0], size: [0.6, 0.42, 0.46], tufts: 17, tuft: 0.21, cards: 8, cell: TWIG.small, out: 0.8, floor: -0.8,
    }));
  put(COVER.heath, cushion(new Rng(71), 80, [0.85, 0.95, 0.85]), cushion(new Rng(72), 66, [0.65, 0.95, 0.9]));
  put(COVER.scrub, brush(new Rng(81), 16, 0.6), brush(new Rng(82), 20, 0.72));
  put(COVER.fern, fern(new Rng(91), 19, 1.5), fern(new Rng(92), 15, 1.35));
  put(COVER.boulder, rock(new Rng(101), 16, 9, [0.85, 0.72, 0.75], 0.28), rock(new Rng(102), 13, 8, [0.7, 0.68, 0.95], 0.3));
  put(COVER.crag, rock(new Rng(111), 11, 34, [0.8, 0.86, 0.66], 0.22), rock(new Rng(112), 9, 40, [0.62, 0.92, 0.85], 0.18));
  put(COVER.reed, reeds(new Rng(121), 22, 0.68, TWIG.reed), reeds(new Rng(122), 20, 0.62, TWIG.bulrush));
  put(COVER.log, log(new Rng(131), -LOG_HALF + 0.15, LOG_HALF - 0.1, [0.17, 0.085], true, 0.55), log(new Rng(132), -LOG_HALF + 0.35, LOG_HALF - 0.35, [0.21, 0.15], false, BARK.mossy));
  return models;
}

export const UNDERGROWTH: PlantKinds = {
  kinds: COVERS, reach: [0.9, 1.36, 0.9, 1.25, 1.22, 1.2, 1.2, LOG_HALF + 0.3], near: [1, 1, 1, 1, 1.2, 1, 1, 4], stones: [COVER.boulder, COVER.crag], sunk: [1, 1, 1, 1, 0.03, 1, 1, 1], lying: COVER.log,
  girth: [0.72, 1.3], lens: [0.25, 0.9], sway: [0.035, 0.035, 0.035, 0.035, 0.07, 0, 0, 0], grow: growUndergrowth,
};
