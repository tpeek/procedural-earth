import { enuBasis, latLonToDir } from '../src/core/geo';
import { addScaled, normalize } from '../src/core/math';
import type { Terrain } from '../src/world/terrain';

const DEG = Math.PI / 180;
/** Samples across a site, 300 m apart, and nodes across it, 1.2 km apart. */
const P = 240;
const Q = P / 4;
const REACH = 14;

/** How strongly the valleys within 4 to 16 km point at one spot, at the worst spots of a site:
 *  1 for a perfect flower, around 0 where valleys run any which way. */
export function flower(terrain: Terrain, lat: number, lon: number): number {
  const c = latLonToDir(lat * DEG, lon * DEG);
  const { east, north } = enuBasis(c);
  const vale = new Float64Array(P * P);
  for (let y = 0; y < P; y++) {
    for (let x = 0; x < P; x++) {
      const [dx, dy] = [((x - P / 2) * 300) / terrain.radius, ((P / 2 - y) * 300) / terrain.radius];
      vale[y * P + x] = terrain.evaluate(...normalize(addScaled(addScaled(c, east, dx), north, dy)), 300).vale;
    }
  }
  // The direction valleys take around each node, as an angle counted twice, so that opposite
  // slopes of a valley agree. It is shorter where directions are mixed.
  const along = new Float64Array(Q * Q * 2);
  for (let v = 2; v < Q - 2; v++) {
    for (let u = 2; u < Q - 2; u++) {
      let [a, b, sum] = [0, 0, 1e-12];
      for (let j = -5; j <= 5; j++) {
        for (let i = -5; i <= 5; i++) {
          const o = (v * 4 + j) * P + u * 4 + i;
          const gx = vale[o + 1] - vale[o - 1];
          const gy = vale[o - P] - vale[o + P];
          const w = Math.exp(-(i * i + j * j) / 14);
          a -= w * (gx * gx - gy * gy);
          b -= w * 2 * gx * gy;
          sum += w * (gx * gx + gy * gy);
        }
      }
      along.set([a / sum, b / sum], (v * Q + u) * 2);
    }
  }
  const scores: number[] = [];
  for (let v = REACH + 2; v < Q - REACH - 2; v++) {
    for (let u = REACH + 2; u < Q - REACH - 2; u++) {
      let [score, n] = [0, 0];
      for (let j = -REACH; j <= REACH; j++) {
        for (let i = -REACH; i <= REACH; i++) {
          const r2 = i * i + j * j;
          if (r2 < 11 || r2 > 180) continue;
          const o = ((v + j) * Q + u + i) * 2;
          score += (along[o] * (i * i - j * j) - along[o + 1] * 2 * i * j) / r2;
          n++;
        }
      }
      scores.push(score / n);
    }
  }
  scores.sort((a, b) => b - a);
  return scores[Math.floor(scores.length * 0.02)];
}
