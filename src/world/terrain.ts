/** Terrain synthesis: the single source of truth for the shape of the ground.
 *
 *  `evaluate` is a pure function of a direction and a sample spacing. Spacing only
 *  removes octaves too fine for the caller's grid, so a coarse tile is a filtered
 *  view of the same landscape that a fine tile resolves.
 *
 *  Tiles work on batches instead, in the kernel's memory: `place` directions, then `begin`,
 *  `carve` and `land` leave the results in `kernel.state` and `kernel.out`. */
import { dirToFace, type FaceCoord } from '../core/cubeSphere';
import { normalize, type Vec3 } from '../core/math';
import type { Atlas } from './atlas/format';
import { NEAR } from './atlasMemory';
import { raiseVolcanoes } from './ground';
import { BATCH, CELL, OUT, S } from './layout';
import { JsKernel, makePlan, type Kernel, type OctavePlan } from './octaves';

/** Result of `evaluate`. Reused between calls; copy what you keep. */
export interface TerrainSample {
  /** Ground elevation in metres, sea floor and lake beds included. */
  height: number;
  /** Elevation of the governing water surface (0 at sea). */
  waterLevel: number;
  /** True when the ground is submerged. */
  wet: boolean;
  /** Visible surface: water where wet, ground elsewhere. */
  surface: number;
  /** Mean annual sea-level temperature, °C. */
  temperature: number;
  precipitation: number;
  /** 0 plains … 1 high mountains. */
  mountain: number;
  /** 1 at a river bank, fading to 0 across its valley. */
  riparian: number;
  /** Share of this sample's footprint covered by a river too narrow to resolve. */
  riverCover: number;
  /** Positive along gully floors, negative on spurs. */
  vale: number;
  /** 0..1 fresh volcanic ground. */
  lava: number;
  /** 0..1 sand-sea (erg) mask. */
  dunes: number;
  /** 0..1 salt crust, on the bed of a shrunken lake. */
  salt: number;
  /** 0..1 bare sand or gravel beside a river; on its water, white water. */
  strand: number;
  /** Reusable natural variation, about [-1, 1], at decreasing scales. */
  varLow: number;
  varMid: number;
  varHigh: number;
}

export class Terrain {
  readonly atlas: Atlas;
  readonly radius: number;
  readonly kernel: Kernel;
  private readonly result = {} as TerrainSample;
  private readonly fc: FaceCoord = { face: 0, s: 0, t: 0 };
  /** Points of the batch that have volcanoes around. */
  private readonly hot = new Uint8Array(BATCH);
  private readonly plans = new Map<number, OctavePlan>();

  constructor(atlas: Atlas, kernel: Kernel = new JsKernel(atlas)) {
    this.kernel = kernel;
    this.atlas = kernel.atlas.adopt(atlas);
    this.radius = atlas.config.radius;
  }

  private plan(spacing: number): OctavePlan {
    let p = this.plans.get(spacing);
    if (!p) {
      // Tiles use a few dozen spacings; other callers may ask for any number.
      if (this.plans.size > 200) this.plans.clear();
      p = makePlan(this.radius, this.atlas.config.seed, spacing);
      this.plans.set(spacing, p);
    }
    this.kernel.use(p);
    return p;
  }

  /** Puts a unit direction into the batch. */
  place(i: number, x: number, y: number, z: number): void {
    const F = this.kernel.f64;
    F[i] = x;
    F[BATCH + i] = y;
    F[2 * BATCH + i] = z;
  }

  /** Macro coordinates of a ground direction, not normalised. Rivers and destinations in the
   *  atlas are given in these. */
  warp(x: number, y: number, z: number): Vec3 {
    this.place(0, x, y, z);
    this.kernel.warp(1, this.plan(1000).warps);
    const st = this.kernel.state;
    return [st[S.dx], st[S.dy], st[S.dz]];
  }

  /** Ground direction whose macro coordinates are `target`: the inverse of the warp. */
  unwarp(target: readonly number[]): Vec3 {
    let p: Vec3 = [target[0], target[1], target[2]];
    for (let i = 0; i < 40; i++) {
      const [x, y, z] = this.warp(p[0], p[1], p[2]);
      const l = 1 / Math.sqrt(x * x + y * y + z * z);
      const ex = target[0] - x * l;
      const ey = target[1] - y * l;
      const ez = target[2] - z * l;
      p = normalize([p[0] + 0.55 * ex, p[1] + 0.55 * ey, p[2] + 0.55 * ez]);
      if (ex * ex + ey * ey + ez * ez < 1e-13) break;
    }
    return p;
  }

  /** The same for the first points of the batch at once. `target` holds three numbers for each, and
   *  the batch where to begin. Six rounds from the target itself end some 50 m away, as do three
   *  from close by. */
  approach(target: Float64Array, count: number, rounds: number): void {
    const { f64: F, state: st } = this.kernel;
    const { warps } = this.plan(1000);
    for (let k = 0; k < rounds; k++) {
      this.kernel.warp(count, warps);
      for (let i = 0; i < count; i++) {
        const x = F[i] + 0.8 * (target[i * 3] - st[S.dx + i]);
        const y = F[BATCH + i] + 0.8 * (target[i * 3 + 1] - st[S.dy + i]);
        const z = F[2 * BATCH + i] + 0.8 * (target[i * 3 + 2] - st[S.dz + i]);
        const l = 1 / Math.sqrt(x * x + y * y + z * z);
        this.place(i, x * l, y * l, z * l);
      }
    }
  }

  /** Evaluates the first points of the batch and leaves the results in `kernel.out`. */
  sample(count: number, spacing: number): void {
    this.begin(count, spacing, 0);
    this.carve(0, count, spacing, 0);
    this.land(0, count, spacing);
  }

  /** Exact evaluation at one point. */
  evaluate(x: number, y: number, z: number, spacing: number): TerrainSample {
    this.place(0, x, y, z);
    this.sample(1, spacing);
    const { state: st, out } = this.kernel;
    const s = this.result;
    s.height = out[OUT.height];
    s.waterLevel = out[OUT.waterLevel];
    s.wet = out[OUT.wet] > 0;
    s.surface = out[OUT.surface];
    s.temperature = st[S.temperature];
    s.precipitation = st[S.precipitation];
    s.mountain = st[S.m];
    s.riparian = out[OUT.riparian];
    s.riverCover = out[OUT.riverCover];
    s.vale = st[S.vale];
    s.lava = st[S.lava];
    s.dunes = out[OUT.dunes];
    s.salt = out[OUT.salt];
    s.strand = out[OUT.strand];
    s.varLow = st[S.low];
    s.varMid = st[S.mid];
    s.varHigh = st[S.high];
    return s;
  }

  /** Large-scale part for the first points of the batch: warp, macro fields and detail
   *  octaves below `until`. Every value it leaves in the state is smooth at that scale and
   *  may be interpolated between points. */
  begin(count: number, spacing: number, until: number): void {
    const plan = this.plan(spacing);
    // The warp bends every macro feature at eight scales, so the 40 km atlas lattice never
    // shows and coastlines stay intricate all the way down.
    this.kernel.warp(count, plan.warps);
    const hot = this.locate(count);
    this.kernel.survey(count);
    for (let i = 0; i < hot; i++) raiseVolcanoes(this.kernel.f64, this.atlas, this.radius, this.hot[i]);
    this.kernel.character(count);
    this.kernel.octaves(0, count, 0, Math.min(until + 1, plan.steps));
  }

  /** The remaining octaves, `from` and finer, for points [first, end). */
  carve(first: number, end: number, spacing: number, from: number): void {
    const plan = this.plan(spacing);
    this.kernel.octaves(first, end, from + 1, plan.steps);
  }

  /** Landform details and water for points [from, to), whose octaves are done. */
  land(from: number, to: number, spacing: number): void {
    const plan = this.plan(spacing);
    this.kernel.land(from, to, plan.dunes, plan.meanders);
  }

  /** Finds the atlas cell of each point's macro coordinates. Returns how many of the points
   *  have volcanoes around, listed in `hot`. */
  private locate(count: number): number {
    const { state: st, cells, atlas: { R, P, near } } = this.kernel;
    let hot = 0;
    for (let i = 0; i < count; i++) {
      const fc = dirToFace(st[S.dx + i], st[S.dy + i], st[S.dz + i], this.fc);
      const gx = (fc.s * 0.5 + 0.5) * R;
      const gy = (fc.t * 0.5 + 0.5) * R;
      const i0 = Math.min(R - 1, Math.floor(gx));
      const j0 = Math.min(R - 1, Math.floor(gy));
      const cell = fc.face * P * P + (j0 + 1) * P + i0 + 1;
      cells[CELL.cell + i] = cell;
      cells[CELL.u + i] = gx - i0;
      cells[CELL.v + i] = gy - j0;
      if (near[cell] & NEAR.volcano) this.hot[hot++] = i;
    }
    return hot;
  }
}
