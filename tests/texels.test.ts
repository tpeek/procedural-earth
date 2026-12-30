import { beforeAll, describe, expect, it } from 'vitest';
import { FACES, faceToDir } from '../src/core/cubeSphere';
import { hashString, Rng } from '../src/core/rng';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { GRID_START } from '../src/world/layout';
import { JsKernel, type Kernel } from '../src/world/octaves';
import { FIELD, GRID, GRID_WIDTH, type PaintJob } from '../src/world/texels';
import { smallAtlas } from './fixtures';

const RADIUS = 6_371_000;
const atlas = smallAtlas('meridian', 32);
const js = new JsKernel(atlas);
let wasm: Kernel;
type Field = keyof typeof FIELD;
const NAMES = Object.keys(FIELD) as Field[];

/** A square of random ground in both kernels. It is wilder than any real tile: neighbouring
 *  samples share nothing, and values sit on thresholds far more often than by chance.
 *  @param relief height differences, in units of the spacing */
function scatter(seed: string, { face, spacing, width }: PaintJob, relief: number): void {
  const rng = new Rng(hashString(seed));
  const range = (lo: number, hi: number) => lo + (hi - lo) * rng.next();
  const pick = (...list: number[]) => list[Math.floor(rng.next() * list.length)];
  /** Nothing, everything, or something between. */
  const share = (none: number) => (rng.next() < none ? 0 : rng.next() < 0.15 ? 1 : rng.next() < 0.1 ? range(0.98, 1) : rng.next());
  const step = (2 * spacing) / (RADIUS * Math.PI / 2);
  const [a, b] = [range(-0.9, 0.9 - 130 * Math.min(step, 0.01)), range(-0.9, 0.9 - 130 * Math.min(step, 0.01))];
  const g = js.grid;
  const make: Record<Field, () => number> = {
    height: () => 0, wet: () => (rng.next() < 0.35 ? 1 : 0),
    waterLevel: () => pick(0, 0, 0, range(0.009, 0.011), 0.5, 0.75, 1, range(0, 1.2), range(1, 3000)),
    temperature: () => pick(range(-45, 35), range(-15, 12), range(-13, -10), 8, 26),
    precipitation: () => pick(0, range(0, 0.4), range(0, 1.5), range(0, 5)),
    mountain: () => pick(0, range(0, 1.25), range(0, 0.6)),
    riparian: () => share(0.4), riverCover: () => share(0.6), lava: () => share(0.6), dunes: () => share(0.6), salt: () => share(0.6),
    strand: () => share(0.6),
    vale: () => range(-1.6, 1.6), varLow: () => pick(range(-1, 1), range(-0.6, 0)),
    varMid: () => pick(range(-1, 1), -0.45, -0.8, 0.1), varHigh: () => range(-1, 1),
  };
  for (let j = 0; j < width + 2; j++) {
    for (let i = 0; i < width + 2; i++) {
      const o = j * GRID_WIDTH + i;
      // Off the lattice a little, or terms that cancel on a regular one would go untested.
      const near = (k: number) => (k + range(-0.2, 0.2)) * Math.min(step, 0.01);
      [g.x[o], g.y[o], g.z[o]] = faceToDir(face, a + near(i), b + near(j));
      for (const n of NAMES) g.field[n][o] = make[n]();
      g.field.height[o] = g.field.waterLevel[o] + pick(0, range(-3, 12), range(-60, 60), range(-12_000, 9000));
      g.surface[o] = pick(0, range(0, 5500)) * (relief ? 0 : 1) + relief * spacing * range(-1, 1);
    }
  }
  copy();
}
const copy = () => new Uint8Array(wasm.f64.buffer, GRID_START, GRID.job).set(new Uint8Array(js.f64.buffer, GRID_START, GRID.job));

const results = (k: Kernel, { width }: PaintJob) => ({ color: k.grid.color.slice(0, width * width * 4), data: k.grid.data.slice(0, width * width * 4) });
function firstDifference(job: PaintJob): string | null {
  const [a, b] = [js, wasm].map((k) => results(k, job));
  for (const f of ['color', 'data'] as const)
    for (let i = 0; i < a[f].length; i++) if (a[f][i] !== b[f][i]) return `${f} ${i % 4} of texel ${i >> 2}: ${a[f][i]} and ${b[f][i]}`;
  return null;
}

beforeAll(() => {
  wasm = makeKernel(compileKernel(), atlas);
  expect(wasm.name).toBe('wasm');
});

describe('texels in WebAssembly', () => {
  // On both sides of every spacing at which the reference changes what it does.
  for (const spacing of [19_546, 7000, 2501, 2443, 1222, 611, 501, 470, 401, 305, 153, 38.2, 4.77, 0.597]) {
    it(`match the reference to the last bit at ${spacing} m`, () => {
      for (const width of [129, 65]) {
        // Flat ground, then slopes from far too small to matter to far too steep to store.
        for (const [n, relief] of [0, 1e-9, 1e-6, 1e-3, 0.15, 0.6, 3, 1e6].entries()) {
          const job = { face: n % FACES.length, radius: RADIUS, spacing, width };
          scatter(`${spacing} ${width} ${relief}`, job, relief);
          for (const k of [js, wasm]) k.paint(job);
          expect(firstDifference(job), `${width} texels, relief ${relief}`).toBeNull();
        }
      }
    });
  }

  it('are tested on ground where everything matters', () => {
    const job = { face: 2, radius: RADIUS, spacing: 38.2, width: 129 };
    const changed = (edit: () => void) => {
      scatter('sensitivity', job, 0.3);
      js.paint(job);
      const before = results(js, job);
      edit();
      js.paint(job);
      const after = results(js, job);
      return [before.color.some((v, i) => v !== after.color[i]), before.data.some((v, i) => v !== after.data[i])];
    };
    for (const n of NAMES) expect(changed(() => js.grid.field[n].fill(0)).some(Boolean), n).toBe(true);
    expect(changed(() => js.grid.surface.fill(0))).toEqual([true, true]);
    expect(changed(() => {})).toEqual([false, false]);
    // Slopes of every kind of half float: denormal, ordinary, and too large to hold.
    const kinds = [1e-6, 0.3, 1e6].map((relief) => {
      scatter('halves', job, relief);
      js.paint(job);
      return js.grid.data.slice(0, 129 * 129 * 4).filter((_, i) => i % 4 < 2).map((v) => v & 0x7fff);
    });
    expect(kinds[0].some((v) => v > 0 && v < 0x400)).toBe(true);
    expect(kinds[1].some((v) => v > 0x400 && v < 0x7bff)).toBe(true);
    expect(kinds[2].some((v) => v === 0x7bff)).toBe(true);
  });

  it('leave the samples and lookup table as they were', () => {
    const job = { face: 5, radius: RADIUS, spacing: 305, width: 129 };
    scatter('untouched', job, 0.3);
    wasm.paint(job);
    const inputs = (k: Kernel) => Buffer.from(k.f64.buffer, GRID_START, GRID.job);
    expect(Buffer.compare(inputs(js), inputs(wasm))).toBe(0);
    expect(Buffer.compare(Buffer.from(js.grid.srgb), Buffer.from(wasm.grid.srgb))).toBe(0);
    expect(GRID_START + GRID.bytes).toBeLessThanOrEqual(wasm.f64.buffer.byteLength);
  });
});
