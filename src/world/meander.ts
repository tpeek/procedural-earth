/** The course of a river within its valley, in the river's own coordinates.
 *
 *  The atlas gives a river an axis, one point every eight kilometres or so. Along it runs a phase that grows by
 *  one from bend to bend. This file bends the river around the axis: how far it strays to the
 *  side and how far its loops lean over, at any phase. The atlas uses it to end side rivers at
 *  the water and not on the axis, `ground.ts` to shape the ground.
 *
 *  Only sums and products, since `groundWasm.ts` repeats this to the last bit. */

/** Length of one bend along the axis, and how far the widest swing from it, in half widths. */
export const BEND = { length: 9, swing: 5.4 } as const;
/** How far loops bulge over their own necks, and how much they lean downstream, in bends. */
export const LOOP = 0.5;
export const LEAN = 0.14;
/** Bends differ in size: the least of them, and what chance adds. */
export const SIZE = { least: 0.4, more: 0.8 } as const;
/** Second term of a polynomial that stands in for a cosine. */
export const ROUND = 0.915;

/** A number in 0..1 for a whole number. */
export function chance(i: number): number {
  let h = Math.imul(i, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) & 0xffff) / 65536;
}

export const sizeOf = (bend: number): number => SIZE.least + SIZE.more * chance(bend);

/** Place on the river: phase along the axis, and distance to its left in units of the swing;
 *  then how both change with the phase. */
export const C = { along: 0, across: 0, dAlong: 0, dAcross: 0, size: 0, turn: 0 };

/** Fills `C` for a phase. `loose` is 1 where a river swings freely and 0 where it cannot. */
export function course(phase: number, loose: number): void {
  const j = Math.floor(phase);
  const t = phase - j;
  courseBetween(phase, loose, j, sizeOf(j), sizeOf(j + 1), t);
}

/** The same with the sizes of the bends before and after known. */
export function courseBetween(phase: number, loose: number, j: number, before: number, after: number, t: number): void {
  const late = t >= 0.5;
  const f = late ? t - 1 : t;
  const side = (j + (late ? 1 : 0)) & 1 ? -1 : 1;
  const size = before + (after - before) * (t * t * (3 - 2 * t));
  const grow = (after - before) * (6 * t * (1 - t));
  const q = f * f;
  const turn = (1 - 4 * q) * (1 - ROUND * q);
  const dTurn = -2 * f * (4 * (1 - ROUND * q) + ROUND * (1 - 4 * q));
  const loop = f * (1 - 4 * q);
  const dLoop = 1 - 12 * q;
  // The lean fades out evenly toward the axis, or the river would have a corner there.
  const bulge = LOOP * loop + LEAN * (turn * turn);
  const dBulge = LOOP * dLoop + LEAN * (2 * (turn * dTurn));
  C.along = phase + loose * size * bulge;
  C.dAlong = 1 + loose * (grow * bulge + size * dBulge);
  C.across = side * size * turn;
  C.dAcross = side * (grow * turn + size * dTurn);
  C.size = size;
  C.turn = turn;
}

/** How much wider than its water a braided river's bed is, at most. */
export const BRAID = 2.2;
/** Width of the plain that a river builds along each of its arms in a delta, in metres and in
 *  half widths of the arm. It narrows where the river builds less than `ebb`. */
export const PLAIN = { least: 700, more: 9, ebb: 0.6 } as const;
/** How far from its axis a river of this half width may run or lay down its load: everything
 *  within is flat. */
export const beltOf = (half: number, loose: number, split: number, built: number): number =>
  half * (1 + BRAID * split + BEND.swing * (SIZE.least + SIZE.more) * loose) + Math.min(1, built / PLAIN.ebb) * (PLAIN.least + PLAIN.more * half);

/** Mean height of a waterfall, metres. They lie at the same levels everywhere, as if on beds of
 *  hard rock, so rivers that meet agree on where they are. */
export const DROP = 60;
/** Share of the level's range between two ledges that the drop itself takes: waterfalls, or
 *  rapids where the rock is softer. */
export const BRINK = { fall: 0.02, rapids: 0.35, soft: 0.55 } as const;

/** How rough the water stays at the foot of a drop. */
export const CHURN = 5;

/** Level of a river that takes its fall in steps: that of the last ledge below, except on the
 *  brink of the next. At the top of rapids it can lie a little above `z`; rivers take the lower.
 *  `STEP.steep` is how much rougher the water is than on an even slope. */
export const STEP = { level: 0, steep: 0 };
export function ledge(z: number): void {
  const q = z / DROP;
  const k = Math.floor(q);
  const edge = (i: number) => i + 0.2 + 0.6 * chance(i);
  const mine = edge(k);
  const above = q >= mine;
  const low = above ? mine : edge(k - 1);
  const high = above ? edge(k + 1) : mine;
  const gap = high - low;
  const brink = chance((above ? k + 1 : k) + 500) < BRINK.soft ? BRINK.rapids : BRINK.fall;
  const t = ((q - low) / gap - (1 - brink)) / brink;
  const s = t < 0 ? 0 : t;
  STEP.level = (low + gap * s * s * (3 - 2 * s)) * DROP;
  // The water churns for a way below the drop.
  const churn = t < -2 ? 0 : t < 0 ? 1 + 0.5 * t : 1 - s;
  STEP.steep = (6 * s * (1 - s)) / brink + CHURN * churn * churn;
}
