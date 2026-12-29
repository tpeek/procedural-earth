/** Moves points of interest from the macro atlas onto the ground people will see.
 *
 *  The atlas picks places on its own 40 km grid. Terrain then bends that grid and adds
 *  detail, so the summit or shore meant by the atlas can be tens of kilometres away. */
import { cos, sin } from '../core/exact';
import { enuBasis } from '../core/geo';
import { addScaled, normalize, type Vec3 } from '../core/math';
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
    out.push({ ...p, dir: search(terrain, near, 3_000, 90, 200, judge) ?? near });
  }
  return out;
}
