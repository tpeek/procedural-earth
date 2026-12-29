import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashString, Rng } from '../src/core/rng';
import { SharedTileGeometry, TileSlot } from '../src/terrain/tileSlot';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { JsKernel, type Kernel } from '../src/world/octaves';
import { Terrain } from '../src/world/terrain';
import { fromHalf, mipLevels, mipSize, toHalf } from '../src/world/texels';
import { buildTile } from '../src/world/tileBuilder';
import { smallAtlas } from './fixtures';

const atlas = smallAtlas('meridian', 32);
const js = new JsKernel(atlas);
let wasm: Kernel;
beforeAll(() => {
  wasm = makeKernel(compileKernel(), atlas);
  expect(wasm.name).toBe('wasm');
});

/** Fills the first level of both textures and lets a kernel make the others. */
function shrink(kernel: Kernel, width: number, color: (i: number) => number, data: (i: number) => number) {
  const { grid } = kernel;
  // Whatever an earlier, larger tile left behind must not matter.
  grid.color.fill(77);
  grid.data.fill(0x7bff);
  for (let i = 0; i < width * width * 4; i++) {
    grid.color[i] = color(i);
    grid.data[i] = data(i);
  }
  kernel.shrink(width);
  return { color: grid.color.slice(0, mipSize(width)), data: grid.data.slice(0, mipSize(width)) };
}

describe('mipmap levels', () => {
  it('halve down to a single texel, one after another', () => {
    expect(mipLevels(129).map((l) => l.width)).toEqual([129, 64, 32, 16, 8, 4, 2, 1]);
    expect(mipLevels(65).map((l) => l.width)).toEqual([65, 32, 16, 8, 4, 2, 1]);
    let end = 0;
    for (const { start, width } of mipLevels(129)) {
      expect(start).toBe(end);
      end += width * width * 4;
    }
    expect(mipSize(129)).toBe(end);
  });

  it('match the reference to the last bit', () => {
    const rng = new Rng(hashString('mipmaps'));
    const finite = () => {
      const h = Math.floor(rng.next() * 65536);
      return (h & 0x7c00) === 0x7c00 ? h ^ 0x4000 : h;
    };
    // Any bits at all, then slopes as they are, then numbers that vanish or cancel.
    const kinds = [finite, () => toHalf(rng.next() * 3 - 1.5), () => [0, 0x8000, 1, 0x8001, 0x3ff, 0x400, 0x7bff, 0xfbff][Math.floor(rng.next() * 8)], () => 0x8000];
    for (const width of [129, 65, 33, 32, 9]) {
      for (const [n, data] of kinds.entries()) {
        const colors = Uint8Array.from({ length: width * width * 4 }, () => (n === 1 ? 90 + rng.next() * 30 : rng.next() * 256));
        const halves = Uint16Array.from({ length: width * width * 4 }, data);
        const [a, b] = [js, wasm].map((k) => shrink(k, width, (i) => colors[i], (i) => halves[i]));
        for (const f of ['color', 'data'] as const) expect(a[f].findIndex((v, i) => v !== b[f][i]), `${f}, ${width} texels, kind ${n}`).toBe(-1);
      }
    }
  });

  it('are averages by area, also where the width is odd', () => {
    const rng = new Rng(hashString('area'));
    for (const width of [65, 32]) {
      const { color, data } = shrink(js, width, () => rng.next() * 256, () => toHalf(20 * rng.next() - 6));
      const levels = mipLevels(width);
      for (let n = 1; n < levels.length; n++) {
        const [a, b] = [levels[n - 1], levels[n]];
        const size = a.width / b.width;
        /** How much of source texel `x` lies in new texel `i`. */
        const share = (i: number, x: number) => Math.max(0, Math.min((i + 1) * size, x + 1) - Math.max(i * size, x)) / size;
        const mean = (o: number, read: (o: number) => number) => {
          const [i, j, k] = [(o >> 2) % b.width, Math.floor((o >> 2) / b.width), o & 3];
          let sum = 0;
          for (let y = Math.floor(j * size); y < Math.min(a.width, (j + 1) * size); y++) {
            for (let x = Math.floor(i * size); x < Math.min(a.width, (i + 1) * size); x++) {
              sum += share(j, y) * share(i, x) * read(a.start + (y * a.width + x) * 4 + k);
            }
          }
          return sum;
        };
        for (let o = 0; o < b.width * b.width * 4; o++) {
          expect(Math.abs(fromHalf(data[b.start + o]) - mean(o, (p) => fromHalf(data[p])))).toBeLessThan(0.005);
          const color3 = o % 4 === 3 ? mean(o, (p) => color[p]) : Math.sqrt(mean(o, (p) => color[p] ** 2));
          expect(Math.abs(color[b.start + o] - color3)).toBeLessThan(0.51);
        }
      }
    }
  });

  it('keep plain ground as it is', () => {
    for (let h = 0; h < 0x7c00; h += 1) {
      const bits = h & 1 ? h | 0x8000 : h;
      const { color, data } = shrink(wasm, 3, () => h & 255, () => bits);
      expect(color[3 * 3 * 4] + color[3 * 3 * 4 + 3]).toBe(2 * (h & 255));
      expect(data[3 * 3 * 4]).toBe(bits);
    }
  });

  it('come with every tile and reach its textures', () => {
    const options = { texels: 32, quads: 8 };
    const terrain = new Terrain(smallAtlas('test-world'));
    const slot = new TileSlot(new SharedTileGeometry(options), new THREE.Material(), 1);
    for (const ix of [2, 3]) {
      const tile = buildTile(terrain, { face: 1, level: 3, ix, iy: 5 }, options);
      slot.fill(tile);
      for (const [texture, all] of [[slot.color, tile.color], [slot.data, tile.data]] as const) {
        // Otherwise the graphics card makes them again.
        expect(texture.generateMipmaps).toBe(false);
        expect(texture.mipmaps!.map((m) => (m as { width: number }).width)).toEqual([33, 16, 8, 4, 2, 1]);
        let next = 0;
        for (const { data, width } of texture.mipmaps as { data: Uint8Array | Uint16Array; width: number }[]) {
          expect(data.length).toBe(width * width * 4);
          expect(data.buffer).toBe(all.buffer);
          expect(data.byteOffset).toBe(next);
          next += data.byteLength;
        }
        expect(next).toBe(all.byteLength);
      }
      // The last texel is the mean of the whole tile.
      const mean = (k: number) => {
        let sum = 0;
        for (let i = k; i < 33 * 33 * 4; i += 4) sum += fromHalf(tile.data[i]);
        return sum / 33 / 33;
      };
      for (let k = 0; k < 4; k++) expect(fromHalf(tile.data[tile.data.length - 4 + k])).toBeCloseTo(mean(k), Math.abs(mean(k)) > 100 ? -1 : 1);
    }
  });
});
