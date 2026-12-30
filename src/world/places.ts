/** Moves points of interest from the macro atlas onto the ground people will see.
 *
 *  The atlas picks places on its own 40 km grid. Terrain then bends that grid and adds
 *  detail, so the summit or shore meant by the atlas can be tens of kilometres away. */
import { atan2, cos, sin } from '../core/exact';
import { enuBasis } from '../core/geo';
import { addScaled, dot, normalize, sub, type Vec3 } from '../core/math';
import type { PoiKind, PointOfInterest } from './atlas/format';
import type { Terrain, TerrainSample } from './terrain';

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Higher is better. Null rejects the spot outright. */
type Judge = (s: TerrainSample) => number | null;

const dry = (s: TerrainSample) => !s.wet && s.height > 1;
const JUDGES: Partial<Record<PoiKind, Judge>> = {
  summit: (s) => (dry(s) ? s.height : null),
  canyon: (s) => (dry(s) ? s.riparian * 3 + s.mountain : null),
  island: (s) => (dry(s) ? 1 : null),
  coast: (s) => (dry(s) ? -Math.min(s.height, 400) : null),
  delta: (s) => (dry(s) ? s.riparian * 60 - Math.min(s.height, 400) : null),
  lake: (s) => (s.wet && s.waterLevel > 1 ? 1 : null),
  volcano: (s) => (dry(s) ? s.lava * 4000 + s.height : null),
  desert: (s) => (dry(s) ? s.dunes : null),
  forest: (s) => (dry(s) ? s.precipitation : null),
  glacier: (s) => (dry(s) ? s.height * 0.001 - s.temperature : null),
};

/** Best spot within `reach` metres, preferring near ones when scores tie. */
function search(terrain: Terrain, from: Vec3, reach: number, count: number, spacing: number, judge: Judge): Vec3 | null {
  const { east, north } = enuBasis(from);
  let best: Vec3 | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < count; i++) {
    const r = (reach * Math.sqrt(i / count)) / terrain.radius;
    const a = i * GOLDEN;
    const p = normalize(addScaled(addScaled(from, east, r * cos(a)), north, r * sin(a)));
    const raw = judge(terrain.evaluate(p[0], p[1], p[2], spacing));
    // Coarser scores make near-ties exact, and the first candidate, the nearer one, then wins.
    const s = raw === null ? null : Math.round(raw * 1e4) / 1e4;
    if (s !== null && s > bestScore) {
      bestScore = s;
      best = p;
    }
  }
  return best;
}

const BEARINGS = Array.from({ length: 24 }, (_, i) => (i / 24) * 2 * Math.PI);

/** Reads the ground around a place, at a bearing clockwise from north and a distance in metres. */
function around(terrain: Terrain, from: Vec3): { at: (bearing: number, metres: number) => Vec3; dry: (bearing: number, metres: number) => boolean } {
  const { east, north } = enuBasis(from);
  const at = (bearing: number, metres: number): Vec3 => {
    const r = metres / terrain.radius;
    return normalize(addScaled(addScaled(from, east, r * sin(bearing)), north, r * cos(bearing)));
  };
  return {
    at,
    dry: (bearing, metres) => {
      const p = at(bearing, metres);
      return dry(terrain.evaluate(p[0], p[1], p[2], 200));
    },
  };
}

/** The nearest shore of the lake that a point lies in. Large lakes reach beyond every edge of a view
 *  of their middle, which is then nothing but blue. */
function shoreOf(terrain: Terrain, lake: Vec3): Pick<PointOfInterest, 'dir' | 'facing'> | null {
  const { at, dry } = around(terrain, lake);
  const step = 1.08;
  for (let r = 2000; r < 250_000; r *= step) {
    for (const a of BEARINGS) {
      // Land that soon ends again is an island in the lake.
      if (![0, 1500, 4000, 8000].every((on) => dry(a, r + on))) continue;
      let [wet, land] = [r / step, r];
      for (let i = 0; i < 8; i++) {
        const mid = (wet + land) / 2;
        if (dry(a, mid)) land = mid;
        else wet = mid;
      }
      const dir = at(a, land);
      const { east, north } = enuBasis(dir);
      const back = sub(lake, dir);
      return { dir, facing: atan2(dot(back, east), dot(back, north)) };
    }
  }
  return null;
}

/** Larger islands fill any view of them, metres. */
const LARGE = 40_000;

/** Middle and size of the island that a point lies on, unless it is a large one. */
function outline(terrain: Terrain, from: Vec3): Pick<PointOfInterest, 'dir' | 'size'> | null {
  const { at, dry } = around(terrain, from);
  let [area, e, n] = [0, 0, 0];
  for (const a of BEARINGS) {
    let r = 200;
    while (r < 2 * LARGE && dry(a, r)) r *= 1.12;
    area += r * r;
    e += r * r * r * sin(a);
    n += r * r * r * cos(a);
  }
  const size = Math.sqrt(area / BEARINGS.length);
  if (size > LARGE) return null;
  const off = (2 / 3) * Math.sqrt(e * e + n * n) / area;
  const bearing = atan2(e, n);
  // The middle of a bay is no place to look at.
  return { dir: dry(bearing, off) ? at(bearing, off) : from, size };
}

export function settlePlaces(terrain: Terrain, pois: PointOfInterest[]): PointOfInterest[] {
  const out: PointOfInterest[] = [];
  for (const p of pois) {
    const at = terrain.unwarp(p.dir);
    const judge = JUDGES[p.kind];
    if (!judge) {
      out.push({ ...p, dir: at });
      continue;
    }
    const near = search(terrain, at, 45_000, 220, 1500, judge);
    // A place that no longer exists at ground scale is not worth flying to.
    if (!near) continue;
    const dir = search(terrain, near, 3_000, 90, 200, judge) ?? near;
    if (p.kind === 'lake') {
      const shore = shoreOf(terrain, dir);
      if (shore) out.push({ ...p, ...shore });
    } else if (p.kind === 'island') out.push({ ...p, dir, ...outline(terrain, dir) });
    // A volcano is looked at for its summit, wherever its island has its middle.
    else if (p.kind === 'volcano') out.push({ ...p, ...outline(terrain, dir), dir });
    else out.push({ ...p, dir });
  }
  return out;
}
