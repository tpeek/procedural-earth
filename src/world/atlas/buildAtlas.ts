/** Assembles the macro world: a compact, deterministic description of the planet
 *  at roughly 40 km resolution. Fine terrain is synthesised on demand around it. */
import { asin, atan2, exp, hypot } from '../../core/exact';
import { clamp, saturate, smoothstep, type Vec3 } from '../../core/math';
import { subSeed } from '../../core/rng';
import type { WorldConfig } from '../config';
import { fbm } from '../noise';
import { buildClimate, evaporation, humidityIndex } from './climate';
import { CubeGrid } from './grid';
import { CH, CHANNELS, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas, type PoiKind, type PointOfInterest } from './format';
import { erode, findOcean, routeWater } from './hydrology';
import { groundAlong, settle } from './riverLevels';
import { buildTectonics, type Volcano } from './tectonics';

export type Progress = (fraction: number, stage: string) => void;

export function buildAtlas(config: WorldConfig, progress: Progress = () => {}): Atlas {
  const R = config.atlasResolution;
  progress(0.02, 'Laying out the sphere');
  const grid = new CubeGrid(R);
  const n = grid.count;
  progress(0.08, 'Moving plates');
  const tect = buildTectonics(grid, config);
  const z = tect.elevation;

  progress(0.42, 'Eroding mountains');
  const seedH = subSeed(config.seed, 'hydrology');
  const erodibility = new Float32Array(n);
  const lift = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const x = grid.pos[c * 3];
    const y = grid.pos[c * 3 + 1];
    const w = grid.pos[c * 3 + 2];
    // Rock hardness varies, so some ranges stay rugged while others wear away.
    erodibility[c] = 0.034 * exp(1.1 * fbm(x, y, w, 5.5, 4, 0.55, seedH));
    lift[c] = Math.max(0, tect.uplift[c]) * 0.55;
    if (z[c] > 0) z[c] += 90 * fbm(x, y, w, 60, 2, 0.6, seedH ^ 0x9);
  }
  erode(grid, z, lift, 16, erodibility);
  // Crust can only support so much weight: the highest ground is compressed.
  for (let c = 0; c < n; c++) if (z[c] > 2200) z[c] = 2200 + 3600 * (1 - exp(-(z[c] - 2200) / 4300));

  progress(0.7, 'Circulating the atmosphere');
  let ocean = findOcean(grid, z, 60);
  const climate = buildClimate(grid, config, z, ocean);

  progress(0.84, 'Routing rivers');
  // Glacial scour and young rifts leave basins that hold lakes.
  for (let c = 0; c < n; c++) {
    if (ocean[c] || z[c] < 25) continue;
    const x = grid.pos[c * 3];
    const y = grid.pos[c * 3 + 1];
    const w = grid.pos[c * 3 + 2];
    const glacial = 1 - smoothstep(1, 9, climate.temperature[c]);
    const basin = smoothstep(0.27, 0.5, fbm(x, y, w, 34, 3, 0.55, seedH ^ 0x5b));
    const rare = smoothstep(0.42, 0.62, fbm(x, y, w, 15, 3, 0.55, seedH ^ 0x6d));
    const calm = 1 - smoothstep(0.05, 0.35, tect.activity[c]);
    z[c] -= Math.min(z[c] - 5, calm * (basin * (glacial * 130 + 14) + rare * 210));
  }
  ocean = findOcean(grid, z, 60);

  const runoff = new Float32Array(n);
  const loss = new Float32Array(n);
  // Turns metres a year into m³/s per cell.
  const perSecond = (4 * Math.PI * config.radius * config.radius) / n / 3.156e7;
  for (let c = 0; c < n; c++) {
    if (ocean[c]) continue;
    const t = climate.temperature[c] - 0.006 * Math.max(0, z[c]);
    const hum = humidityIndex(climate.precipitation[c], t);
    // Dry ground loses most rain to evaporation, and open water there loses more than it gets.
    runoff[c] = climate.precipitation[c] * (0.04 + 0.5 * hum * hum) * perSecond;
    loss[c] = Math.max(0, evaporation(t) - climate.precipitation[c]) * perSecond;
  }

  const { level: lakeV, salt, drain, flow } = routeWater(grid, z, ocean, runoff, loss, seedH ^ 0x1c);
  const { rivers, reachOf, list, bend } = traceRivers(grid, ocean, drain, flow, config);

  progress(0.93, 'Surveying');
  const grad = new Float32Array(n * 3);
  grid.gradient(z, grad);
  const mountain = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    let lo = z[c];
    let hi = z[c];
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      lo = Math.min(lo, z[b]);
      hi = Math.max(hi, z[b]);
    }
    const relief = ocean[c] ? 0.22 * (hi - lo) : hi - Math.max(0, lo);
    mountain[c] = saturate((relief - 130) / 1900) * 0.75 + saturate(tect.uplift[c] / 4200) * 0.5 * smoothstep(-400, 300, z[c]);
  }
  grid.smooth(mountain, 1, 0.5);

  const S = R + 1;
  const P = R + 3;
  const fields = new Float32Array(6 * P * P * CHANNELS);
  const lake = new Float32Array(6 * P * P).fill(NO_LAKE);
  const reach = new Int32Array(6 * P * P).fill(-1);
  const volcanoAt = new Int16Array(6 * P * P * 2).fill(-1);
  const volcanoFor = assignVolcanoes(grid, tect.volcanoes, config.radius);
  const invR = 1 / config.radius;
  for (let f = 0; f < 6; f++) {
    for (let j = -1; j <= S; j++) {
      for (let i = -1; i <= S; i++) {
        const id = vertexAcrossEdge(grid, f, i, j);
        const o = f * P * P + (j + 1) * P + i + 1;
        const q = o * CHANNELS;
        fields[q + CH.elevation] = z[id];
        fields[q + CH.mountain] = mountain[id];
        fields[q + CH.temperature] = climate.temperature[id];
        fields[q + CH.precipitation] = climate.precipitation[id];
        fields[q + CH.gradX] = grad[id * 3] * invR;
        fields[q + CH.gradY] = grad[id * 3 + 1] * invR;
        fields[q + CH.gradZ] = grad[id * 3 + 2] * invR;
        fields[q + CH.salt] = salt[id];
        lake[o] = lakeV[id];
        reach[o] = reachOf[id];
        volcanoAt[o * 2] = volcanoFor[id * 2];
        volcanoAt[o * 2 + 1] = volcanoFor[id * 2 + 1];
      }
    }
  }

  const volcanoes = new Float32Array(tect.volcanoes.length * 6);
  tect.volcanoes.forEach((v, i) => volcanoes.set([...v.dir, v.radius, v.height, v.youth], i * 6));

  let land = 0;
  for (let c = 0; c < n; c++) if (z[c] >= 0) land++;

  const map = buildClimateMap(grid, z, climate);
  const atlas: Atlas = {
    config, R, fields, lake, reach, rivers, volcanoAt, volcanoes,
    climateMap: map.data, climateWidth: map.width, climateHeight: map.height,
    pois: findPois(grid, z, ocean, climate, flow, lakeV, mountain, tect.volcanoes, drain.receiver), landFraction: land / n,
  };
  const dry: Atlas = { ...atlas, reach: new Int32Array(reach.length).fill(-1), rivers: new Float32Array(0) };
  bend(settle(drain, lakeV, ocean, reachOf, groundAlong(dry, rivers, list, mountain)));
  progress(1, 'Ready');
  return atlas;
}

/** Vertex id for face coordinates that may lie one step beyond the face. */
function vertexAcrossEdge(grid: CubeGrid, f: number, i: number, j: number): number {
  const R = grid.R;
  const S = R + 1;
  const ci = clamp(i, 0, R);
  const cj = clamp(j, 0, R);
  const at = (a: number, b: number) => grid.ids[f * S * S + b * S + a];
  const c = at(ci, cj);
  if (ci === i && cj === j) return c;
  if (ci !== i && cj !== j) return c;
  // The across-edge neighbour is the one farthest from the inner row.
  const inner = at(i < 0 ? 1 : i > R ? R - 1 : ci, j < 0 ? 1 : j > R ? R - 1 : cj);
  let best = c;
  let bd = 0;
  for (let k = 0; k < 8; k++) {
    const b = grid.nbr[c * 8 + k];
    if (b < 0) break;
    const d = grid.dist(b, inner);
    if (d > bd && isAxial(grid, c, b, inner)) {
      bd = d;
      best = b;
    }
  }
  return best;
}

/** True when b lies roughly opposite `inner` as seen from c. */
function isAxial(grid: CubeGrid, c: number, b: number, inner: number): boolean {
  const p = grid.pos;
  let dotp = 0;
  let l1 = 0;
  let l2 = 0;
  for (let k = 0; k < 3; k++) {
    const u = p[b * 3 + k] - p[c * 3 + k];
    const v = p[inner * 3 + k] - p[c * 3 + k];
    dotp += u * v;
    l1 += u * u;
    l2 += v * v;
  }
  return dotp / Math.sqrt(l1 * l2) < -0.8;
}

function traceRivers(
  grid: CubeGrid, ocean: Uint8Array,
  drain: { receiver: Int32Array; order: Int32Array; orderCount: number; filled: Float32Array },
  flow: Float32Array, cfg: WorldConfig,
): { rivers: Float32Array; reachOf: Int32Array; list: number[]; bend: (level: Float32Array) => void } {
  const minFlow = 160;
  const n = grid.count;
  const reachOf = new Int32Array(n).fill(-1);
  const mainUp = new Int32Array(n).fill(-1);
  const list: number[] = [];
  for (let i = 0; i < drain.orderCount; i++) {
    const c = drain.order[i];
    if (flow[c] < minFlow) continue;
    reachOf[c] = list.length;
    list.push(c);
    const r = drain.receiver[c];
    if (r >= 0 && (mainUp[r] < 0 || flow[c] > flow[mainUp[r]])) mainUp[r] = c;
  }
  // Half-width in metres from discharge, after hydraulic geometry w ∝ √Q.
  const half = (q: number) => 3.4 * Math.sqrt(q);
  const rivers = new Float32Array(list.length * RIVER_STRIDE);
  const pos = (c: number, k: number) => grid.pos[c * 3 + k];
  const seed = subSeed(cfg.seed, 'channels');
  // Offsetting nodes breaks up the eight-direction look of grid routing.
  const node = (c: number, k: number) => {
    const j = 0.0021;
    return pos(c, k) + j * fbm(pos(c, 0), pos(c, 1), pos(c, 2), 90 + 13 * k, 1, 0.5, seed + k * 71) * 1.6;
  };
  const curveMid = (c: number, k: number) => {
    const u = mainUp[c];
    const r = drain.receiver[c];
    const a = u < 0 ? node(c, k) : (node(u, k) + node(c, k)) / 2;
    const b = r < 0 ? node(c, k) : (node(c, k) + node(r, k)) / 2;
    return 0.25 * a + 0.5 * node(c, k) + 0.25 * b;
  };
  list.forEach((c, idx) => {
    const u = mainUp[c];
    const r = drain.receiver[c];
    const main = r < 0 || ocean[r] || mainUp[r] === c;
    const o = idx * RIVER_STRIDE;
    const w1 = half(flow[c]);
    const w0 = u < 0 ? w1 * 0.25 : half((flow[u] + flow[c]) / 2);
    for (let s = 0; s < RIVER_POINTS; s++) {
      const t = s / (RIVER_POINTS - 1);
      const ka = (1 - t) * (1 - t);
      const kb = 2 * t * (1 - t);
      const kc = t * t;
      for (let k = 0; k < 3; k++) {
        const a = u < 0 ? node(c, k) : (node(u, k) + node(c, k)) / 2;
        const e = r < 0 ? node(c, k) : ocean[r] ? node(r, k) : main ? (node(c, k) + node(r, k)) / 2 : curveMid(r, k);
        rivers[o + s * 5 + k] = ka * a + kb * node(c, k) + kc * e;
      }
      // Jittered nodes drift off the sphere; distances are measured on it.
      const q = o + s * 5;
      const len = hypot(rivers[q], rivers[q + 1], rivers[q + 2]);
      for (let k = 0; k < 3; k++) rivers[q + k] /= len;
      rivers[o + s * 5 + 4] = w0 + (w1 - w0) * t;
    }
  });
  /** Gives the courses their levels, from the level at each vertex. */
  const bend = (level: Float32Array) => {
    const midway = (c: number) => {
      const u = mainUp[c];
      const r = drain.receiver[c];
      const a = u < 0 ? level[c] : (level[u] + level[c]) / 2;
      const b = r < 0 ? level[c] : (level[c] + (ocean[r] ? 0 : level[r])) / 2;
      return 0.25 * a + 0.5 * level[c] + 0.25 * b;
    };
    list.forEach((c, idx) => {
      const u = mainUp[c];
      const r = drain.receiver[c];
      const from = u < 0 ? level[c] : (level[u] + level[c]) / 2;
      const to = r < 0 ? level[c] : ocean[r] ? 0 : mainUp[r] === c ? (level[c] + level[r]) / 2 : Math.min(level[c], midway(r));
      for (let s = 0; s < RIVER_POINTS; s++) {
        const t = s / (RIVER_POINTS - 1);
        rivers[idx * RIVER_STRIDE + s * 5 + 3] = (1 - t) * (1 - t) * from + 2 * t * (1 - t) * level[c] + t * t * to;
      }
    });
  };
  return { rivers, reachOf, list, bend };
}

function assignVolcanoes(grid: CubeGrid, volcanoes: Volcano[], radius: number): Int16Array {
  const out = new Int16Array(grid.count * 2).fill(-1);
  const best = new Float32Array(grid.count * 2).fill(Infinity);
  const cell = (Math.PI / 2 / grid.R) * 1.6;
  // Bucket by scanning vertices once per volcano is too slow; walk the graph instead.
  volcanoes.forEach((v, vi) => {
    const reachR = v.radius / radius + cell;
    let start = -1;
    let bd = -2;
    const step = 97;
    for (let c = 0; c < grid.count; c += step) {
      const s = v.dir[0] * grid.pos[c * 3] + v.dir[1] * grid.pos[c * 3 + 1] + v.dir[2] * grid.pos[c * 3 + 2];
      if (s > bd) {
        bd = s;
        start = c;
      }
    }
    for (let moved = true; moved; ) {
      moved = false;
      for (let k = 0; k < 8; k++) {
        const b = grid.nbr[start * 8 + k];
        if (b < 0) break;
        const s = v.dir[0] * grid.pos[b * 3] + v.dir[1] * grid.pos[b * 3 + 1] + v.dir[2] * grid.pos[b * 3 + 2];
        if (s > bd) {
          bd = s;
          start = b;
          moved = true;
        }
      }
    }
    const seen = new Set<number>([start]);
    const queue = [start];
    while (queue.length) {
      const c = queue.pop()!;
      const d = hypot(grid.pos[c * 3] - v.dir[0], grid.pos[c * 3 + 1] - v.dir[1], grid.pos[c * 3 + 2] - v.dir[2]);
      if (d > reachR) continue;
      if (d < best[c * 2]) {
        best[c * 2 + 1] = best[c * 2];
        out[c * 2 + 1] = out[c * 2];
        best[c * 2] = d;
        out[c * 2] = vi;
      } else if (d < best[c * 2 + 1]) {
        best[c * 2 + 1] = d;
        out[c * 2 + 1] = vi;
      }
      for (let k = 0; k < 8; k++) {
        const b = grid.nbr[c * 8 + k];
        if (b < 0) break;
        if (!seen.has(b)) {
          seen.add(b);
          queue.push(b);
        }
      }
    }
  });
  return out;
}

function findPois(
  grid: CubeGrid, z: Float32Array, ocean: Uint8Array, climate: { temperature: Float32Array; precipitation: Float32Array },
  flow: Float32Array, lake: Float32Array, mountain: Float32Array, volcanoes: Volcano[], receiver: Int32Array,
): PointOfInterest[] {
  const at = (c: number): Vec3 => [grid.pos[c * 3], grid.pos[c * 3 + 1], grid.pos[c * 3 + 2]];
  const found: PointOfInterest[] = [];
  const pick = (kind: PoiKind, want: number, spacing: number, score: (c: number) => number) => {
    const cand: { c: number; s: number }[] = [];
    for (let c = 0; c < grid.count; c++) {
      const s = score(c);
      if (s > 0) cand.push({ c, s });
    }
    cand.sort((a, b) => b.s - a.s || a.c - b.c);
    const top = cand.length ? cand[0].s : 1;
    let taken = 0;
    for (const { c, s } of cand) {
      if (taken >= want) break;
      const d = at(c);
      if (found.some((o) => hypot(o.dir[0] - d[0], o.dir[1] - d[1], o.dir[2] - d[2]) < spacing)) continue;
      found.push({ kind, dir: d, score: s / top });
      taken++;
    }
  };
  const temp = (c: number) => climate.temperature[c] - 0.006 * Math.max(0, z[c]);
  const touches = (c: number, want: number) => {
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      if (ocean[b] === want) return true;
    }
    return false;
  };
  const lowLat = (c: number) => (Math.abs(grid.pos[c * 3 + 1]) < 0.9 ? 1 : 0);
  pick('summit', 22, 0.07, (c) => (ocean[c] ? 0 : Math.max(0, z[c] - 1800) * mountain[c] * lowLat(c)));
  pick('coast', 18, 0.09, (c) => (!ocean[c] && touches(c, 1) && temp(c) > -4 ? mountain[c] + 0.05 : 0));
  pick('delta', 10, 0.12, (c) => (!ocean[c] && receiver[c] >= 0 && ocean[receiver[c]] ? flow[c] - 1500 : 0));
  pick('canyon', 12, 0.09, (c) => (ocean[c] || flow[c] < 200 ? 0 : mountain[c] * Math.min(1, flow[c] / 1500) * lowLat(c)));
  pick('lake', 10, 0.1, (c) => (lake[c] !== NO_LAKE && lake[c] - z[c] > 30 ? (lake[c] - z[c]) * lowLat(c) : 0));
  pick('desert', 8, 0.16, (c) => (ocean[c] || temp(c) < 14 ? 0 : Math.max(0, 0.16 - climate.precipitation[c])));
  pick('glacier', 6, 0.16, (c) => (ocean[c] || temp(c) > -4 || temp(c) < -18 ? 0 : mountain[c]));
  pick('forest', 6, 0.18, (c) => (ocean[c] || temp(c) < 8 ? 0 : climate.precipitation[c] * (0.3 + mountain[c])));
  const vs = volcanoes
    .map((v) => ({ v, id: 0, s: v.height * (0.4 + v.youth) * (Math.abs(v.dir[1]) < 0.85 ? 1 : 0.2) }))
    .sort((a, b) => b.s - a.s);
  let islands = 0;
  let cones = 0;
  for (const { v, s } of vs) {
    if (found.some((o) => hypot(o.dir[0] - v.dir[0], o.dir[1] - v.dir[1], o.dir[2] - v.dir[2]) < 0.05)) continue;
    const isIsland = v.height > 3200 && v.radius > 24_000;
    if (isIsland ? islands++ < 16 : cones++ < 10) found.push({ kind: isIsland ? 'island' : 'volcano', dir: v.dir, score: s / vs[0].s });
  }
  return found;
}

function buildClimateMap(
  grid: CubeGrid, z: Float32Array, climate: { temperature: Float32Array; precipitation: Float32Array },
): { data: Uint8Array; width: number; height: number } {
  const width = 512;
  const height = 256;
  const sum = new Float32Array(width * height * 3);
  const cnt = new Float32Array(width * height);
  // Many vertices lie exactly on a pixel boundary. The nudge sends them all the same way.
  const nudge = 1e-6;
  for (let c = 0; c < grid.count; c++) {
    const y = grid.pos[c * 3 + 1];
    const lon = atan2(grid.pos[c * 3], grid.pos[c * 3 + 2]);
    const u = Math.min(width - 1, Math.floor((lon / (2 * Math.PI) + 0.5) * width + nudge));
    const v = Math.min(height - 1, Math.floor((asin(clamp(y, -1, 1)) / Math.PI + 0.5) * height + nudge));
    const o = v * width + u;
    sum[o * 3] += saturate(climate.precipitation[c] / 2.5);
    sum[o * 3 + 1] += smoothstep(-60, 60, z[c]);
    sum[o * 3 + 2] += saturate(Math.max(0, z[c]) / 6000);
    cnt[o]++;
  }
  const data = new Uint8Array(width * height * 4);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const o = v * width + u;
      let src = o;
      // Rows near the poles have gaps; borrow from the nearest filled column.
      for (let k = 1; cnt[src] === 0 && k < width; k++) {
        const left = v * width + ((u - k + width) % width);
        const right = v * width + ((u + k) % width);
        src = cnt[left] ? left : cnt[right] ? right : src;
      }
      const w = Math.max(1, cnt[src]);
      data[o * 4] = Math.round((255 * sum[src * 3]) / w);
      data[o * 4 + 1] = Math.round((255 * sum[src * 3 + 1]) / w);
      data[o * 4 + 2] = Math.round((255 * sum[src * 3 + 2]) / w);
      data[o * 4 + 3] = 255;
    }
  }
  return { data, width, height };
}
