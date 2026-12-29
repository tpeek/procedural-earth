/** The parts of the atlas that every sample reads, laid out in a kernel's memory along with
 *  a few tables that make reading them quick. */
import { atan, hypot } from '../core/exact';
import { HALF_FACE } from '../core/cubeSphere';
import { RIVER_POINTS, RIVER_STRIDE, type Atlas } from './atlas/format';
import { ATLAS_START } from './layout';

/** The block opens with one 8-byte slot for each of these. The first eight hold integers:
 *  byte addresses of the arrays, and vertices per row. The rest hold doubles. */
export const HEAD = {
  fields: 0, lake: 1, reach: 2, near: 3, rivers: 4, balls: 5, edges: 6, stride: 7,
  /** Vertices per row again, and per face. */
  row: 8, face: 9,
  /** Entries of `edges` per unit of face coordinate. */
  scale: 10,
  size: 12,
} as const;

/** Flags per cell: whether a river passes one of its 4×4 surrounding vertices, and whether a
 *  volcano is listed at one of its four corners. */
export const NEAR = { river: 1, volcano: 2 } as const;
/** What `balls` holds per reach, in doubles: how far it extends around its centre, between
 *  which levels it runs and how wide it gets at most. */
export const BALL = { x: 0, y: 1, z: 2, radius: 3, low: 4, high: 5, half: 6, size: 8 } as const;

export class AtlasMemory {
  /** Cells per face edge, and vertices per row including the skirt. */
  readonly R: number;
  readonly P: number;
  readonly fields: Float32Array;
  readonly lake: Float32Array;
  readonly reach: Int32Array;
  readonly rivers: Float32Array;
  readonly near: Uint8Array;
  /** Bounds of each reach, for skipping the ones that cannot matter. */
  readonly balls: Float64Array;
  /** Pairs that turn a tangent into a cell number: see `columnOf`. */
  readonly edges: Float64Array;
  private readonly scale: number;

  /** Bytes of memory a kernel needs for this world, everything before the atlas included. */
  static end(atlas: Atlas): number {
    return AtlasMemory.plan(atlas).end;
  }

  private static plan({ R, fields, lake, reach, rivers }: Atlas) {
    const P = R + 3;
    let end = ATLAS_START + HEAD.size * 8;
    const place = (bytes: number) => {
      const start = end;
      end = Math.ceil((end + bytes) / 16) * 16;
      return start;
    };
    return {
      fields: place(fields.byteLength), lake: place(lake.byteLength), reach: place(reach.byteLength), near: place(6 * P * P),
      rivers: place(rivers.byteLength), balls: place((rivers.length / RIVER_STRIDE) * BALL.size * 8), edges: place((4 * R + 1) * 16), end,
    };
  }

  constructor(memory: ArrayBuffer, atlas: Atlas) {
    const { R } = atlas;
    const P = R + 3;
    this.R = R;
    this.P = P;
    this.scale = 2 * R;
    const at = AtlasMemory.plan(atlas);
    const head = new Float64Array(memory, ATLAS_START, HEAD.size);
    const ints = new Int32Array(memory, ATLAS_START, HEAD.size * 2);
    for (const k of ['fields', 'lake', 'reach', 'near', 'rivers', 'balls', 'edges'] as const) ints[HEAD[k] * 2] = at[k];
    ints[HEAD.stride * 2] = P;
    head[HEAD.row] = P;
    head[HEAD.face] = P * P;
    head[HEAD.scale] = this.scale;

    this.fields = new Float32Array(memory, at.fields, atlas.fields.length);
    this.lake = new Float32Array(memory, at.lake, atlas.lake.length);
    this.reach = new Int32Array(memory, at.reach, atlas.reach.length);
    this.rivers = new Float32Array(memory, at.rivers, atlas.rivers.length);
    this.near = new Uint8Array(memory, at.near, 6 * P * P);
    this.balls = new Float64Array(memory, at.balls, (atlas.rivers.length / RIVER_STRIDE) * BALL.size);
    this.edges = new Float64Array(memory, at.edges, (4 * R + 1) * 2);
    for (const k of ['fields', 'lake', 'reach', 'rivers'] as const) this[k].set(atlas[k]);
    this.findBalls();
    this.flagCells(atlas.volcanoAt);
    this.findEdges();
  }

  private findBalls(): void {
    const rv = this.rivers;
    for (let i = 0; i < this.balls.length / BALL.size; i++) {
      const o = i * RIVER_STRIDE;
      const e = o + (RIVER_POINTS - 1) * 5;
      const c = [0, 1, 2].map((k) => (rv[o + k] + rv[e + k]) / 2);
      let radius = 0;
      let low = Infinity;
      let high = -Infinity;
      let half = 0;
      for (let q = o; q <= e; q += 5) {
        radius = Math.max(radius, hypot(rv[q] - c[0], rv[q + 1] - c[1], rv[q + 2] - c[2]));
        low = Math.min(low, rv[q + 3]);
        high = Math.max(high, rv[q + 3]);
        half = Math.max(half, rv[q + 4]);
      }
      this.balls.set([...c, radius, low, high, half], i * BALL.size);
    }
  }

  private flagCells(volcanoAt: Int16Array): void {
    const { P, near, reach } = this;
    /** Flags the cells from `before` steps before a vertex to `after` steps past it. */
    const flag = (f: number, i: number, j: number, before: number, after: number, bit: number) => {
      for (let b = Math.max(0, j - before); b <= Math.min(P - 1, j + after); b++)
        for (let a = Math.max(0, i - before); a <= Math.min(P - 1, i + after); a++) near[(f * P + b) * P + a] |= bit;
    };
    for (let f = 0, o = 0; f < 6; f++) {
      for (let j = 0; j < P; j++) {
        for (let i = 0; i < P; i++, o++) {
          if (reach[o] >= 0) flag(f, i, j, 2, 1, NEAR.river);
          if (volcanoAt[o * 2] >= 0 || volcanoAt[o * 2 + 1] >= 0) flag(f, i, j, 1, 0, NEAR.volcano);
        }
      }
    }
  }

  /** Cell borders are evenly spaced in angle, so finding a cell takes an arctangent, which is
   *  slow. But there are few borders. Each is found here to the last bit by bisection, with
   *  the same formula that places points for `survey`. */
  private findEdges(): void {
    const { R, edges } = this;
    const column = (a: number) => Math.min(R - 1, Math.floor(((atan(a) / HALF_FACE) * 0.5 + 0.5) * R));
    const borders: number[] = [];
    for (let k = 1; k < R; k++) {
      let lo = -1;
      let hi = 1;
      for (;;) {
        const mid = (lo + hi) / 2;
        if (mid <= lo || mid >= hi) break;
        if (column(mid) >= k) hi = mid;
        else lo = mid;
      }
      borders.push(hi);
    }
    // Slices are narrower than any cell, so each holds one border at most. One just before a
    // slice still counts as inside, because rounding can carry a point over the slice's start.
    let k = 0;
    for (let i = 0; i <= 4 * R; i++) {
      while (k < borders.length && borders[k] < i / this.scale - 1 - 1e-9) k++;
      edges[i * 2] = k;
      edges[i * 2 + 1] = borders[k] ?? Infinity;
    }
  }

  /** Column of cells at a tangent from -1 to 1: the cell where its slice of the range starts,
   *  or the next one from the border within that slice on. */
  private columnOf(a: number): number {
    const i = Math.floor((a + 1) * this.scale) * 2;
    return this.edges[i] + (a >= this.edges[i + 1] ? 1 : 0);
  }

  /** Index of the cell's first vertex; the same cell that `dirToFace` leads to. */
  cellOf(x: number, y: number, z: number): number {
    const ax = Math.abs(x);
    const ay = Math.abs(y);
    const az = Math.abs(z);
    let face: number;
    let a: number;
    let b: number;
    if (ax >= ay && ax >= az) {
      face = x > 0 ? 0 : 1;
      a = (x > 0 ? -z : z) / ax;
      b = y / ax;
    } else if (ay >= az) {
      face = y > 0 ? 2 : 3;
      a = x / ay;
      b = (y > 0 ? -z : z) / ay;
    } else {
      face = z > 0 ? 4 : 5;
      a = (z > 0 ? x : -x) / az;
      b = y / az;
    }
    return face * this.P * this.P + (this.columnOf(b) + 1) * this.P + this.columnOf(a) + 1;
  }

  /** The atlas with its large arrays read from here, so that the originals can be let go. */
  adopt(atlas: Atlas): Atlas {
    return { ...atlas, fields: this.fields, lake: this.lake, reach: this.reach, rivers: this.rivers };
  }
}
