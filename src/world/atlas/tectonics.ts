/** Plates, continental crust and the relief that follows from how they move. */
import { cos, exp, hypot, pow, sin } from '../../core/exact';
import { angleBetween, bump, clamp, cross, dot, normalize, saturate, smoothstep, type Vec3 } from '../../core/math';
import { Rng, subSeed } from '../../core/rng';
import type { WorldConfig } from '../config';
import { fbm, ridged, warp3 } from '../noise';
import type { CubeGrid } from './grid';

export interface Volcano {
  dir: Vec3;
  /** Base radius in metres. */
  radius: number;
  /** Height above surroundings in metres. */
  height: number;
  /** 0 = extinct and eroded, 1 = fresh. */
  youth: number;
}

export interface Tectonics {
  /** Relief before erosion, metres relative to sea level. */
  elevation: Float32Array;
  /** Orogenic part of the relief, metres. */
  uplift: Float32Array;
  /** 0..1, how recently and strongly the crust has been deformed. */
  activity: Float32Array;
  /** Signed distance to the edge of continental crust in km, positive inland. */
  crustDistance: Float32Array;
  plate: Uint8Array;
  volcanoes: Volcano[];
}

interface Plate {
  center: Vec3;
  weight: number;
  /** Angular velocity vector; surface velocity is omega × p. */
  omega: Vec3;
}

function makePlates(rng: Rng, count: number): Plate[] {
  const plates: Plate[] = [];
  let guard = 0;
  while (plates.length < count) {
    const center = rng.direction();
    const spacing = guard++ < 400 ? 0.42 : 0.2;
    if (plates.some((p) => angleBetween(p.center, center) < spacing)) continue;
    const axis = rng.direction();
    const speed = rng.range(0.35, 1);
    plates.push({
      center,
      weight: rng.range(-0.12, 0.2),
      omega: [axis[0] * speed, axis[1] * speed, axis[2] * speed],
    });
  }
  return plates;
}

interface Blob {
  c: Vec3;
  r: number;
}

/** Continents are short random walks of overlapping cratons, which yields lobed,
 *  elongated masses with gulfs and peninsulas instead of round islands. */
function makeCratons(rng: Rng, count: number): Blob[] {
  const blobs: Blob[] = [];
  const anchors: Vec3[] = [];
  let guard = 0;
  while (anchors.length < count) {
    const c = rng.direction();
    if (Math.abs(c[1]) > 0.93 && rng.next() < 0.6) continue;
    const spacing = guard++ < 300 ? 0.72 : 0.35;
    if (anchors.some((a) => angleBetween(a, c) < spacing)) continue;
    anchors.push(c);
    const size = rng.range(0.55, 1.25);
    let p = c;
    let heading = rng.range(0, Math.PI * 2);
    const steps = 2 + rng.int(4);
    for (let i = 0; i < steps; i++) {
      const r = size * rng.range(0.17, 0.34) * (i === 0 ? 1.15 : 1);
      blobs.push({ c: p, r });
      heading += rng.range(-0.9, 0.9);
      const t1 = normalize(cross(p, Math.abs(p[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const t2 = cross(p, t1);
      const step = r * rng.range(0.9, 1.35);
      const cx = cos(heading) * step;
      const sx = sin(heading) * step;
      p = normalize([
        p[0] + t1[0] * cx + t2[0] * sx,
        p[1] + t1[1] * cx + t2[1] * sx,
        p[2] + t1[2] * cx + t2[2] * sx,
      ]);
    }
  }
  return blobs;
}

/** Assigns each vertex a plate and measures distance to, and closure rate at, boundaries. */
function plateField(
  grid: CubeGrid, cfg: WorldConfig, label: string, count: number, maxKm: number,
): { plate: Uint8Array; dist: Float32Array; source: Int32Array; closure: Float32Array; other: Uint8Array; plates: Plate[] } {
  const seed = subSeed(cfg.seed, label);
  const plates = makePlates(new Rng(seed), count);
  const n = grid.count;
  const plate = new Uint8Array(n);
  const other = new Uint8Array(n);
  const closure = new Float32Array(n);
  const dist = new Float32Array(n).fill(Infinity);
  const source = new Int32Array(n).fill(-1);
  const w = [0, 0, 0];
  const p: Vec3 = [0, 0, 0];
  for (let c = 0; c < n; c++) {
    p[0] = grid.pos[c * 3];
    p[1] = grid.pos[c * 3 + 1];
    p[2] = grid.pos[c * 3 + 2];
    warp3(p, 1.6, 5, 0.42, seed, w);
    const l = hypot(w[0], w[1], w[2]);
    let best = -9;
    let second = -9;
    let bi = 0;
    let si = 0;
    for (let k = 0; k < plates.length; k++) {
      const q = plates[k].center;
      const s = (w[0] * q[0] + w[1] * q[1] + w[2] * q[2]) / l + plates[k].weight;
      if (s > best) {
        second = best;
        si = bi;
        best = s;
        bi = k;
      } else if (s > second) {
        second = s;
        si = k;
      }
    }
    plate[c] = bi;
    other[c] = si;
    // Closing speed along the line joining the two plate centres.
    const a = plates[bi];
    const b = plates[si];
    const va = cross(a.omega, p);
    const vb = cross(b.omega, p);
    const ab: Vec3 = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
    const r = dot(ab, p);
    const dir = normalize([ab[0] - r * p[0], ab[1] - r * p[1], ab[2] - r * p[2]]);
    closure[c] = (va[0] - vb[0]) * dir[0] + (va[1] - vb[1]) * dir[1] + (va[2] - vb[2]) * dir[2];
  }
  for (let c = 0; c < n; c++) {
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      if (plate[b] !== plate[c]) {
        dist[c] = 0;
        source[c] = c;
        break;
      }
    }
  }
  grid.propagate(dist, source, (maxKm * 1000) / cfg.radius);
  return { plate, dist, source, closure, other, plates };
}

export function buildTectonics(grid: CubeGrid, cfg: WorldConfig): Tectonics {
  const n = grid.count;
  const km = cfg.radius / 1000;
  const seedCrust = subSeed(cfg.seed, 'crust');
  const seedRelief = subSeed(cfg.seed, 'relief');

  // Continental crust: cratons, bent and frayed by warped noise, cut at an area quantile.
  const cratons = makeCratons(new Rng(seedCrust), cfg.continentCount);
  const crust = new Float32Array(n);
  const w = [0, 0, 0];
  const p: Vec3 = [0, 0, 0];
  for (let c = 0; c < n; c++) {
    p[0] = grid.pos[c * 3];
    p[1] = grid.pos[c * 3 + 1];
    p[2] = grid.pos[c * 3 + 2];
    warp3(p, 1.9, 6, 0.44, seedCrust, w);
    let s = 0;
    for (const b of cratons) {
      const d = hypot(w[0] - b.c[0], w[1] - b.c[1], w[2] - b.c[2]) / b.r;
      if (d < 2.6) s += exp(-d * d * 1.1);
    }
    crust[c] =
      Math.min(s, 1.25) +
      0.62 * fbm(p[0], p[1], p[2], 3.1, 6, 0.6, seedCrust ^ 0x77) +
      0.34 * fbm(p[0], p[1], p[2], 11, 4, 0.6, seedCrust ^ 0x78);
  }
  const sorted = Float32Array.from(crust).sort();
  const cut = sorted[Math.floor(n * (1 - cfg.crustFraction))];

  const edge = new Float32Array(n).fill(Infinity);
  const edgeSrc = new Int32Array(n).fill(-1);
  for (let c = 0; c < n; c++) {
    const inside = crust[c] >= cut;
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[c * 8 + k];
      if (b < 0) break;
      if (crust[b] >= cut !== inside) {
        edge[c] = 0;
        edgeSrc[c] = c;
        break;
      }
    }
  }
  grid.propagate(edge, edgeSrc, 4);
  const crustDistance = new Float32Array(n);
  for (let c = 0; c < n; c++) crustDistance[c] = (crust[c] >= cut ? 1 : -1) * (edge[c] * km + 12);
  grid.smooth(crustDistance, 1);
  const outward = new Float32Array(n * 3);
  const softDistance = Float32Array.from(crustDistance);
  grid.smooth(softDistance, 10);
  grid.gradient(softDistance, outward);

  const modern = plateField(grid, cfg, 'plates', cfg.plateCount, 1800);
  // An older generation of plates leaves worn-down belts inside today's continents.
  const ancient = plateField(grid, cfg, 'paleoplates', Math.max(8, cfg.plateCount - 5), 900);

  const uplift = new Float32Array(n);
  const activity = new Float32Array(n);
  const floor = new Float32Array(n);
  const arc = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const x = grid.pos[c * 3];
    const y = grid.pos[c * 3 + 1];
    const z = grid.pos[c * 3 + 2];
    p[0] = x;
    p[1] = y;
    p[2] = z;
    const dc = crustDistance[c];
    const onCrust = smoothstep(-90, 60, dc);
    let up = 0;
    let act = 0;
    let deep = 0;

    // Along-strike variation: belts swell, pinch out and shift sideways.
    const strike = 0.35 + 0.95 * saturate(0.5 + 1.15 * fbm(x, y, z, 4.2, 4, 0.55, seedRelief));
    const wander = 150 * fbm(x, y, z, 7, 4, 0.55, seedRelief ^ 0x1d);

    if (modern.source[c] >= 0) {
      const src = modern.source[c];
      const d = Math.max(0, modern.dist[c] * km + wander * smoothstep(0, 200, modern.dist[c] * km));
      const conv = clamp(modern.closure[src] * 1.15, -1.2, 1.4);
      const srcCrust = smoothstep(-120, 40, crustDistance[src]);
      if (conv > 0) {
        const collision = onCrust * srcCrust;
        // Continental collision: a broad high belt with a plateau behind the front.
        up += collision * conv * strike * (4300 * bump(d, 90, 300) + 2300 * bump(d, 420, 520));
        act = Math.max(act, collision * conv * bump(d, 100, 560));
        // Ocean-ocean convergence: trench on one side, volcanic arc on the other.
        const oceanic = (1 - onCrust) * (1 - srcCrust);
        const overriding = modern.plate[c] > modern.other[src];
        if (overriding) {
          const chain = pow(ridged(x, y, z, 26, 3, 0.55, seedRelief ^ 0x3a), 1.4);
          arc[c] = Math.max(arc[c], oceanic * conv * bump(d, 170, 95));
          up += oceanic * conv * bump(d, 170, 110) * (1500 + 5200 * chain);
          act = Math.max(act, oceanic * conv * bump(d, 170, 150));
        } else {
          deep += oceanic * conv * 3600 * bump(d, 40, 75);
        }
      } else {
        const rift = onCrust * -conv;
        up += rift * strike * (780 * bump(d, 190, 130) - 620 * bump(d, 20, 70));
        act = Math.max(act, 0.5 * rift * bump(d, 100, 180));
        // Mid-ocean ridge.
        deep -= (1 - onCrust) * -conv * 1700 * exp(-d / 420);
      }
    }

    // Active margins: continents whose leading edge overrides ocean floor grow a cordillera.
    {
      const pl = modern.plates[modern.plate[c]];
      const v = cross(pl.omega, p);
      const ox = -outward[c * 3];
      const oy = -outward[c * 3 + 1];
      const oz = -outward[c * 3 + 2];
      const ol = hypot(ox, oy, oz) || 1;
      const lead = smoothstep(0.12, 0.62, (v[0] * ox + v[1] * oy + v[2] * oz) / ol);
      const inland = dc + wander * 0.6;
      const belt = lead * strike * smoothstep(20, 120, inland);
      up += belt * (3900 * bump(inland, 260, 190) + 1900 * bump(inland, 620, 420));
      act = Math.max(act, lead * bump(inland, 280, 380));
      arc[c] = Math.max(arc[c], lead * bump(inland, 280, 110) * onCrust);
      deep += lead * 2900 * bump(dc, -150, 80);
    }

    // Old, rounded belts.
    if (ancient.source[c] >= 0) {
      const src = ancient.source[c];
      const d = Math.max(0, ancient.dist[c] * km + wander);
      const conv = clamp(ancient.closure[src] * 1.2, 0, 1.2);
      up += onCrust * conv * strike * 1250 * bump(d, 60, 260);
      act = Math.max(act, 0.42 * onCrust * conv * bump(d, 60, 280));
    }

    uplift[c] = up * cfg.reliefScale;
    activity[c] = saturate(act);
    floor[c] = deep;
  }

  // Base relief: shelf, coastal plain, interior swells; slope, rise and abyssal plain offshore.
  const elevation = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const x = grid.pos[c * 3];
    const y = grid.pos[c * 3 + 1];
    const z = grid.pos[c * 3 + 2];
    const d = crustDistance[c];
    const act = activity[c];
    const swell = fbm(x, y, z, 4.6, 6, 0.55, seedRelief ^ 0x91);
    const broad = fbm(x, y, z, 2.1, 3, 0.5, seedRelief ^ 0xb7);
    let e: number;
    if (d >= 0) {
      const shelf = (55 + 330 * smoothstep(-0.25, 0.45, broad)) * (1 - 0.7 * act);
      const t = d / shelf;
      e = t < 1 ? -170 + 175 * pow(t, 0.7) : 5 + 330 * (1 - exp(-(d - shelf) / 620));
      const interior = smoothstep(0.3, 1.8, t);
      e += swell * (210 + 420 * interior) + broad * 260 * interior;
    } else {
      const slope = smoothstep(0, 150 + 60 * swell, -d);
      const far = smoothstep(100, 900, -d);
      e = -170 - 3700 * slope - 900 * far + swell * (120 + 780 * far) - floor[c];
    }
    elevation[c] = e + uplift[c];
  }

  // Hotspots leave chains of ever older, lower volcanoes along the plate's motion.
  const rng = new Rng(subSeed(cfg.seed, 'volcanoes'));
  const volcanoes: Volcano[] = [];
  const hotspots = 9 + rng.int(6);
  for (let h = 0; h < hotspots; h++) {
    let q = rng.direction();
    const id = nearestVertex(grid, q);
    const omega = modern.plates[modern.plate[id]].omega;
    const steps = 3 + rng.int(7);
    let size = rng.range(0.7, 1.25);
    for (let i = 0; i < steps; i++) {
      const v = cross(omega, q);
      const vl = hypot(v[0], v[1], v[2]) || 1;
      const site = nearestVertex(grid, q);
      const base = elevation[site];
      const radius = rng.range(38_000, 72_000) * size;
      const target = base < 0 ? -base + rng.range(600, 4100) * size * (1 - i / (steps + 1)) : rng.range(1200, 3000) * size;
      volcanoes.push({ dir: q, radius: base < 0 ? radius * 1.35 : radius * 0.8, height: target, youth: 1 - i / steps });
      const hop = rng.range(0.012, 0.026);
      const j = 0.35;
      q = normalize([
        q[0] + (v[0] / vl) * hop + rng.range(-j, j) * hop,
        q[1] + (v[1] / vl) * hop + rng.range(-j, j) * hop,
        q[2] + (v[2] / vl) * hop + rng.range(-j, j) * hop,
      ]);
      size *= rng.range(0.82, 0.96);
    }
  }
  // Arc volcanoes, thinned so neighbours keep realistic spacing.
  const order = Array.from({ length: 5200 }, () => rng.int(n));
  for (const c of order) {
    if (arc[c] < 0.34 || volcanoes.length >= 420) continue;
    const q: Vec3 = [grid.pos[c * 3], grid.pos[c * 3 + 1], grid.pos[c * 3 + 2]];
    const near = 0.0125;
    if (volcanoes.some((o) => Math.abs(o.dir[0] - q[0]) < near && Math.abs(o.dir[1] - q[1]) < near && Math.abs(o.dir[2] - q[2]) < near)) continue;
    const base = elevation[c];
    const youth = rng.range(0.25, 1);
    volcanoes.push(
      base < 0
        ? { dir: q, radius: rng.range(24_000, 46_000), height: -base + rng.range(300, 2300), youth }
        : { dir: q, radius: rng.range(13_000, 26_000), height: rng.range(900, 2600), youth },
    );
  }

  return { elevation, uplift, activity, crustDistance, plate: modern.plate, volcanoes };
}

export function nearestVertex(grid: CubeGrid, d: Vec3): number {
  // Greedy descent on the neighbour graph from a coarse start.
  let best = 0;
  let bd = -2;
  const step = Math.max(1, Math.floor(grid.count / 600));
  for (let c = 0; c < grid.count; c += step) {
    const s = d[0] * grid.pos[c * 3] + d[1] * grid.pos[c * 3 + 1] + d[2] * grid.pos[c * 3 + 2];
    if (s > bd) {
      bd = s;
      best = c;
    }
  }
  for (;;) {
    let moved = false;
    for (let k = 0; k < 8; k++) {
      const b = grid.nbr[best * 8 + k];
      if (b < 0) break;
      const s = d[0] * grid.pos[b * 3] + d[1] * grid.pos[b * 3 + 1] + d[2] * grid.pos[b * 3 + 2];
      if (s > bd) {
        bd = s;
        best = b;
        moved = true;
      }
    }
    if (!moved) return best;
  }
}
