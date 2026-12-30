/** Tileable 3D noise shaped like heaps of cloud: rounded bulges with creases between them.
 *  One channel, 64³ = 262 KB before mipmaps. */
import * as THREE from 'three';
import { mix32 } from '../../core/rng';

export const BILLOW_SIZE = 64;
/** Bulges across the texture. */
export const BILLOW_CELLS = 6;

/** 1 in the middle of a cell, falling to 0 at the creases. One point is strewn into every cell. */
function bulges(size: number, cells: number, seed: number): Float32Array {
  const point = new Float32Array(cells ** 3 * 3);
  for (let i = 0, h = seed; i < point.length; i++) {
    h = mix32(h ^ Math.imul(i + 1, 0x9e3779b1));
    point[i] = h / 4294967296;
  }
  const out = new Float32Array(size ** 3);
  // Around each point, only voxels within one cell can have it as their nearest.
  const near = new Float32Array(size ** 3).fill(1);
  const step = cells / size;
  for (let c = 0; c < cells ** 3; c++) {
    const at = [c % cells, Math.floor(c / cells) % cells, Math.floor(c / cells / cells)].map((v, k) => v + point[c * 3 + k]);
    const from = at.map((v) => Math.ceil((v - 1) / step));
    const to = at.map((v) => Math.floor((v + 1) / step));
    for (let z = from[2]; z <= to[2]; z++) {
      const dz = (z * step - at[2]) ** 2;
      const oz = ((z + size) % size) * size;
      for (let y = from[1]; y <= to[1]; y++) {
        const dy = dz + (y * step - at[1]) ** 2;
        if (dy >= 1) continue;
        const oy = (oz + ((y + size) % size)) * size;
        for (let x = from[0]; x <= to[0]; x++) {
          const d = dy + (x * step - at[0]) ** 2;
          const o = oy + ((x + size) % size);
          if (d < near[o]) near[o] = d;
        }
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = 1 - Math.sqrt(near[i]);
  return out;
}

/** Values around 0 with a spread of 0.3, cut off at ±1. */
export function billowField(size = BILLOW_SIZE, cells = BILLOW_CELLS): Float32Array {
  const a = bulges(size, cells, 41);
  const b = bulges(size, cells * 2, 67);
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < a.length; i++) {
    a[i] += 0.45 * b[i];
    sum += a[i];
    squares += a[i] * a[i];
  }
  const mean = sum / a.length;
  const gain = 0.3 / Math.sqrt(squares / a.length - mean * mean);
  return a.map((v) => Math.min(1, Math.max(-1, (v - mean) * gain)));
}

export function createBillowTexture(): THREE.Data3DTexture {
  const n = BILLOW_SIZE;
  const data = Uint8Array.from(billowField(), (v) => Math.round(127.5 + 127.5 * v));
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RedFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
