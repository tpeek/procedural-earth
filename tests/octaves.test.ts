import { beforeAll, describe, expect, it } from 'vitest';
import { hashString, Rng } from '../src/core/rng';
import { AT, BATCH, DETAIL_OCTAVES, NODE_ROW, NODE_ROWS, S, STATE, WARP, WARP_OCTAVES } from '../src/world/layout';
import { JsKernel, makePlan, type Kernel } from '../src/world/octaves';
import { compileKernel, makeKernel, wasmBytes, WasmKernel } from '../src/world/kernel';
import { Terrain } from '../src/world/terrain';
import { buildTile } from '../src/world/tileBuilder';
import { smallAtlas } from './fixtures';

const RADIUS = 6_371_000;
const atlas = smallAtlas('meridian', 32);
const js = new JsKernel(atlas);
let wasm: Kernel;

/** Same bits, counting 0 and -0 as one: nothing downstream can tell them apart. */
function firstDifference(a: Float64Array, b: Float64Array): string | null {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) return `at ${i}: ${a[i]} and ${b[i]}`;
  return null;
}

/** The same random but plausible points in both kernels. */
function fill(seed: string): void {
  const rng = new Rng(hashString(seed));
  const rand = () => rng.next();
  const range = (lo: number, hi: number) => lo + (hi - lo) * rand();
  for (let i = 0; i < BATCH; i++) {
    const y = range(-1, 1);
    const t = range(0, Math.PI * 2);
    const c = Math.sqrt(1 - y * y);
    [c * Math.cos(t), y, c * Math.sin(t)].forEach((v, k) => (js.f64[k * BATCH + i] = v));
  }
  const set = (field: number, make: () => number) => {
    for (let i = 0; i < BATCH; i++) js.state[field + i] = make();
  };
  for (const f of [S.dx, S.dy, S.dz]) set(f, () => range(-0.01, 0.01));
  for (const f of [S.gx, S.gy, S.gz]) set(f, () => (rand() < 0.2 ? 0 : range(-0.3, 0.3)));
  set(S.h, () => range(-9000, 7000));
  set(S.m, () => range(0, 1.25));
  set(S.low, () => range(-1, 1));
  set(S.ah, () => range(5, 600));
  set(S.am, () => range(0, 1800));
  set(S.weight, () => range(0.3, 1));
  set(S.mid, () => range(-1, 1));
  set(S.high, () => range(-1, 1));
  set(S.cut, () => range(0, 1.4));
  set(S.vale, () => range(-1, 1));
  set(S.bold, () => range(0.16, 1));
  set(S.calm, () => range(0, 1));
  wasm.f64.set(js.f64);
}

beforeAll(() => {
  wasm = makeKernel(compileKernel(), atlas);
});

describe('octaves in WebAssembly', () => {
  it('are what this machine runs', () => {
    expect(WebAssembly.validate(wasmBytes())).toBe(true);
    expect(wasm).toBeInstanceOf(WasmKernel);
    expect(makeKernel(null, atlas).name).toBe('js');
  });

  for (const spacing of [19_546, 2443, 611, 305, 38.2, 4.77, 0.597]) {
    it(`match the reference to the last bit at ${spacing} m`, () => {
      for (const seed of ['meridian', 'second world', '7']) {
        const plan = makePlan(RADIUS, hashString(seed), spacing);
        for (const k of [js, wasm]) k.use(plan);
        fill(`${seed} ${spacing} warp`);
        for (const k of [js, wasm]) k.warp(BATCH, plan.warps);
        expect(firstDifference(js.f64, wasm.f64), 'warp').toBeNull();
        // Whole runs, and runs cut in two as sparse tiles do.
        for (const cut of [0, 1, 4, 8, DETAIL_OCTAVES + 1]) {
          fill(`${seed} ${spacing} ${cut}`);
          const middle = Math.min(cut, plan.steps);
          for (const k of [js, wasm]) {
            k.use(plan);
            k.octaves(0, BATCH, 0, middle);
            k.octaves(2, BATCH - 2, middle, plan.steps);
          }
          expect(firstDifference(js.f64, wasm.f64), `octaves cut at ${cut}`).toBeNull();
          expect(js.state.every(Number.isFinite)).toBe(true);
        }
      }
    });
  }

  it('interpolate the lattice identically, and leave its nodes untouched', () => {
    const rng = new Rng(5);
    const rand = () => rng.next();
    for (let i = AT.nodes; i < AT.size; i++) js.f64[i] = (rand() - 0.5) * 10 ** Math.floor(rand() * 8 - 3);
    wasm.f64.set(js.f64);
    for (const t of [0, 0.25, 0.5, 0.75]) {
      for (const gap of [0, 7, NODE_ROWS - 4]) {
        for (const k of [js, wasm]) k.interpolate(gap, t, BATCH / 4);
        expect(firstDifference(js.f64, wasm.f64)).toBeNull();
        if (t > 0) continue;
        for (let f = 0; f < STATE; f++)
          for (let c = 0; c < BATCH / 4; c++) expect(js.state[f * BATCH + c * 4]).toBe(js.f64[AT.nodes + ((gap + 1) * STATE + f) * NODE_ROW + c + 1]);
      }
    }
  });

  it('read only the memory they own', () => {
    expect(AT.columns % 2).toBe(0);
    expect(AT.nodes % 2).toBe(0);
    expect(AT.warp + (WARP_OCTAVES + 1) * WARP.size).toBeLessThanOrEqual(AT.columns);
    expect(AT.size * 8).toBeLessThanOrEqual(wasm.f64.buffer.byteLength);
  });
});

describe('tiles', () => {
  const FIELDS = ['position', 'morph', 'heights', 'index', 'color', 'data'] as const;

  it('come out byte for byte the same from either kernel', () => {
    const atlas = smallAtlas('meridian');
    const a = new Terrain(atlas);
    const b = new Terrain(atlas, makeKernel(compileKernel(), atlas));
    expect(b.kernel.name).toBe('wasm');
    // Dense and sparse levels, both mesh densities, and the small tiles of Low quality.
    for (const [texels, quads] of [[64, 32], [128, 32], [64, 64]]) {
      for (const level of [1, 5, 7, 9, 12, 17]) {
        const n = 2 ** level;
        for (const [face, u, v] of [[0, 0.31, 0.62], [3, 0.77, 0.18]]) {
          const key = { face, level, ix: Math.floor(u * n), iy: Math.floor(v * n) };
          const one = buildTile(a, key, { texels, quads });
          const two = buildTile(b, key, { texels, quads });
          for (const f of FIELDS) expect(Buffer.compare(Buffer.from(one[f].buffer), Buffer.from(two[f].buffer)), `${f} of ${texels}/${quads} at level ${level}`).toBe(0);
        }
      }
    }
  });
});
