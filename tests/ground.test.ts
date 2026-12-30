import { beforeAll, describe, expect, it } from 'vitest';
import { dirToFace, faceToDir } from '../src/core/cubeSphere';
import { normalize, type Vec3 } from '../src/core/math';
import { hashString, Rng } from '../src/core/rng';
import { CHANNELS, KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas } from '../src/world/atlas/format';
import { NEAR } from '../src/world/atlasMemory';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { BATCH, CELL, OUT, S } from '../src/world/layout';
import { JsKernel, makePlan, type Kernel, type OctavePlan } from '../src/world/octaves';
import { FIELD, GRID_WIDTH } from '../src/world/texels';
import { smallAtlas } from './fixtures';

const RADIUS = 6_371_000;
const SPACINGS = [78_000, 19_546, 5000, 2443, 1221, 611, 305, 76, 38.2, 4.77, 0.597];
/** Rivers of every kind side by side: winding, braided, falling, building deltas, or several of
 *  these at once. Small worlds have few of some. */
function mixRivers(atlas: Atlas): Atlas {
  const rng = new Rng(7);
  const rivers = atlas.rivers.slice();
  for (let o = 0; o < rivers.length; o += RIVER_STRIDE) {
    // Wide ones are easier to hit, and steep ones have more rapids.
    const wider = rng.next() < 0.6 ? 8 : 1;
    const steeper = rng.next() < 0.6 ? 900 : 0;
    for (let s = 0; s < RIVER_POINTS; s++) {
      rivers[o + s * KNOT.size + KNOT.half] *= wider;
      rivers[o + s * KNOT.size + KNOT.level] += steeper * (RIVER_POINTS - s);
    }
    for (const kind of [KNOT.loose, KNOT.split, KNOT.fall, KNOT.built]) {
      const most = rng.next() < 0.5 ? 0 : rng.next();
      for (let s = 0; s < RIVER_POINTS; s++) rivers[o + s * KNOT.size + kind] = most * (rng.next() < 0.2 ? 0 : rng.next());
    }
  }
  return { ...atlas, rivers };
}
const atlas = mixRivers(smallAtlas('meridian'));
const js = new JsKernel(atlas);
let wasm: Kernel;
beforeAll(() => {
  wasm = makeKernel(compileKernel(), atlas);
  expect(wasm.name).toBe('wasm');
});

const P = atlas.R + 3;
/** The slow way to a cell, as the atlas itself defines it. */
function cellByAngle(d: Vec3): number {
  const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
  const at = (s: number) => Math.min(atlas.R - 1, Math.floor((s * 0.5 + 0.5) * atlas.R));
  return f.face * P * P + (at(f.t) + 1) * P + at(f.s) + 1;
}

const lakes: number[] = [];
atlas.lake.forEach((l, o) => {
  const [i, j] = [o % P, Math.floor(o / P) % P];
  if (l !== NO_LAKE && i > 0 && j > 0 && i < P - 1 && j < P - 1) lakes.push(o);
});

function randomness(seed: string) {
  const rng = new Rng(hashString(seed));
  const range = (lo: number, hi: number) => lo + (hi - lo) * rng.next();
  const pick = <T>(...list: T[]) => list[Math.floor(rng.next() * list.length)];
  /** Somewhere on the planet, more often than not on a river, a lake or a border of cells. */
  const place = (): Vec3 => {
    const kind = rng.next();
    if (kind < 0.5) {
      const o = Math.floor((rng.next() * atlas.rivers.length) / RIVER_STRIDE) * RIVER_STRIDE + Math.floor(rng.next() * RIVER_POINTS) * KNOT.size;
      const off = pick(0, 1e-6, 2e-5, 2e-4, 1e-3, 5e-3);
      return normalize([0, 1, 2].map((k) => atlas.rivers[o + k] + range(-off, off)) as Vec3);
    }
    const o = lakes[Math.floor(rng.next() * lakes.length)];
    if (kind < 0.75) return faceToDir(Math.floor(o / P / P), -1 + (2 * ((o % P) - 1 + range(-1, 1))) / atlas.R, -1 + (2 * ((Math.floor(o / P) % P) - 1 + range(-1, 1))) / atlas.R);
    const edge = () => pick(range(-1, 1), -1, 0, 1, -1 + (2 * Math.floor(range(0, atlas.R))) / atlas.R);
    return faceToDir(Math.floor(range(0, 6)), edge(), edge());
  };
  return { range, pick, place, next: () => rng.next() };
}

/** Same bits, counting 0 and -0 as one: nothing downstream can tell them apart. */
function firstDifference(a: ArrayLike<number>, b: ArrayLike<number>): string | null {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `field ${Math.floor(i / BATCH)}, point ${i % BATCH}: ${a[i]} and ${b[i]}`;
  return null;
}

/** Puts finished octaves into both kernels: plausible values, or ones that sit on thresholds. */
function scatter(seed: string, plan: OctavePlan): void {
  const { range, pick, place, next } = randomness(seed);
  const st = js.state;
  for (let i = 0; i < BATCH; i++) {
    // Neighbours often share a cell, as in a tile, and often do not.
    const d = i % 2 && next() < 0.6 ? normalize([0, 1, 2].map((k) => js.f64[k * BATCH + i - 1] + st[k * BATCH + i - 1] + range(-1e-4, 1e-4)) as Vec3) : place();
    const shift = [0, 1, 2].map(() => range(-0.01, 0.01));
    d.forEach((v, k) => {
      js.f64[k * BATCH + i] = v - shift[k];
      st[k * BATCH + i] = shift[k];
    });
    st[S.h + i] = pick(range(-8000, 7000), range(-40, 70), range(-40, 70), range(0, 800), range(0, 800), -30, -12, 0, 14, 60, -5);
    st[S.m + i] = pick(0, range(0, 0.35), range(0, 1.25), 0.35, 1);
    st[S.rugged + i] = pick(0, 1, next(), range(0.2, 0.5));
    st[S.temperature + i] = pick(range(-40, 30), range(2, 30));
    st[S.precipitation + i] = pick(0, range(0, 0.4), range(0, 3));
    st[S.lakeCover + i] = pick(0, 0, range(0, 0.7), range(0, 1), 0.24, 0.62, 1);
    st[S.salt + i] = pick(0, 0, range(0, 12), 12, 0.5, 4);
    st[S.low + i] = range(-1, 1);
    st[S.mid + i] = range(-1, 1);
  }
  for (const k of [js, wasm]) k.use(plan);
  wasm.f64.set(js.f64);
}

describe('the atlas in kernel memory', () => {
  it('finds the same cell as the arctangent does', () => {
    const { place, range } = randomness('cells');
    for (let i = 0; i < 60_000; i++) {
      const d = place();
      expect(js.atlas.cellOf(...d)).toBe(cellByAngle(d));
    }
    // Right beside each border, and on it.
    const next = new Float64Array(1);
    const bits = new BigInt64Array(next.buffer);
    for (let k = 0; k < js.atlas.edges.length; k += 2) {
      const border = js.atlas.edges[k + 1];
      if (border === Infinity) continue;
      for (let ulps = -8n; ulps <= 8n; ulps++) {
        next[0] = border;
        bits[0] += ulps;
        for (const d of [[1, range(-1, 1), -next[0]], [next[0], range(-1, 1), 1], [range(-1, 1), -1, next[0]]] as Vec3[]) expect(js.atlas.cellOf(...d)).toBe(cellByAngle(d));
      }
    }
  });

  it('knows which cells have rivers and volcanoes around', () => {
    const has = (o: number, reachBefore: number, reachAfter: number, test: (v: number) => boolean) => {
      const [i, j, f] = [o % P, Math.floor(o / P) % P, Math.floor(o / P / P)];
      for (let b = Math.max(0, j - reachBefore); b <= Math.min(P - 1, j + reachAfter); b++)
        for (let a = Math.max(0, i - reachBefore); a <= Math.min(P - 1, i + reachAfter); a++) if (test((f * P + b) * P + a)) return true;
      return false;
    };
    js.atlas.near.forEach((flags, o) => {
      expect(!!(flags & NEAR.river)).toBe(atlas.first[o + 1] > atlas.first[o]);
      expect(!!(flags & NEAR.volcano)).toBe(has(o, 0, 1, (v) => atlas.volcanoAt[v * 2] >= 0 || atlas.volcanoAt[v * 2 + 1] >= 0));
    });
  });

  it('is a faithful copy that can stand in for the original', () => {
    for (const k of [js, wasm]) {
      const own = k.atlas.adopt(atlas);
      for (const name of ['fields', 'lake', 'first', 'passing', 'rivers'] as const) {
        expect(own[name].buffer).toBe(k.f64.buffer);
        expect(Buffer.compare(Buffer.from(own[name].buffer, own[name].byteOffset, own[name].byteLength), Buffer.from(atlas[name].buffer))).toBe(0);
      }
      expect(own.volcanoAt).toBe(atlas.volcanoAt);
    }
  });
});

describe('ground in WebAssembly', () => {
  it('reads the atlas identically and sets up the same octaves', () => {
    for (let round = 0; round < 60; round++) {
      const { place, range, pick } = randomness(`survey ${round}`);
      js.state.fill(0);
      for (let i = 0; i < BATCH; i++) {
        place().forEach((v, k) => {
          js.f64[k * BATCH + i] = v + range(-0.01, 0.01);
          js.state[k * BATCH + i] = v;
        });
        js.cells[CELL.cell + i] = cellByAngle([js.state[S.dx + i], js.state[S.dy + i], js.state[S.dz + i]]);
        js.cells[CELL.u + i] = pick(0, 1, range(0, 1), range(0, 1), range(0, 1));
        js.cells[CELL.v + i] = pick(0, 1, range(0, 1), range(0, 1), range(0, 1));
        js.state[S.rugged + i] = range(-1, 1);
      }
      wasm.f64.set(js.f64);
      for (const k of [js, wasm]) k.survey(BATCH);
      expect(firstDifference(js.state, wasm.state), 'survey').toBeNull();
      // Volcanoes come in between; so do wilder values than this small planet has.
      for (let i = 0; i < BATCH; i++) {
        if (i % 3 === 0) js.state[S.h + i] = pick(range(-900, 300), range(-70, 50), range(-6000, 6000));
        if (i % 4 === 0) js.state[S.m + i] = range(0, 1.25);
        if (i % 5 === 0) {
          js.state[S.lava + i] = range(0, 1);
          js.state[S.bold + i] = range(0, 0.3);
        }
      }
      wasm.f64.set(js.f64);
      for (const k of [js, wasm]) k.character(BATCH);
      expect(firstDifference(js.state, wasm.state), 'character').toBeNull();
      expect(js.state.every(Number.isFinite)).toBe(true);
    }
    // Interpolation between vertices gives a vertex its own value.
    const cell = lakes[0];
    for (const k of [js, wasm]) {
      k.cells.fill(0);
      k.cells.fill(cell, CELL.cell, CELL.cell + 2);
      k.survey(2);
      expect(k.state[S.h]).toBe(atlas.fields[cell * CHANNELS]);
      expect(k.state[S.lakeCover]).toBe(1);
    }
  });

  for (const spacing of SPACINGS) {
    it(`shapes land and water identically at ${spacing} m`, () => {
      const seen = { sand: 0, river: 0, channel: 0, lake: 0, sea: 0, dry: 0, salt: 0, strand: 0, white: 0 };
      for (let round = 0; round < 80; round++) {
        const plan = makePlan(RADIUS, hashString(round % 2 ? 'meridian' : 'second world'), spacing);
        scatter(`${spacing} ${round}`, plan);
        // Tiles start at an odd point where the lattice makes them.
        const from = round % 3;
        for (const k of [js, wasm]) {
          k.out.fill(0);
          k.land(from, BATCH - (from & 1), plan.dunes, plan.meanders);
        }
        expect(firstDifference(js.out, wasm.out)).toBeNull();
        expect(js.out.every(Number.isFinite)).toBe(true);
        for (let i = from; i < BATCH - 1; i++) {
          if (js.out[OUT.dunes + i] > 0) seen.sand++;
          if (js.out[OUT.riverCover + i] > 0) seen.river++;
          if (js.out[OUT.salt + i] > 0) seen.salt++;
          const [wet, level] = [js.out[OUT.wet + i], js.out[OUT.waterLevel + i]];
          if (wet && level > 0 && js.state[S.lakeCover + i] === 0) seen.channel++;
          if (wet && level > 0 && js.state[S.lakeCover + i] > 0) seen.lake++;
          if (wet && level === 0) seen.sea++;
          if (!wet) seen.dry++;
          if (js.out[OUT.strand + i] > 0) seen[wet ? 'white' : 'strand']++;
        }
      }
      // The comparison means little unless every kind of ground took part.
      const { river, channel, strand, white, ...always } = seen;
      for (const [kind, n] of Object.entries(always)) expect(n, kind).toBeGreaterThan(50);
      expect(river + channel, 'rivers').toBeGreaterThan(50);
      if (spacing < 100) for (const n of [strand, white]) expect(n, 'bars and rapids').toBeGreaterThan(20);
    });
  }

  it('records rows identically, and touches nothing else but the spare column', () => {
    const { range } = randomness('record');
    for (let i = 0; i < js.f64.length; i++) js.f64[i] = range(-5000, 5000);
    wasm.f64.set(js.f64);
    for (const [from, count, row] of [[0, 131, 0], [3, 131, 1], [3, 131, 130], [0, 67, 7], [3, 35, 9], [3, 132, 60]]) {
      const before = wasm.grid.field.varHigh.slice();
      for (const k of [js, wasm]) k.record(from, count, row);
      const [a, b] = [row * GRID_WIDTH, row * GRID_WIDTH + count];
      expect(firstDifference(js.grid.surface.subarray(a, b), wasm.grid.surface.subarray(a, b))).toBeNull();
      for (const name of Object.keys(FIELD) as (keyof typeof FIELD)[]) expect(firstDifference(js.grid.field[name].subarray(a, b), wasm.grid.field[name].subarray(a, b)), name).toBeNull();
      const spill = Math.ceil(count / 4) * 4;
      expect(spill).toBeLessThanOrEqual(GRID_WIDTH);
      wasm.grid.field.varHigh.forEach((v, o) => {
        if (o < a || o >= a + spill) expect(v).toBe(before[o]);
      });
    }
  });
});
