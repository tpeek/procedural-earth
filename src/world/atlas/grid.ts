/** Cube-sphere lattice whose shared edge and corner vertices are stored once.
 *  Simulations therefore run on a genuinely closed surface, with no face seams. */
import { faceToDir, FACES } from '../../core/cubeSphere';
import type { Vec3 } from '../../core/math';

export class CubeGrid {
  readonly R: number;
  readonly count: number;
  /** Unique vertex id for each (face, j, i); (R+1)² entries per face. */
  readonly ids: Int32Array;
  /** Unit positions, 3 per vertex. */
  readonly pos: Float64Array;
  /** Up to 8 neighbours per vertex, padded with -1. */
  readonly nbr: Int32Array;

  constructor(R: number) {
    this.R = R;
    this.count = 6 * R * R + 2;
    const S = R + 1;
    this.ids = new Int32Array(6 * S * S);
    this.pos = new Float64Array(this.count * 3);
    this.nbr = new Int32Array(this.count * 8).fill(-1);

    const shared = new Map<number, number>();
    const span = 2 * R + 1;
    const d: Vec3 = [0, 0, 0];
    let next = 0;
    for (let f = 0; f < 6; f++) {
      const { n, u, v } = FACES[f];
      for (let j = 0; j <= R; j++) {
        for (let i = 0; i <= R; i++) {
          const a = 2 * i - R;
          const b = 2 * j - R;
          let id = -1;
          const onEdge = i === 0 || j === 0 || i === R || j === R;
          let key = 0;
          if (onEdge) {
            const x = n[0] * R + u[0] * a + v[0] * b + R;
            const y = n[1] * R + u[1] * a + v[1] * b + R;
            const z = n[2] * R + u[2] * a + v[2] * b + R;
            key = x + span * (y + span * z);
            id = shared.get(key) ?? -1;
          }
          if (id < 0) {
            id = next++;
            if (onEdge) shared.set(key, id);
            faceToDir(f, a / R, b / R, d);
            this.pos[id * 3] = d[0];
            this.pos[id * 3 + 1] = d[1];
            this.pos[id * 3 + 2] = d[2];
          }
          this.ids[f * S * S + j * S + i] = id;
        }
      }
    }
    if (next !== this.count) throw new Error(`grid vertex count ${next} != ${this.count}`);

    const link = (a: number, b: number) => {
      const base = a * 8;
      for (let k = 0; k < 8; k++) {
        const c = this.nbr[base + k];
        if (c === b) return;
        if (c === -1) {
          this.nbr[base + k] = b;
          return;
        }
      }
    };
    for (let f = 0; f < 6; f++) {
      for (let j = 0; j < R; j++) {
        for (let i = 0; i < R; i++) {
          const o = f * S * S + j * S + i;
          const a = this.ids[o];
          const b = this.ids[o + 1];
          const c = this.ids[o + S];
          const e = this.ids[o + S + 1];
          link(a, b); link(b, a); link(a, c); link(c, a);
          link(b, e); link(e, b); link(c, e); link(e, c);
          link(a, e); link(e, a); link(b, c); link(c, b);
        }
      }
    }
  }

  /** Chord length between two vertices, in units of the planet radius. */
  dist(a: number, b: number): number {
    const p = this.pos;
    const x = p[a * 3] - p[b * 3];
    const y = p[a * 3 + 1] - p[b * 3 + 1];
    const z = p[a * 3 + 2] - p[b * 3 + 2];
    return Math.sqrt(x * x + y * y + z * z);
  }

  /** In-place Laplacian smoothing. */
  smooth(field: Float32Array, passes: number, rate = 0.5): void {
    const tmp = new Float32Array(this.count);
    for (let p = 0; p < passes; p++) {
      for (let c = 0; c < this.count; c++) {
        let s = 0;
        let n = 0;
        for (let k = 0; k < 8; k++) {
          const b = this.nbr[c * 8 + k];
          if (b < 0) break;
          s += field[b];
          n++;
        }
        tmp[c] = field[c] + rate * (s / n - field[c]);
      }
      field.set(tmp);
    }
  }

  /** Nearest-source propagation. `dist` must be Infinity except at sources (0),
   *  where `source` holds the vertex's own id. Distances are chords in radii. */
  propagate(dist: Float32Array, source: Int32Array, maxDist: number): void {
    let queue: number[] = [];
    for (let c = 0; c < this.count; c++) if (dist[c] === 0) queue.push(c);
    while (queue.length) {
      const nextQueue: number[] = [];
      for (const c of queue) {
        const s = source[c];
        for (let k = 0; k < 8; k++) {
          const b = this.nbr[c * 8 + k];
          if (b < 0) break;
          const d = this.dist(b, s);
          if (d < dist[b] - 1e-6 && d <= maxDist) {
            dist[b] = d;
            source[b] = s;
            nextQueue.push(b);
          }
        }
      }
      queue = nextQueue;
    }
  }

  /** Tangent-plane gradient of a field, least squares over the neighbours, per radius. */
  gradient(field: Float32Array, out: Float32Array): void {
    const p = this.pos;
    for (let c = 0; c < this.count; c++) {
      const px = p[c * 3];
      const py = p[c * 3 + 1];
      const pz = p[c * 3 + 2];
      let gx = 0;
      let gy = 0;
      let gz = 0;
      let w = 0;
      for (let k = 0; k < 8; k++) {
        const b = this.nbr[c * 8 + k];
        if (b < 0) break;
        const dx = p[b * 3] - px;
        const dy = p[b * 3 + 1] - py;
        const dz = p[b * 3 + 2] - pz;
        const l2 = dx * dx + dy * dy + dz * dz;
        const s = (field[b] - field[c]) / l2;
        gx += dx * s;
        gy += dy * s;
        gz += dz * s;
        w += 0.5;
      }
      gx /= w;
      gy /= w;
      gz /= w;
      const r = gx * px + gy * py + gz * pz;
      out[c * 3] = gx - r * px;
      out[c * 3 + 1] = gy - r * py;
      out[c * 3 + 2] = gz - r * pz;
    }
  }
}
