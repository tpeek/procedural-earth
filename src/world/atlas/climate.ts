/** Prevailing winds carry moisture from the oceans across the relief. Deserts,
 *  rain shadows and wet windward coasts are consequences, not painted features. */
import { acos, asin, cos, exp, hypot, pow, sin } from '../../core/exact';
import { clamp, saturate, smoothstep } from '../../core/math';
import { subSeed } from '../../core/rng';
import type { WorldConfig } from '../config';
import { fbm } from '../noise';
import { CubeGrid } from './grid';

export interface Climate {
  /** Mean annual temperature at sea level, °C. */
  temperature: Float32Array;
  /** Annual precipitation, metres. */
  precipitation: Float32Array;
}

/** 1 at latitude `middle`, fading over `width` degrees to either side. */
function belt(a: number, middle: number, width: number): number {
  const t = (a - middle) / width;
  return exp(-t * t);
}

/** Zonal (u, + east) and meridional (v, + north) wind at a latitude in degrees. */
export function prevailingWind(latDeg: number): { u: number; v: number } {
  const a = Math.abs(latDeg);
  const hemi = latDeg >= 0 ? 1 : -1;
  const trades = -belt(a, 14, 12) - 0.35 * belt(a, 0, 9);
  const westerlies = 1.15 * belt(a, 47, 13);
  const polar = -0.65 * belt(a, 75, 10);
  const v = -0.42 * belt(a, 14, 11) + 0.32 * belt(a, 45, 13);
  return { u: trades + westerlies + polar, v: v * hemi };
}

/** Baseline chance of rain by latitude: wet doldrums, dry horse latitudes, wet storm tracks. */
function rainEfficiency(a: number): number {
  return (
    0.026 +
    0.085 * belt(a, 0, 10) +
    0.045 * belt(a, 50, 15) -
    0.0205 * belt(a, 24, 8)
  );
}

export function buildClimate(grid: CubeGrid, cfg: WorldConfig, elevation: Float32Array, ocean: Uint8Array): Climate {
  const half = new CubeGrid(grid.R / 2);
  const n = half.count;
  const seed = subSeed(cfg.seed, 'climate');
  const S = grid.R + 1;
  const HS = half.R + 1;

  const z = new Float32Array(n);
  const sea = new Float32Array(n);
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < HS; j++) {
      for (let i = 0; i < HS; i++) {
        const h = half.ids[f * HS * HS + j * HS + i];
        const c = grid.ids[f * S * S + 2 * j * S + 2 * i];
        z[h] = Math.max(0, elevation[c]);
        sea[h] = ocean[c];
      }
    }
  }
  const smoothSea = Float32Array.from(sea);
  half.smooth(smoothSea, 14);

  const temp = new Float32Array(n);
  const wind = new Float32Array(n * 3);
  const eff = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const x = half.pos[c * 3];
    const y = half.pos[c * 3 + 1];
    const zz = half.pos[c * 3 + 2];
    // Climatic belts meander with longitude instead of following parallels exactly.
    const lat = (asin(clamp(y, -1, 1)) * 180) / Math.PI + 7 * fbm(x, y, zz, 1.7, 3, 0.5, seed);
    const a = Math.abs(lat);
    const s = sin((Math.min(a, 90) * Math.PI) / 180);
    const continental = 1 - smoothSea[c];
    temp[c] =
      27.5 - 39 * pow(s, 2.5) - 11 * smoothstep(60, 86, a) - continental * 6 * smoothstep(38, 72, a) +
      continental * 2.5 * (1 - smoothstep(20, 36, a)) +
      3 * fbm(x, y, zz, 3.1, 3, 0.5, seed ^ 0x33) + cfg.temperatureOffset;
    const w = prevailingWind(lat);
    const h = hypot(x, zz) || 1e-9;
    const ex = zz / h;
    const ez = -x / h;
    const nx = -y * (x / h);
    const ny = h;
    const nz = -y * (zz / h);
    const turn = 0.8 * fbm(x, y, zz, 2.6, 3, 0.5, seed ^ 0x55);
    const u = w.u * cos(turn) - w.v * sin(turn);
    const v = w.u * sin(turn) + w.v * cos(turn);
    wind[c * 3] = ex * u + nx * v;
    wind[c * 3 + 1] = ny * v;
    wind[c * 3 + 2] = ez * u + nz * v;
    eff[c] = rainEfficiency(a);
  }

  // Precompute the upwind stencil and the orographic lift of each vertex.
  const up1 = new Int32Array(n);
  const up2 = new Int32Array(n);
  const upw = new Float32Array(n);
  const lift = new Float32Array(n);
  const carry = new Float32Array(n);
  const grad = new Float32Array(n * 3);
  half.gradient(z, grad);
  for (let c = 0; c < n; c++) {
    const wx = wind[c * 3];
    const wy = wind[c * 3 + 1];
    const wz = wind[c * 3 + 2];
    const wl = hypot(wx, wy, wz) || 1e-9;
    let a1 = -2;
    let a2 = -2;
    let i1 = c;
    let i2 = c;
    for (let k = 0; k < 8; k++) {
      const b = half.nbr[c * 8 + k];
      if (b < 0) break;
      const dx = half.pos[c * 3] - half.pos[b * 3];
      const dy = half.pos[c * 3 + 1] - half.pos[b * 3 + 1];
      const dz = half.pos[c * 3 + 2] - half.pos[b * 3 + 2];
      const al = (dx * wx + dy * wy + dz * wz) / (hypot(dx, dy, dz) * wl);
      if (al > a1) {
        a2 = a1;
        i2 = i1;
        a1 = al;
        i1 = b;
      } else if (al > a2) {
        a2 = al;
        i2 = b;
      }
    }
    const t1 = acos(clamp(a1, -1, 1));
    const t2 = acos(clamp(a2, -1, 1));
    up1[c] = i1;
    up2[c] = i2;
    upw[c] = t1 + t2 > 1e-6 ? t2 / (t1 + t2) : 1;
    // Rise in metres per kilometre of travel.
    lift[c] = ((grad[c * 3] * wx + grad[c * 3 + 1] * wy + grad[c * 3 + 2] * wz) / cfg.radius) * 1000;
    carry[c] = smoothstep(0.02, 0.5, wl);
  }

  let q = new Float32Array(n);
  let q2 = new Float32Array(n);
  const rain = new Float32Array(n);
  const qsat = new Float32Array(n);
  const thin = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    qsat[c] = exp(0.058 * (Math.max(-30, temp[c]) - 27)) * cfg.moistureScale;
    q[c] = sea[c] ? qsat[c] * 0.8 : 0.2 * qsat[c];
    // High air holds less water.
    thin[c] = exp(-z[c] / 3400);
  }
  const passes = 170;
  for (let p = 0; p < passes; p++) {
    for (let c = 0; c < n; c++) {
      let m = q[up1[c]] * upw[c] + q[up2[c]] * (1 - upw[c]);
      m = q[c] + (m - q[c]) * (0.35 + 0.6 * carry[c]);
      const cap = qsat[c] * thin[c];
      const e = eff[c] + 0.045 * Math.max(0, lift[c]) - 0.012 * Math.max(0, -lift[c]);
      let r = m * Math.max(0.003, e);
      if (m - r > cap) r = m - cap;
      m -= r;
      if (sea[c]) m += (qsat[c] - m) * 0.14;
      else m += r * 0.66;
      q2[c] = m;
      rain[c] = r;
    }
    const t = q;
    q = q2;
    q2 = t;
    // Storms and eddies mix air sideways across the mean flow.
    if (p % 3 === 2) half.smooth(q, 1, 0.55);
  }
  half.smooth(rain, 3, 0.6);

  // Bilinear lift back to the full grid; shared vertices receive identical values.
  const temperature = new Float32Array(grid.count);
  const precipitation = new Float32Array(grid.count);
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const i0 = i >> 1;
        const j0 = j >> 1;
        const i1 = Math.min(HS - 1, i0 + (i & 1));
        const j1 = Math.min(HS - 1, j0 + (j & 1));
        const o = f * HS * HS;
        const a = half.ids[o + j0 * HS + i0];
        const b = half.ids[o + j0 * HS + i1];
        const c = half.ids[o + j1 * HS + i0];
        const d = half.ids[o + j1 * HS + i1];
        const id = grid.ids[f * S * S + j * S + i];
        temperature[id] = (temp[a] + temp[b] + temp[c] + temp[d]) / 4;
        precipitation[id] = (rain[a] + rain[b] + rain[c] + rain[d]) / 4;
      }
    }
  }
  // Scale so the global land mean sits near Earth's 0.75 m/yr, with a wet tail.
  let sum = 0;
  let cnt = 0;
  for (let c = 0; c < grid.count; c++) {
    if (!ocean[c]) {
      sum += precipitation[c];
      cnt++;
    }
  }
  const k = (0.78 * cfg.moistureScale) / (sum / Math.max(1, cnt) + 1e-9);
  for (let c = 0; c < grid.count; c++) precipitation[c] = Math.min(5, precipitation[c] * k);
  return { temperature, precipitation };
}

/** What the air takes from open water, metres a year. */
export const evaporation = (tempC: number): number => (0.22 + 0.052 * Math.max(0, tempC + 2)) * 1.35;

/** Moisture available to plants: rain as a share of evaporation, 0 desert … 1 saturated. */
export function humidityIndex(precip: number, tempC: number): number {
  return saturate(precip / evaporation(tempC));
}
