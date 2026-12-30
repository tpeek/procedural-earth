/** Which rivers can shape the ground in each cell of the atlas grid. */
import { dirToFace, faceToDir, type FaceCoord } from '../../core/cubeSphere';
import { normalize, type Vec3 } from '../../core/math';
import { beltOf } from '../meander';
import { KNOT, RIVER_POINTS, RIVER_STRIDE } from './format';

/** Metres past its belt at which a river may still count, besides what grows with its width:
 *  valley sides, the green along the banks, and bends too small for the atlas. */
const BESIDE = { least: 15_000, base: 5000, more: 16 } as const;
/** Steps along the axis between two knots. */
const STEPS = 2;
/** Cells are never narrower than this share of the angle they span on average, and a circle
 *  never wider in face coordinates than its radius over that. */
const NARROWEST = 0.7;
/** Places at which a cell beyond the edge of a face is looked up on the next one. */
const PROBES = [0.02, 0.35, 0.65, 0.98];

/** The rivers of cell `c` are `passing[first[c]]` up to, not including, `passing[first[c + 1]]`.
 *  Cells count as their first vertices do, in faces of (R + 3)² vertices. */
export function findPassing(rivers: Float32Array, R: number, radius: number): { first: Int32Array; passing: Int32Array } {
  const P = R + 3;
  const count = 6 * P * P;
  const cells: number[] = [];
  const ids: number[] = [];
  /** The river last listed for each cell. */
  const latest = new Int32Array(count).fill(-1);
  const fc: FaceCoord = { face: 0, s: 0, t: 0 };
  const other: FaceCoord = { face: 0, s: 0, t: 0 };
  const d: Vec3 = [0, 0, 0];
  const add = (f: number, i: number, j: number, id: number) => {
    const c = f * P * P + (j + 1) * P + i + 1;
    if (latest[c] === id) return;
    latest[c] = id;
    cells.push(c);
    ids.push(id);
  };
  const column = (s: number) => Math.min(R - 1, Math.max(0, Math.floor((s * 0.5 + 0.5) * R)));

  for (let id = 0; id < rivers.length / RIVER_STRIDE; id++) {
    for (let k = 0; k < (RIVER_POINTS - 1) * STEPS + 1; k++) {
      const s = Math.min(RIVER_POINTS - 2, Math.floor(k / STEPS));
      const t = k / STEPS - s;
      const a = id * RIVER_STRIDE + s * KNOT.size;
      const b = a + KNOT.size;
      const widest = (slot: number) => Math.max(rivers[a + slot], rivers[b + slot]);
      const half = widest(KNOT.half);
      const belt = beltOf(half, widest(KNOT.loose), widest(KNOT.split), widest(KNOT.built));
      const far = belt + Math.max(BESIDE.least, BESIDE.base + BESIDE.more * half);
      const p = normalize([0, 1, 2].map((q) => rivers[a + q] + (rivers[b + q] - rivers[a + q]) * t) as Vec3);
      dirToFace(p[0], p[1], p[2], fc);
      const around = (far / radius / (Math.PI / 2 / R)) / NARROWEST;
      const x = (fc.s * 0.5 + 0.5) * R;
      const y = (fc.t * 0.5 + 0.5) * R;
      for (let j = Math.floor(y - around); j <= y + around; j++) {
        for (let i = Math.floor(x - around); i <= x + around; i++) {
          if (i >= 0 && j >= 0 && i < R && j < R) {
            add(fc.face, i, j, id);
            continue;
          }
          for (const v of PROBES) {
            for (const u of PROBES) {
              faceToDir(fc.face, (2 * (i + u)) / R - 1, (2 * (j + v)) / R - 1, d);
              dirToFace(d[0], d[1], d[2], other);
              add(other.face, column(other.s), column(other.t), id);
            }
          }
        }
      }
    }
  }

  const first = new Int32Array(count + 1);
  for (const c of cells) first[c + 1]++;
  for (let c = 0; c < count; c++) first[c + 1] += first[c];
  const passing = new Int32Array(ids.length);
  const next = first.slice();
  ids.forEach((id, k) => (passing[next[cells[k]]++] = id));
  return { first, passing };
}
