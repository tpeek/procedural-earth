/** CPU preview of tiles with simple hill shading, for tuning terrain without a browser.
 *  tsx scripts/view.ts <seed> <out.png> <lat> <lon> <kmAcross>[,<km>…] */
import { latLonToDir, enuBasis } from '../src/core/geo';
import { addScaled, normalize } from '../src/core/math';
import { buildAtlas } from '../src/world/atlas/buildAtlas';
import { makeWorld } from '../src/world/config';
import { shadeSurface } from '../src/world/surface';
import { Terrain } from '../src/world/terrain';
import { writePng } from './png';

const [seed, out, lat, lon, widths] = process.argv.slice(2);
const terrain = new Terrain(buildAtlas(makeWorld(seed)));
const c = latLonToDir((+lat * Math.PI) / 180, (+lon * Math.PI) / 180);
const { east, north } = enuBasis(c);
const list = widths.split(',').map(Number);
const S = 420;
const bare = process.argv.includes('--bare');
let slopeSum = 0;
let slopeMax = 0;
const rgb = new Uint8Array(S * list.length * S * 3);
const enc = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)) ** (1 / 2.2));
const t0 = performance.now();
list.forEach((km, w) => {
  const sp = (km * 1000) / S;
  const row = (y: number, x: number) => {
    const p = normalize(addScaled(addScaled(c, east, ((x - S / 2) * sp) / 6371000), north, ((S / 2 - y) * sp) / 6371000));
    return { ...terrain.evaluate(p[0], p[1], p[2], sp) };
  };
  let prev = Array.from({ length: S + 1 }, (_, x) => row(0, x));
  for (let y = 0; y < S; y++) {
    const next = Array.from({ length: S + 1 }, (_, x) => row(y + 1, x));
    for (let x = 0; x < S; x++) {
      const s = prev[x];
      const gx = (prev[x + 1].surface - s.surface) / sp;
      const gy = (s.surface - next[x].surface) / sp;
      const slope = Math.hypot(gx, gy);
      const boost = 1 + 2 * Math.min(1, sp / 4000);
      const n = Math.max(0, (0.55 * gx * boost - 0.45 * gy * boost + 0.7) / Math.hypot(gx * boost, gy * boost, 1));
      const col = shadeSurface(s, slope, sp);
      slopeSum += slope;
      slopeMax = Math.max(slopeMax, slope);
      let [r, g, b] = (bare ? [0.35, 0.35, 0.35] : [col.r, col.g, col.b]).map((v) => v * (0.25 + 1.5 * n) * 1.3);
      if (s.wet && !col.frozenSea) {
        const k = Math.exp((s.height - s.waterLevel) / 22);
        [r, g, b] = [0.01 + r * k * 0.25, 0.03 + g * k * 0.7, 0.08 + b * k * 0.8];
      }
      rgb.set([enc(r), enc(g), enc(b)], (y * S * list.length + w * S + x) * 3);
    }
    prev = next;
  }
  console.log(`${km} km: mean slope ${((Math.atan(slopeSum / S / S) * 180) / Math.PI).toFixed(1)}°, max ${((Math.atan(slopeMax) * 180) / Math.PI).toFixed(0)}°`);
  slopeSum = slopeMax = 0;
});
console.log(`${((performance.now() - t0) / (S * S * list.length) * 1000).toFixed(2)} µs/sample`);
writePng(out, S * list.length, S, rgb);
