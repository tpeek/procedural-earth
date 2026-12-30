/** Renders diagnostic maps of the macro world: `npm run maps -- [seed] [outDir]`. */
import { mkdirSync } from 'node:fs';
import { latLonToDir } from '../src/core/geo';
import { dirToFace } from '../src/core/cubeSphere';
import { buildAtlas } from '../src/world/atlas/buildAtlas';
import { KNOT, CH, CHANNELS, NO_LAKE, RIVER_STRIDE } from '../src/world/atlas/format';
import { makeWorld } from '../src/world/config';
import { writePng } from './png';

const seed = process.argv[2] ?? 'meridian';
const out = process.argv[3] ?? 'artifacts/maps';
mkdirSync(out, { recursive: true });
let last = performance.now();
const t0 = last;
const atlas = buildAtlas(makeWorld(seed), (f, s) => {
  const now = performance.now();
  console.log(`${(now - last).toFixed(0).padStart(6)} ms  → ${(f * 100).toFixed(0)}% ${s}`);
  last = now;
});
console.log(`total ${(performance.now() - t0).toFixed(0)} ms, land ${(atlas.landFraction * 100).toFixed(1)}%, volcanoes ${atlas.volcanoes.length / 6}, pois ${atlas.pois.length}, reaches ${atlas.rivers.length / RIVER_STRIDE}`);

{
  // Area shares by climate, land only (atlas vertices are close to equal-area).
  const bins = { ice: 0, desert: 0, steppe: 0, grass: 0, forest: 0, rainforest: 0 };
  let land = 0;
  let hi = 0;
  for (let o = 0; o < atlas.fields.length; o += CHANNELS) {
    const e = atlas.fields[o + CH.elevation];
    if (e < 0) continue;
    land++;
    if (e > 2000) hi++;
    const p = atlas.fields[o + CH.precipitation];
    const t = atlas.fields[o + CH.temperature] - 0.006 * e;
    if (t < -7) bins.ice++;
    else if (p < 0.2) bins.desert++;
    else if (p < 0.45) bins.steppe++;
    else if (p < 0.8) bins.grass++;
    else if (p < 1.8) bins.forest++;
    else bins.rainforest++;
  }
  console.log(Object.entries(bins).map(([k, v]) => `${k} ${((100 * v) / land).toFixed(0)}%`).join('  '), ` above 2 km ${((100 * hi) / land).toFixed(0)}%`);
}

const W = 1200;
const H = 600;
const P = atlas.R + 3;
const relief = new Uint8Array(W * H * 3);
const climate = new Uint8Array(W * H * 3);
const fc = { face: 0, s: 0, t: 0 };
const ramp = (stops: [number, number, number, number][], v: number) => {
  let i = 0;
  while (i < stops.length - 2 && v > stops[i + 1][0]) i++;
  const [a, ...ca] = stops[i];
  const [b, ...cb] = stops[i + 1];
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return ca.map((x, k) => x + (cb[k] - x) * t);
};
const hyps: [number, number, number, number][] = [
  [-7500, 4, 10, 40], [-4500, 12, 34, 84], [-2000, 24, 66, 120], [-200, 60, 130, 165], [-1, 130, 195, 205],
  [0, 70, 105, 60], [400, 120, 135, 75], [1200, 165, 145, 95], [2600, 130, 100, 75], [4500, 200, 195, 190], [6500, 255, 255, 255],
];
/** Index of the vertex nearest to a direction. */
const vertexAt = (x: number, y: number, z: number) => {
  dirToFace(x, y, z, fc);
  return fc.face * P * P + (Math.round((fc.t * 0.5 + 0.5) * atlas.R) + 1) * P + Math.round((fc.s * 0.5 + 0.5) * atlas.R) + 1;
};
const wet = new Set<number>();
for (let q = 0; q < atlas.rivers.length; q += KNOT.size) wet.add(vertexAt(atlas.rivers[q], atlas.rivers[q + 1], atlas.rivers[q + 2]));
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = latLonToDir((0.5 - (y + 0.5) / H) * Math.PI, ((x + 0.5) / W - 0.5) * 2 * Math.PI);
    const o = vertexAt(d[0], d[1], d[2]);
    const q = o * CHANNELS;
    const e = atlas.fields[q + CH.elevation];
    let c = ramp(hyps, e);
    const shade = 1 - 14 * (atlas.fields[q + CH.gradX] * d[2] - atlas.fields[q + CH.gradZ] * d[0] - atlas.fields[q + CH.gradY]);
    c = c.map((v) => v * Math.max(0.35, Math.min(1.5, shade)));
    if (atlas.lake[o] !== NO_LAKE && atlas.lake[o] > e) c = [70, 150, 235];
    else if (wet.has(o)) c = [40, 90, 220];
    const k = (y * W + x) * 3;
    relief.set(c.map((v) => Math.max(0, Math.min(255, v))), k);
    const p = atlas.fields[q + CH.precipitation];
    const t = atlas.fields[q + CH.temperature] - 0.006 * Math.max(0, e);
    const cl = e < 0 ? [18, 30, 60] : t < -6 ? [240, 245, 250] : ramp([[0, 225, 195, 140], [0.25, 200, 180, 110], [0.6, 140, 150, 80], [1.2, 60, 110, 50], [2.5, 15, 70, 35]], p);
    climate.set(cl.map((v) => Math.round(v)), k);
  }
}
writePng(`${out}/${seed}-relief.png`, W, H, relief);
writePng(`${out}/${seed}-climate.png`, W, H, climate);
