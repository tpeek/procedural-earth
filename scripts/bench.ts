/** Terrain generation cost per tile, at High quality, in WebAssembly and in TypeScript:
 *  `npm run bench`. Low Power Mode roughly doubles every number.
 *
 *  Each version runs in a process of its own, as each worker of the app holds only one. In
 *  one process they slow each other by half: the browser's compiler specialises the code
 *  around the kernel for whichever kind it has seen, and gives up when it has seen two. */
import { execFileSync } from 'node:child_process';
import { dirToFace } from '../src/core/cubeSphere';
import { latLonToDir } from '../src/core/geo';
import type { Vec3 } from '../src/core/math';
import { buildAtlas } from '../src/world/atlas/buildAtlas';
import { KNOT, RIVER_STRIDE } from '../src/world/atlas/format';
import { makeWorld } from '../src/world/config';
import { compileKernel, makeKernel } from '../src/world/kernel';
import { Terrain } from '../src/world/terrain';
import { buildTile, tileSize, type TileKey } from '../src/world/tileBuilder';

const RADIUS = 6_371_000;
const LEVELS = [2, 5, 6, 8, 11, 14, 17];
const RIVER_LEVELS = [8, 12];
const opt = { texels: 128, quads: 32 };

/** Milliseconds per tile: the levels above on ordinary ground, then those on a large river. */
function measure(kind: string): { atlas: number; tiles: number[] } {
  const t0 = performance.now();
  const atlas = buildAtlas(makeWorld('meridian'));
  const built = performance.now() - t0;
  const terrain = new Terrain(atlas, makeKernel(kind === 'wasm' ? compileKernel() : null, atlas));

  const over = (d: Vec3) => {
    const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
    return (level: number): TileKey => ({ face: f.face, level, ix: Math.floor((f.s * 0.5 + 0.5) * 2 ** level), iy: Math.floor((f.t * 0.5 + 0.5) * 2 ** level) });
  };
  const hills = over(latLonToDir((-14 * Math.PI) / 180, (92 * Math.PI) / 180));
  // Tiles crossed by rivers cost most: every sample measures its distance to the channel.
  const reaches = Array.from({ length: atlas.rivers.length / RIVER_STRIDE }, (_, i) => i * RIVER_STRIDE);
  const o = reaches.filter((r) => atlas.rivers[r + 2 * KNOT.size + KNOT.half] > 200)[40] + 2 * KNOT.size;
  const river = over(terrain.unwarp([atlas.rivers[o], atlas.rivers[o + 1], atlas.rivers[o + 2]]));

  for (let i = 0; i < 24; i++) buildTile(terrain, hills(3 + (i % 14)), opt);
  /** Best of three runs, so that a busy moment elsewhere does not count. */
  const time = (key: TileKey) => Math.min(...[0, 1, 2].map(() => {
    const t = performance.now();
    for (let i = 0; i < 4; i++) buildTile(terrain, key, opt);
    return (performance.now() - t) / 4;
  }));
  return { atlas: built, tiles: [...LEVELS.map((l) => time(hills(l))), ...RIVER_LEVELS.map((l) => time(river(l)))] };
}

const kind = process.argv[2];
if (kind) console.log(JSON.stringify(measure(kind)));
else {
  const [wasm, js] = ['wasm', 'js'].map((k) => JSON.parse(execFileSync(process.execPath, [...process.execArgv, process.argv[1], k], { encoding: 'utf8' })) as ReturnType<typeof measure>);
  console.log(`atlas ${wasm.atlas.toFixed(0)} ms`);
  const names = [...LEVELS.map((l) => `level ${String(l).padStart(2)}, ${(tileSize(RADIUS, l) / opt.texels).toFixed(1).padStart(7)} m`), ...RIVER_LEVELS.map((l) => `river, level ${String(l).padStart(2)}   `)];
  names.forEach((n, i) => console.log(`${n}  WebAssembly ${wasm.tiles[i].toFixed(1).padStart(5)} ms   TypeScript ${js.tiles[i].toFixed(1).padStart(5)} ms`));
}
