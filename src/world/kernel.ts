/** Picks what does a tile's heavy arithmetic: WebAssembly where the browser has vector
 *  instructions, the TypeScript reference elsewhere. Both give the same planet.
 *
 *  The module is assembled here while the planet is generated. That costs some 20 ms and keeps
 *  the port readable, its constants shared, and the build free of another compiler. */
import { assemble } from '../core/wasm';
import { cubic } from '../core/math';
import type { Atlas } from './atlas/format';
import { AtlasMemory } from './atlasMemory';
import { buildCharacter, buildLand, buildRecord, buildSurvey } from './groundWasm';
import { AT, ATLAS_START, DUNE, MEANDER, NODE_ROW, STATE, STEP, WARP } from './layout';
import { buildShrink } from './mipmapsWasm';
import { JsKernel, Kernel } from './octaves';
import { buildInterpolate, buildOctaves, buildWarp } from './octavesWasm';
import { GRID_WIDTH, mipLevels, type PaintJob } from './texels';
import { buildPaint, writeJob } from './texelsWasm';

interface Exports {
  warp(pointsEnd: number, warpEnd: number): void;
  survey(pointsEnd: number): void;
  character(pointsEnd: number): void;
  octaves(pointsStart: number, pointsEnd: number, planStart: number, planEnd: number): void;
  interpolate(rowStart: number, cellsEnd: number, v0: number, v1: number, v2: number, v3: number): void;
  land(pointsStart: number, pointsEnd: number, dunesEnd: number, meandersEnd: number): void;
  record(pointsStart: number, bytes: number, sample: number): void;
  paint(width: number): void;
  shrink(start: number, width: number): void;
}

const PAGE = 65536;
const pages = (bytes: number) => Math.ceil(bytes / PAGE);

export function wasmBytes(): Uint8Array<ArrayBuffer> {
  const steps = [buildWarp(), buildSurvey(), buildCharacter(), buildOctaves(), buildInterpolate(), buildLand(), buildRecord(), buildPaint(), buildShrink()];
  // Each world brings memory of its own size; this is what all of them have.
  return assemble(steps, pages(ATLAS_START));
}

export class WasmKernel extends Kernel {
  readonly name = 'wasm';
  private readonly run: Exports;

  constructor(module: WebAssembly.Module, atlas: Atlas) {
    const memory = new WebAssembly.Memory({ initial: pages(AtlasMemory.end(atlas)) });
    super(memory.buffer, atlas);
    this.run = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports;
  }

  // Counts are rounded up to whole pairs; the spare lane works on whatever is there.
  warp(count: number, octaves: number): void {
    this.run.warp(count * 8, (AT.warp + octaves * WARP.size) * 8);
  }

  survey(count: number): void {
    this.run.survey(count * 8);
  }

  character(count: number): void {
    this.run.character(count * 8);
  }

  octaves(from: number, to: number, first: number, end: number): void {
    this.run.octaves(from * 8, to * 8, (AT.plan + first * STEP.size) * 8, (AT.plan + end * STEP.size) * 8);
  }

  interpolate(gap: number, t: number, cells: number): void {
    const [v0, v1, v2, v3] = cubic(t);
    this.run.interpolate((AT.nodes + gap * STATE * NODE_ROW) * 8, cells * 8, v0, v1, v2, v3);
  }

  land(from: number, to: number, dunes: number, meanders: number): void {
    this.run.land(from * 8, to * 8, (AT.dunes + dunes * DUNE.size) * 8, (AT.meanders + meanders * MEANDER.size) * 8);
  }

  record(from: number, count: number, row: number): void {
    this.run.record(from * 8, count * 8, row * GRID_WIDTH);
  }

  paint(job: PaintJob): void {
    writeJob(this.grid, job);
    this.run.paint(job.width);
  }

  shrink(width: number): void {
    for (const level of mipLevels(width)) if (level.width > 1) this.run.shrink(level.start, level.width);
  }
}

/** Null where the browser has no vector instructions, such as Safari before 16.4. Compile
 *  once and hand the module to every worker, so that they need not each assemble it. */
export function compileKernel(): WebAssembly.Module | null {
  try {
    return new WebAssembly.Module(wasmBytes());
  } catch {
    return null;
  }
}

/** The port, or the reference, which gives the same numbers in more than twice the time. */
export const makeKernel = (module: WebAssembly.Module | null, atlas: Atlas): Kernel => (module ? new WasmKernel(module, atlas) : new JsKernel(atlas));
