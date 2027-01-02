import { beforeAll, describe, expect, it } from 'vitest';
import { dirToFace } from '../src/core/cubeSphere';
import { KNOT, RIVER_STRIDE } from '../src/world/atlas/format';
import { add, addScaled, cross, dot, length, normalize, sub, type Vec3 } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { biomeName } from '../src/world/surface';
import { Terrain } from '../src/world/terrain';
import { buildTile, type TileData, type TileKey } from '../src/world/tileBuilder';
import { VARIANTS } from '../src/world/trees';
import { COVER, COVERS, isRock, LOG_HALF, MAX_UNDERGROWTH, REEDS, UNDERGROWTH_LEVEL } from '../src/world/undergrowth';
import { alongAxis, hashArray, smallAtlas } from './fixtures';

const options = { texels: 128, quads: 32 };
const atlas = smallAtlas('meridian');
const terrain = new Terrain(atlas, makeKernel(compileKernel(), atlas));
const keyAt = (d: Vec3, level = UNDERGROWTH_LEVEL): TileKey => {
  const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
  const n = 2 ** level;
  return { face: f.face, level, ix: Math.floor((f.s * 0.5 + 0.5) * n), iy: Math.floor((f.t * 0.5 + 0.5) * n) };
};
const count = (t: TileData) => (t.undergrowth ? t.undergrowth.look.length / 4 : 0);
const kindOf = (t: TileData, k: number) => Math.floor(t.undergrowth!.look[k * 4 + 3] / VARIANTS);

/** Tiles by the landscape at their middle. */
const tiles = new Map<string, TileData[]>();
beforeAll(() => {
  const rng = new Rng(9);
  for (let k = 0; k < 900; k++) {
    const d = normalize([rng.gauss(), rng.gauss() * 0.9, rng.gauss()]);
    const v = terrain.evaluate(d[0], d[1], d[2], 5);
    if (v.height < v.waterLevel) continue;
    const name = biomeName(v);
    const list = tiles.get(name) ?? [];
    if (list.length >= 12) continue;
    list.push(buildTile(terrain, keyAt(d), options));
    tiles.set(name, list);
  }
}, 60_000);
const all = () => [...tiles.values()].flat();
/** Plants of these kinds on an average tile. */
const mean = (name: string, ...kinds: number[]) => {
  const of = tiles.get(name)!;
  let n = 0;
  for (const t of of) for (let k = 0; k < count(t); k++) if (kinds.includes(kindOf(t, k))) n++;
  return n / of.length;
};
const PLANTS = [COVER.bush, COVER.heath, COVER.scrub, COVER.fern];

describe('undergrowth', () => {
  it('gives each landscape its own', () => {
    expect(mean('Tropical rainforest', COVER.fern)).toBeGreaterThan(20);
    expect(mean('Tropical rainforest', COVER.scrub, COVER.heath)).toBeLessThan(2);
    expect(mean('Tundra', COVER.heath)).toBeGreaterThan(20);
    expect(mean('Tundra', COVER.fern, COVER.scrub)).toBeLessThan(2);
    expect(mean('Semi-desert', COVER.scrub)).toBeGreaterThan(10);
    expect(mean('Desert', ...PLANTS)).toBeLessThan(mean('Semi-desert', ...PLANTS));
    expect(mean('Desert', COVER.fern, COVER.bush)).toBeLessThan(1);
  });

  it('leaves ice bare', () => {
    const iced = tiles.get('Ice sheet')!.filter((t) => t.color.every((v, i) => i % 4 < 3 || v > 0.92 * 255));
    expect(iced.length).toBeGreaterThan(2);
    for (const t of iced) expect(count(t)).toBe(0);
  });

  it('leaves room between the plants', () => {
    for (const t of all()) expect(count(t)).toBeLessThan(0.8 * MAX_UNDERGROWTH);
  });

  it('stands everything on the triangles that are drawn', () => {
    let seen = 0;
    for (const t of all()) {
      const Q = options.quads;
      const V = Q + 1;
      const at = (i: number, j: number): Vec3 => [0, 1, 2].map((q) => t.position[(j * V + i) * 3 + q]) as Vec3;
      const up = normalize(t.center);
      const { place } = t.undergrowth ?? { place: new Float32Array() };
      for (let k = 0; k < count(t); k += 41) {
        const p: Vec3 = [place[k * 4], place[k * 4 + 1], place[k * 4 + 2]];
        // The square it is in: the one whose sides all have it on their inner side, seen from above.
        let off = Infinity;
        for (let j = 0; j < Q && off > 1e-3; j++) {
          for (let i = 0; i < Q && off > 1e-3; i++) {
            const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
            if (length(sub(p, a)) > 8) continue;
            for (const [u, v, w] of [[a, b, c], [d, c, b], [a, b, d], [a, d, c]] as const) {
              const n = normalize(cross(sub(v, u), sub(w, u)));
              const inside = [[u, v], [v, w], [w, u]].every(([e, f]) => dot(cross(sub(f, e), sub(p, e)), up) * dot(n, up) >= -1e-2);
              if (inside) off = Math.min(off, Math.abs(dot(sub(p, u), n)));
            }
          }
        }
        expect(off).toBeLessThan(5e-3);
        expect(place[k * 4 + 3]).toBeGreaterThan(0.1);
        expect(place[k * 4 + 3]).toBeLessThan(3.5);
        expect(kindOf(t, k)).toBeLessThan(COVERS);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it('keeps out of the water', () => {
    for (const t of all()) {
      const { place } = t.undergrowth ?? { place: new Float32Array() };
      for (let k = 0; k < count(t); k += 29) {
        if (kindOf(t, k) === COVER.reed) continue;
        const d = normalize([t.center[0] + place[k * 4], t.center[1] + place[k * 4 + 1], t.center[2] + place[k * 4 + 2]]);
        const g = terrain.evaluate(d[0], d[1], d[2], 0.6);
        expect(g.height).toBeGreaterThan(g.waterLevel - 0.3);
      }
    }
  });

  it('is the same in both kernels, whatever was built before', () => {
    const js = new Terrain(atlas);
    for (const name of ['Tropical rainforest', 'Semi-desert', 'Tundra']) {
      const a = tiles.get(name)!.find((t) => count(t) > 10)!;
      const b = buildTile(js, a.key, options);
      expect(hashArray(b.undergrowth!.place)).toBe(hashArray(a.undergrowth!.place));
      expect(hashArray(b.undergrowth!.look)).toBe(hashArray(a.undergrowth!.look));
    }
  });

  it('lets reeds grow along fresh and quiet water only', () => {
    let [reeds, others, shores] = [0, 0, 0];
    /** Water at a place: 0 for none, 1 for a river or a lake, 2 for the sea. */
    const water = (d: Vec3) => {
      const v = terrain.evaluate(d[0], d[1], d[2], 0.6);
      return v.wet ? (v.waterLevel > 0.01 ? 1 : 2) : 0;
    };
    for (let o = 0; o < atlas.rivers.length; o += RIVER_STRIDE * 5) {
      // From the middle of the river to its bank.
      let wet = normalize(terrain.unwarp(alongAxis(atlas, o, 1)[0]));
      const side = normalize(cross(wet, [atlas.rivers[o + KNOT.tx], atlas.rivers[o + KNOT.ty], atlas.rivers[o + KNOT.tz]]));
      let land = normalize(addScaled(wet, side, (3 * atlas.rivers[o + KNOT.half] + 20) / terrain.radius));
      if (water(wet) !== 1 || water(land)) continue;
      for (let k = 0; k < 12; k++) {
        const middle = normalize(add(wet, land));
        if (water(middle)) wet = middle;
        else land = middle;
      }
      const t = buildTile(terrain, keyAt(land), options);
      shores++;
      for (let k = 0; k < count(t); k++) {
        if (kindOf(t, k) !== COVER.reed) { others++; continue; }
        reeds++;
        if (reeds % 7) continue;
        const { place } = t.undergrowth!;
        const at = normalize([t.center[0] + place[k * 4], t.center[1] + place[k * 4 + 1], t.center[2] + place[k * 4 + 2]]);
        const g = terrain.evaluate(at[0], at[1], at[2], 0.6);
        const above = g.height - g.waterLevel;
        // The rule looks at the corner of a sample, up to 0.6 m away.
        expect(above).toBeGreaterThan(-REEDS.deep - 0.5);
        expect(above).toBeLessThan(REEDS.high + 0.7);
        expect(g.salt).toBeLessThan(0.5);
      }
    }
    expect(shores).toBeGreaterThan(20);
    expect(reeds).toBeGreaterThan(300);
    expect(others).toBeGreaterThan(reeds / 20);
    // Away from the water there are none.
    for (const t of all()) if (t.dry) for (let k = 0; k < count(t); k++) expect(kindOf(t, k)).not.toBe(COVER.reed);
  });

  it('lays fallen trunks flat on the floor of woods', () => {
    const woods = ['Tropical rainforest', 'Temperate forest', 'Boreal forest', 'Temperate rainforest'].filter((n) => tiles.has(n));
    expect(woods.length).toBeGreaterThan(1);
    for (const name of woods) expect(mean(name, COVER.log), name).toBeGreaterThan(3);
    expect(mean('Tundra', COVER.log) + mean('Desert', COVER.log) + mean('Semi-desert', COVER.log)).toBeLessThan(1);
    let seen = 0;
    for (const t of all()) {
      const V = options.quads + 1;
      const up = normalize(t.center);
      const east = normalize(cross([0, 1, 0], up));
      const north = cross(up, east);
      const { place, look } = t.undergrowth ?? { place: new Float32Array(), look: new Uint8Array() };
      for (let k = 0; k < count(t); k++) {
        if (kindOf(t, k) !== COVER.log) continue;
        // The way the shaders turn it: see `turnOf` in treeMaterial.ts.
        const turn = ((look[k * 4 + 3] % 16) / 16) * 2 * Math.PI;
        const foot: Vec3 = [place[k * 4], place[k * 4 + 1], place[k * 4 + 2]];
        for (const side of [-1, 1]) {
          const far = side * LOG_HALF * place[k * 4 + 3];
          const end = foot.map((v, q) => v + far * (Math.cos(turn) * east[q] + Math.sin(turn) * north[q])) as Vec3;
          // The ground there, as high as the corners of the mesh around it.
          let [low, high, near] = [Infinity, -Infinity, 0];
          for (let i = 0; i < V * V; i++) {
            const off = sub([t.position[i * 3], t.position[i * 3 + 1], t.position[i * 3 + 2]], end);
            const h = dot(off, up);
            if (length(off.map((v, q) => v - h * up[q]) as Vec3) > 2.6) continue;
            low = Math.min(low, h);
            high = Math.max(high, h);
            near++;
          }
          expect(near).toBeGreaterThan(0);
          expect(low).toBeLessThan(0.3);
          expect(high).toBeGreaterThan(-0.3);
          seen++;
        }
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it('lets flowers grow in mild and damp meadows, not in deserts or on ice', () => {
    const bloom = (name: string) => tiles.get(name)!.reduce((a, t) => a + t.bloom, 0) / tiles.get(name)!.length;
    expect(bloom('Grassland')).toBeGreaterThan(0.6);
    expect(bloom('Desert')).toBeLessThan(0.05);
    expect(bloom('Ice sheet')).toBeLessThan(0.05);
    for (const t of all()) expect(t.bloom >= 0 && t.bloom <= 1).toBe(true);
  });

  it('belongs to the finest tiles only', () => {
    const t = tiles.get('Tropical rainforest')![0];
    expect(buildTile(terrain, keyAt(normalize(t.center), UNDERGROWTH_LEVEL - 1), options).undergrowth).toBeNull();
  });

  it('scatters rocks in rough country, most of them small', () => {
    const sizes: number[] = [];
    for (const t of all()) for (let k = 0; k < count(t); k++) if (isRock(kindOf(t, k))) sizes.push(t.undergrowth!.place[k * 4 + 3]);
    expect(sizes.length).toBeGreaterThan(200);
    expect(sizes.filter((s) => s < 0.7).length / sizes.length).toBeGreaterThan(0.6);
  });
});
