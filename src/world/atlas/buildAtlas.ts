/** Assembles the macro world: a compact, deterministic description of the planet
 *  at roughly 40 km resolution. Fine terrain is synthesised on demand around it. */
import { asin, atan2, cos, exp, hypot, sin } from '../../core/exact';
import { add, addScaled, clamp, cross, dot, length, normalize, saturate, scale, smoothstep, sub, type Vec3 } from '../../core/math';
import { subSeed } from '../../core/rng';
import type { WorldConfig } from '../config';
import { makeKernel } from '../kernel';
import { BEND, C, chance, course, DROP } from '../meander';
import { fbm } from '../noise';
import { Terrain } from '../terrain';
import { CLIMATE } from '../weather';
import { buildClimate, evaporation, humidityIndex } from './climate';
import { CubeGrid } from './grid';
import { CH, CHANNELS, KNOT, NO_LAKE, RIVER_POINTS, RIVER_STRIDE, type Atlas, type PoiKind, type PointOfInterest } from './format';
import { erode, findOcean, routeWater } from './hydrology';
import { findPassing } from './passing';
import { descend, groundAlong, settle, walkGround, type Course, type Traced, type Walk } from './riverLevels';
import { buildTectonics, type Volcano } from './tectonics';

export type Progress = (fraction: number, stage: string) => void;

/** `module` is the kernel in WebAssembly, where there is one. It is faster and changes nothing. */
export function buildAtlas(config: WorldConfig, progress: Progress = () => {}, module: WebAssembly.Module | null = null): Atlas {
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
  const { bend, ...traced } = traceRivers(grid, ocean, drain, flow, config);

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

  const P = R + 3;
  const fields = new Float32Array(6 * P * P * CHANNELS);
  const lake = new Float32Array(6 * P * P).fill(NO_LAKE);
  const volcanoAt = new Int16Array(6 * P * P * 2).fill(-1);
  const volcanoFor = assignVolcanoes(grid, tect.volcanoes, config.radius);
  const invR = 1 / config.radius;
  everyVertex(grid, (id, o) => {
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
    volcanoAt[o * 2] = volcanoFor[id * 2];
    volcanoAt[o * 2 + 1] = volcanoFor[id * 2 + 1];
  });

  const volcanoes = new Float32Array(tect.volcanoes.length * 6);
  tect.volcanoes.forEach((v, i) => volcanoes.set([...v.dir, v.radius, v.height, v.youth], i * 6));

  let land = 0;
  for (let c = 0; c < n; c++) if (z[c] >= 0) land++;

  const map = buildClimateMap(grid, z, climate);
  const dry: Atlas = {
    config, R, fields, lake, first: new Int32Array(6 * P * P + 1), passing: new Int32Array(0), rivers: new Float32Array(0), volcanoAt, volcanoes,
    climateMap: map.data, climateWidth: map.width, climateHeight: map.height,
    pois: findPois(grid, z, ocean, climate, flow, lakeV, mountain, tect.volcanoes, drain.receiver), landFraction: land / n,
  };
  const terrain = new Terrain(dry, makeKernel(module, dry));
  const { lowest, ground } = groundAlong(terrain, traced, mountain, volcanoFor, drain.filled, lakeV);
  const { level, held, stands } = settle(drain, lakeV, ocean, traced.reachOf, lowest);
  const { temperature, precipitation } = climate;
  const along: Course = { ...traced, receiver: drain.receiver, ocean, lake: lakeV, held, stands, ground };
  const courses = bend(level, { mountain, temperature, precipitation, lake: lakeV, terrain, along });
  const atlas: Atlas = { ...dry, ...findPassing(courses, R, config.radius), rivers: courses };
  progress(1, 'Ready');
  return atlas;
}

/** Calls back with every vertex of the faces' arrays, skirts included, and its index there. */
function everyVertex(grid: CubeGrid, visit: (id: number, index: number) => void): void {
  const P = grid.R + 3;
  for (let f = 0; f < 6; f++) {
    for (let j = -1; j <= grid.R + 1; j++) {
      for (let i = -1; i <= grid.R + 1; i++) visit(vertexAcrossEdge(grid, f, i, j), f * P * P + (j + 1) * P + i + 1);
    }
  }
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

/** Half width from which a river makes a delta or an estuary, metres. */
const MOUTH = 60;
/** Most arms a delta has. */
const ARMS = 5;

/** What rivers need to know of the country they cross. */
interface Country {
  mountain: Float32Array;
  temperature: Float32Array;
  precipitation: Float32Array;
  lake: Float32Array;
  /** The ground without its rivers. */
  terrain: Terrain;
  along: Course;
}

/** An arm of a delta: its reach, the vertex whose river it carries on, and its level there. */
interface Arm {
  idx: number;
  of: number;
  top: number;
}

function traceRivers(
  grid: CubeGrid, ocean: Uint8Array,
  drain: { receiver: Int32Array; order: Int32Array; orderCount: number; filled: Float32Array },
  flow: Float32Array, cfg: WorldConfig,
): Traced & { bend: (level: Float32Array, country: Country) => Float32Array } {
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
  const mouths = list.filter((c) => drain.receiver[c] >= 0 && ocean[drain.receiver[c]] && half(flow[c]) >= MOUTH).length;
  const rivers = new Float32Array((list.length + mouths * ARMS) * RIVER_STRIDE);
  const pos = (c: number, k: number) => grid.pos[c * 3 + k];
  const seed = subSeed(cfg.seed, 'channels');
  // Offsetting nodes breaks up the eight-direction look of grid routing.
  const node = (c: number, k: number) => {
    const j = 0.0021;
    return pos(c, k) + j * fbm(pos(c, 0), pos(c, 1), pos(c, 2), 90 + 13 * k, 1, 0.5, seed + k * 71) * 1.6;
  };
  /** Whether a river ends at the vertex below `c`: in the sea, or in a lake that loses its water
   *  to the air. */
  const ends = (c: number) => ocean[drain.receiver[c]] === 1 || flow[drain.receiver[c]] < minFlow;
  const isMain = (c: number) => drain.receiver[c] < 0 || ends(c) || mainUp[drain.receiver[c]] === c;
  /** Where the axis of a reach begins. It runs from halfway above its vertex to halfway below. */
  const head = (c: number, k: number) => (mainUp[c] < 0 ? node(c, k) : (node(mainUp[c], k) + node(c, k)) / 2);
  const tail = (c: number, k: number) => {
    const r = drain.receiver[c];
    return r < 0 ? node(c, k) : ends(c) ? node(r, k) : (node(c, k) + node(r, k)) / 2;
  };
  const middle = (c: number, k: number) => 0.25 * head(c, k) + 0.5 * node(c, k) + 0.25 * tail(c, k);
  const all = (f: (k: number) => number): Vec3 => [f(0), f(1), f(2)];
  /** Lays the axis of a reach along a curve that leaves `from` toward `mid` and arrives from there. */
  const curve = (idx: number, from: Vec3, mid: Vec3, end: Vec3) => {
    let first = sub(mid, from);
    let last = sub(end, mid);
    // Sources start at their vertex, and rivers without an outlet end at theirs.
    if (length(first) < 1e-7) first = last;
    if (length(last) < 1e-7) last = first;
    for (let s = 0; s < RIVER_POINTS; s++) {
      const t = s / (RIVER_POINTS - 1);
      const o = idx * RIVER_STRIDE + s * KNOT.size;
      // Jittered nodes drift off the sphere; distances are measured on it.
      const p = normalize(all((k) => (1 - t) * (1 - t) * from[k] + 2 * t * (1 - t) * mid[k] + t * t * end[k]));
      const way = add(scale(first, 1 - t), scale(last, t));
      rivers.set(p, o);
      rivers.set(normalize(addScaled(way, p, -dot(way, p))), o + KNOT.tx);
    }
  };
  const lay = (c: number, end: Vec3) => curve(reachOf[c], all((k) => head(c, k)), all((k) => node(c, k)), end);
  list.forEach((c, idx) => {
    const r = drain.receiver[c];
    lay(c, all((k) => (isMain(c) ? tail(c, k) : middle(r, k))));
    const u = mainUp[c];
    // Side rivers join in the middle of a reach, so that is where it grows.
    const w1 = half(flow[c]);
    const w0 = u < 0 ? w1 * 0.5 : half(flow[u]);
    for (let s = 0; s < RIVER_POINTS; s++) {
      const t = s / (RIVER_POINTS - 1);
      rivers[idx * RIVER_STRIDE + s * KNOT.size + KNOT.half] = u < 0 ? w0 + (w1 - w0) * t : t < 0.5 ? w0 : w1;
    }
  });

  /** Gives the courses what depends on the water level at each vertex: their own levels, and what
   *  kind of river runs there. Then the largest build deltas. */
  const bend = (level: Float32Array, { mountain, temperature, precipitation, lake, terrain, along }: Country): Float32Array => {
    const loose = new Float32Array(n);
    const split = new Float32Array(n);
    const fall = new Float32Array(n);
    /** Share of the usual width: steep rivers run narrow and fast. */
    const slim = new Float32Array(n);
    /** How much rubble the river brings from the mountains. */
    const load = new Float32Array(n);
    /** How freely a river swings and how much it falls in steps, by its slope in metres per
     *  kilometre. */
    const swings = (steep: number) => smoothstep(3, 0.3, steep);
    const falls = (steep: number) => smoothstep(7, 14, steep);
    const slope = (c: number) => {
      const r = drain.receiver[c];
      if (r < 0) return 0;
      const far = hypot(pos(c, 0) - pos(r, 0), pos(c, 1) - pos(r, 1), pos(c, 2) - pos(r, 2)) * cfg.radius;
      return (1000 * (level[c] - (ocean[r] ? 0 : level[r]))) / far;
    };
    for (let idx = list.length - 1; idx >= 0; idx--) {
      const c = list[idx];
      const u = mainUp[c];
      const r = drain.receiver[c];
      const steep = u < 0 ? slope(c) : (slope(c) + slope(u)) / 2;
      const w = half(flow[c]);
      slim[c] = 1 - 0.4 * smoothstep(3, 18, steep);
      load[c] = Math.max(mountain[c], u < 0 ? 0 : 0.88 * load[u]);
      loose[c] = swings(steep) * smoothstep(0.32, 0.05, mountain[c]);
      // Rivers split where they drop the rubble of cold or bare mountains, and in wide beds of sand.
      const t = temperature[c] - 0.006 * level[c];
      const bare = Math.max(smoothstep(7, 0, t), smoothstep(0.4, 0.22, humidityIndex(precipitation[c], t)));
      const fan = smoothstep(1.2, 2.6, steep) * smoothstep(17, 10, steep) * smoothstep(0.8, 0.5, mountain[c]) * smoothstep(0.15, 0.4, load[c]) * (0.2 + 0.8 * bare);
      const patch = fbm(pos(c, 0), pos(c, 1), pos(c, 2), 14, 2, 0.5, seed + 9);
      split[c] = Math.max(fan * smoothstep(-0.35, 0.05, patch), 0.75 * smoothstep(220, 330, w) * smoothstep(0.05, 0.3, patch));
      loose[c] *= Math.max(0, 1 - 1.6 * split[c]);
      const still = (v: number) => v >= 0 && (ocean[v] === 1 || lake[v] !== NO_LAKE);
      fall[c] = r < 0 || still(c) || still(r) || level[c] < 4 * DROP ? 0 : falls(steep);
    }
    /** A value halfway along a reach, from those at the vertices. */
    const blend = (v: Float32Array, c: number, t: number, end: number) => {
      const from = mainUp[c] < 0 ? v[c] : (v[mainUp[c]] + v[c]) / 2;
      return (1 - t) * (1 - t) * from + 2 * t * (1 - t) * v[c] + t * t * end;
    };
    const onward = (v: Float32Array, c: number, last: number) => {
      const r = drain.receiver[c];
      return r < 0 ? v[c] : ends(c) ? last : (v[c] + v[r]) / 2;
    };
    /** Level where the reach ends. */
    const outlet = (c: number) => onward(level, c, ocean[drain.receiver[c]] ? (parting.get(c) ?? 0) : level[drain.receiver[c]]);
    const measure = (q: number, phase: number) => {
      const b = q - KNOT.size;
      const far = hypot(rivers[q] - rivers[b], rivers[q + 1] - rivers[b + 1], rivers[q + 2] - rivers[b + 2]) * cfg.radius;
      const pace = 1 + 0.35 * fbm(rivers[q], rivers[q + 1], rivers[q + 2], 60, 2, 0.5, seed + 5);
      return phase + (2 * far * pace) / (BEND.length * (rivers[b + KNOT.half] + rivers[q + KNOT.half]));
    };
    const arms = findDeltas(level, load, walkGround(terrain));
    /** Level at which rivers part in a delta, by vertex. */
    const parting = new Map(arms.map((arm) => [arm.of, arm.top]));
    // From the headwaters down, so that bends carry on from reach to reach.
    for (let idx = list.length - 1; idx >= 0; idx--) {
      const c = list[idx];
      const r = drain.receiver[c];
      const u = mainUp[c];
      const main = isMain(c);
      const o = idx * RIVER_STRIDE;
      const to = main ? outlet(c) : Math.min(level[c], blend(level, r, 0.5, outlet(r)));
      let phase = u < 0 ? Math.floor(chance(c) * 900) : rivers[reachOf[u] * RIVER_STRIDE + (RIVER_POINTS - 1) * KNOT.size + KNOT.phase];
      for (let s = 0; s < RIVER_POINTS; s++) {
        const q = o + s * KNOT.size;
        const t = s / (RIVER_POINTS - 1);
        // Soft banks let a river spread, firm ones hold it together.
        const banks = 1 + 0.45 * fbm(rivers[q], rivers[q + 1], rivers[q + 2], 130, 2, 0.6, seed + 6);
        rivers[q + KNOT.half] *= banks * blend(slim, c, t, onward(slim, c, slim[c]));
        if (s > 0) phase = measure(q, phase);
        rivers[q + KNOT.level] = blend(level, c, t, to);
        rivers[q + KNOT.phase] = phase;
        // Sources, side rivers' ends and the places where rivers part lie on the axis.
        const free = (u < 0 && s === 0) || ((!main || parting.has(c)) && s === RIVER_POINTS - 1) ? 0 : 1;
        rivers[q + KNOT.loose] = free * blend(loose, c, t, onward(loose, c, loose[c]));
        rivers[q + KNOT.split] = free * blend(split, c, t, onward(split, c, split[c]));
        rivers[q + KNOT.fall] = blend(fall, c, t, onward(fall, c, 0)) * (main ? 1 : 1 - t);
      }
    }
    const before = rivers.slice();
    descend(along, terrain);
    // Where that made them steep, rivers fall in steps and no longer swing. A knot looks at those
    // before and after it, so that reaches agree where they meet.
    const N = RIVER_POINTS;
    const knot = (c: number, s: number) => reachOf[c] * RIVER_STRIDE + s * KNOT.size;
    for (const c of list) {
      const main = isMain(c);
      for (let s = 0; s < N; s++) {
        const q = knot(c, s);
        const a = s > 0 ? q - KNOT.size : mainUp[c] < 0 ? q : knot(mainUp[c], N - 2);
        const b = s < N - 1 ? q + KNOT.size : drain.receiver[c] < 0 || ends(c) || !main ? q : knot(drain.receiver[c], 1);
        const L = KNOT.level;
        if (Math.abs(rivers[a + L] - before[a + L]) < 1 && Math.abs(rivers[q + L] - before[q + L]) < 1 && Math.abs(rivers[b + L] - before[b + L]) < 1) continue;
        const far = hypot(rivers[a] - rivers[b], rivers[a + 1] - rivers[b + 1], rivers[a + 2] - rivers[b + 2]) * cfg.radius;
        const steep = far > 0 ? (1000 * Math.abs(rivers[a + L] - rivers[b + L])) / far : 0;
        rivers[q + KNOT.loose] = Math.min(rivers[q + KNOT.loose], swings(steep));
        if (rivers[a + L] >= 4 * DROP && (main || s < N - 1)) rivers[q + KNOT.fall] = Math.max(rivers[q + KNOT.fall], falls(steep));
      }
    }
    for (const { idx, of } of arms) {
      const top = rivers[reachOf[of] * RIVER_STRIDE + (RIVER_POINTS - 1) * KNOT.size + KNOT.level];
      let phase = Math.floor(chance(of + idx) * 900);
      for (let s = 0; s < RIVER_POINTS; s++) {
        const q = idx * RIVER_STRIDE + s * KNOT.size;
        if (s > 0) phase = measure(q, phase);
        rivers[q + KNOT.level] = top * (1 - s / (RIVER_POINTS - 1));
        rivers[q + KNOT.phase] = phase;
        rivers[q + KNOT.loose] = s === 0 ? 0 : 0.45;
        // Toward the tip the land gives out, and the river runs on into the sea.
        rivers[q + KNOT.built] = s < RIVER_POINTS - 1 ? 1 : 0;
      }
    }
    // Side rivers end where the water of the larger one runs, which is not on its axis.
    list.forEach((c) => {
      if (isMain(c)) return;
      const a = reachOf[drain.receiver[c]] * RIVER_STRIDE + (RIVER_POINTS / 2 - 1) * KNOT.size;
      const at = (k: number) => (rivers[a + k] + rivers[a + KNOT.size + k]) / 2;
      const [free, w] = [at(KNOT.loose), at(KNOT.half)];
      course(at(KNOT.phase), free);
      const down = normalize(all((k) => at(KNOT.tx + k)));
      const span = hypot(rivers[a] - rivers[a + KNOT.size], rivers[a + 1] - rivers[a + KNOT.size + 1], rivers[a + 2] - rivers[a + KNOT.size + 2]) / 8;
      const here = all((k) => at(k) + span * (rivers[a + KNOT.tx + k] - rivers[a + KNOT.size + KNOT.tx + k]));
      const left = normalize(cross(here, down));
      const shift = ((C.along - at(KNOT.phase)) * BEND.length * w) / cfg.radius;
      const aside = (C.across * free * BEND.swing * w) / cfg.radius;
      lay(c, all((k) => here[k] + down[k] * shift + left[k] * aside));
    });
    return rivers.slice(0, (list.length + arms.length) * RIVER_STRIDE);
  };

  /** Large rivers that bring much sand build land into the sea and split into arms. The others
   *  end in estuaries, which widen toward the sea. */
  function findDeltas(level: Float32Array, load: Float32Array, walk: Walk): Arm[] {
    const arms: Arm[] = [];
    list.forEach((c, idx) => {
      const r = drain.receiver[c];
      const w = half(flow[c]);
      if (r < 0 || !ocean[r] || w < MOUTH) return;
      const o = idx * RIVER_STRIDE;
      const STEPS = 30;
      const place = (t: number): Vec3 => normalize(all((k) => (1 - t) * (1 - t) * head(c, k) + 2 * t * (1 - t) * node(c, k) + t * t * tail(c, k)));
      // The first water that is not just a pond or a creek.
      const FROM = STEPS / 5;
      let coast = FROM - 1;
      for (let i = FROM, wet = 0; i <= STEPS && wet < 3; i++) {
        wet = walk(place(i / STEPS), i === FROM) < 0 ? wet + 1 : 0;
        if (wet === 0) coast = i;
      }
      if (coast < FROM || coast === STEPS) return;
      const shore = place((coast + 0.5) / STEPS);
      const out = sub(place((coast + 1) / STEPS), place(coast / STEPS));
      const ahead = normalize(out);
      const km = cfg.radius / 1000;
      const sands = chance(c * 7 + 3) < 0.35 + 0.5 * smoothstep(0.1, 0.5, load[c]) + 0.3 * smoothstep(200, 450, w);
      // Deep water swallows more sand than any river brings.
      let reach = Math.min(24, 4 + 0.045 * w);
      for (let i = 1; i <= 6; i++) {
        if (walk(normalize(addScaled(shore, ahead, (i * reach) / 6 / km)), false) > -160) continue;
        reach *= (i - 0.5) / 6;
        break;
      }
      if (!sands || reach < 2 || level[c] > 60) {
        for (let s = 0; s < RIVER_POINTS; s++) {
          const t = s / (RIVER_POINTS - 1);
          rivers[o + s * KNOT.size + KNOT.half] *= 1 + 1.6 * smoothstep(0.45, 1, (t * STEPS) / coast);
        }
        return;
      }
      // The river parts some way inland and ends there; its arms carry on.
      const wish = Math.min(26, reach * 1.1) / km;
      let parts = coast;
      while (parts > FROM && length(sub(shore, place(parts / STEPS))) < wish) parts--;
      const apex = place(parts / STEPS);
      const inland = length(sub(shore, apex));
      const far = inland + reach / km;
      const top = Math.min(level[c], 0.5 + 0.1 * far * km);
      curve(idx, all((k) => head(c, k)), all((k) => head(c, k) + (node(c, k) - head(c, k)) * (parts / STEPS)), apex);
      const down = normalize(sub(shore, apex));
      const side = normalize(cross(apex, down));
      const lean = chance(c * 5 + 1) < 0.5 ? -1 : 1;
      const count = w > 260 ? 5 : w > 130 ? 4 : 3;
      for (let k = 0; k < count; k++) {
        const hand = (k & 1 ? -1 : 1) * lean;
        const angle = (k === 0 ? 0.08 : k < 3 ? 0.36 : 0.74) * (0.8 + 0.4 * chance(c * 11 + k));
        const long = far * (k < 3 ? 1 : 0.85) * (0.88 + 0.24 * chance(c * 13 + k));
        const aim = (turn: number) => add(scale(down, cos(turn)), scale(side, hand * sin(turn)));
        const tip = (share: number) => normalize(addScaled(apex, aim(angle * share), long));
        // An arm that would end on dry land turns toward the sea.
        const share = k === 0 ? 1 : [1, 0.7].find((v) => walk(tip(v), true) < 0);
        if (!share) continue;
        const mid = normalize(addScaled(apex, aim(angle * share * 0.2), long * 0.5));
        const end = tip(share);
        const arm = list.length + arms.length;
        curve(arm, apex, mid, end);
        for (let s = 0; s < RIVER_POINTS; s++) rivers[arm * RIVER_STRIDE + s * KNOT.size + KNOT.half] = w * (k === 0 ? 0.7 : k < 3 ? 0.45 : 0.33) * (1 - 0.06 * s);
        arms.push({ idx: arm, of: c, top });
      }
    });
    return arms;
  }

  return { rivers, reachOf, list, mainUp, bend };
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
  const sum = new Float32Array(width * height * 4);
  const cnt = new Float32Array(width * height);
  // Many vertices lie exactly on a pixel boundary. The nudge sends them all the same way.
  const nudge = 1e-6;
  for (let c = 0; c < grid.count; c++) {
    const y = grid.pos[c * 3 + 1];
    const lon = atan2(grid.pos[c * 3], grid.pos[c * 3 + 2]);
    const u = Math.min(width - 1, Math.floor((lon / (2 * Math.PI) + 0.5) * width + nudge));
    const v = Math.min(height - 1, Math.floor((asin(clamp(y, -1, 1)) / Math.PI + 0.5) * height + nudge));
    const o = v * width + u;
    sum[o * 4] += saturate(climate.precipitation[c] / CLIMATE.rain);
    sum[o * 4 + 1] += smoothstep(-60, 60, z[c]);
    sum[o * 4 + 2] += saturate(Math.max(0, z[c]) / 6000);
    sum[o * 4 + 3] += saturate((climate.temperature[c] - CLIMATE.coldest) / CLIMATE.span);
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
      for (let k = 0; k < 4; k++) data[o * 4 + k] = Math.round((255 * sum[src * 4 + k]) / w);
    }
  }
  return { data, width, height };
}
