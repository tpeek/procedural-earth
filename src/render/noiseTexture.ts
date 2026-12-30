/** Tileable 3D noise used by the terrain, water and cloud shaders for detail finer
 *  than any tile. R holds the value, GBA its gradient; 48³ × 4 bytes = 442 KB. */
import * as THREE from 'three';
import { mix32 } from '../core/rng';

export const NOISE_SIZE = 48;
/** Lattice cells across the texture for the base octave. */
export const NOISE_CELLS = 6;

/** Metres after which the place of a tile in the noise starts over: one for wavelengths up to 16 m,
 *  whose digits would not last for the other. */
export const FINE_PERIOD = NOISE_CELLS * 16;
export const DETAIL_PERIOD = NOISE_CELLS * 65536;

/** The wavelength in metres closest to lambda that fits, as GLSL. Patterns read relative to a tile only
 *  join with those of the next tile where whole waves fit into the period. Powers of two always do. */
export const fit = (lambda: number): string => {
  const period = (lambda <= 16 ? FINE_PERIOD : DETAIL_PERIOD) / NOISE_CELLS;
  return (period / Math.round(period / lambda)).toFixed(9);
};

export const TILE_NOISE_GLSL = /* glsl */ `
uniform vec3 uDetailOrigin;
uniform vec3 uDetailFine;
/** Where to read the noise for a place on this tile at a wavelength in metres, which has to fit(). */
vec3 noiseSpot(vec3 local, float lambda) {
  return ((lambda <= 16.0 ? uDetailFine : uDetailOrigin) + local) / (lambda * ${NOISE_CELLS.toFixed(1)});
}
`;

function periodicNoise(size: number, cells: number, seed: number): Float32Array {
  const grad = new Float32Array(cells ** 3 * 3);
  for (let i = 0; i < cells ** 3; i++) {
    const a = mix32(seed ^ Math.imul(i + 1, 0x9e3779b1));
    const b = mix32(a ^ 0x5bd1e995);
    const y = (a / 4294967296) * 2 - 1;
    const r = Math.sqrt(1 - y * y);
    const t = (b / 4294967296) * Math.PI * 2;
    grad[i * 3] = r * Math.cos(t);
    grad[i * 3 + 1] = y;
    grad[i * 3 + 2] = r * Math.sin(t);
  }
  const out = new Float32Array(size ** 3);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  let o = 0;
  for (let k = 0; k < size; k++) {
    const z = (k / size) * cells;
    for (let j = 0; j < size; j++) {
      const y = (j / size) * cells;
      for (let i = 0; i < size; i++) {
        const x = (i / size) * cells;
        const xi = Math.floor(x);
        const yi = Math.floor(y);
        const zi = Math.floor(z);
        let v = 0;
        for (let c = 0; c < 8; c++) {
          const cx = xi + (c & 1);
          const cy = yi + ((c >> 1) & 1);
          const cz = zi + (c >> 2);
          const g = ((cz % cells) * cells + (cy % cells)) * cells + (cx % cells);
          const dx = x - cx;
          const dy = y - cy;
          const dz = z - cz;
          v += fade(1 - Math.abs(dx)) * fade(1 - Math.abs(dy)) * fade(1 - Math.abs(dz)) *
            (grad[g * 3] * dx + grad[g * 3 + 1] * dy + grad[g * 3 + 2] * dz);
        }
        out[o++] = v;
      }
    }
  }
  return out;
}

export function createNoiseTexture(): THREE.Data3DTexture {
  const n = NOISE_SIZE;
  const a = periodicNoise(n, NOISE_CELLS, 11);
  const b = periodicNoise(n, NOISE_CELLS * 2, 23);
  const v = new Float32Array(n ** 3);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < v.length; i++) {
    v[i] = a[i] + 0.5 * b[i];
    lo = Math.min(lo, v[i]);
    hi = Math.max(hi, v[i]);
  }
  const s = 1 / Math.max(-lo, hi);
  const data = new Uint8Array(n ** 3 * 4);
  const at = (x: number, y: number, z: number) => v[((z + n) % n) * n * n + ((y + n) % n) * n + ((x + n) % n)] * s;
  const enc = (x: number) => Math.round(255 * Math.min(1, Math.max(0, x * 0.5 + 0.5)));
  // Gradient per lattice cell, scaled to use the 8-bit range.
  const g = (n / NOISE_CELLS / 2) * 0.32;
  let o = 0;
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        data[o++] = enc(at(x, y, z));
        data[o++] = enc((at(x + 1, y, z) - at(x - 1, y, z)) * g);
        data[o++] = enc((at(x, y + 1, z) - at(x, y - 1, z)) * g);
        data[o++] = enc((at(x, y, z + 1) - at(x, y, z - 1)) * g);
      }
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
