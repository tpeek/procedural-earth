/** Checks that a seed gives the same planet in Chrome, Firefox and Safari's engine, and that
 *  each builds the same tiles with its noise in WebAssembly as in TypeScript:
 *  tsx scripts/same-world.ts [seed …]
 *  Every bit has to agree, which works because `src/core/exact.ts` replaces the functions that
 *  browsers round differently. */
import { dirToFace } from '../src/core/cubeSphere';
import { TREE_LEVEL } from '../src/world/trees';
import { UNDERGROWTH_LEVEL } from '../src/world/undergrowth';
import { BASE, openBrowser } from './browser';

const seeds = process.argv.length > 2 ? process.argv.slice(2) : ['meridian', 'second world', 'zephyr', '42'];
const engines = ['chrome', 'firefox', 'webkit'];

/** 300 directions spread evenly. Worked out here, once, so that every browser gets the same. */
const PLACES = Array.from({ length: 300 }, (_, i) => {
  const y = 1 - (2 * i + 1) / 300, t = i * 2.399963, c = Math.sqrt(1 - y * y);
  return [c * Math.cos(t), y, c * Math.sin(t)];
});
/** Runs in the page: a hash of every atlas array, the destinations, and the ground there. */
const FINGERPRINT = `(async () => {
  const { atlas, pool } = window.__earth.engine.world;
  const hashes = {};
  for (const [name, v] of Object.entries(atlas)) {
    if (!ArrayBuffer.isView(v)) continue;
    const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
    hashes[name] = h >>> 0;
  }
  const probes = ${JSON.stringify(PLACES)}.map((d) => pool.probe(d, 5));
  return { hashes, pois: atlas.pois.map((p) => [p.kind, ...p.dir]), ground: (await Promise.all(probes)).map((p) => [p.elevation, p.biome]) };
})()`;
/** A hash of nine finished tiles, from orbit to the ground. */
const TILES = `(async () => {
  const { pool } = window.__earth.engine.world;
  const jobs = [0, 3, 6, 7, 9, 11, 13, 15, 17].map((level) => new Promise((done) => {
    const n = 2 ** level;
    pool.requestTile({ face: level % 6, level, ix: Math.floor(0.37 * n), iy: Math.floor(0.58 * n) }, { texels: 128, quads: 32 }, (t) => {
      let h = 2166136261;
      const plants = t.undergrowth ? [t.undergrowth.place, t.undergrowth.look] : [];
      for (const v of [t.position, t.morph, t.heights, t.index, t.color, t.data, ...plants]) {
        const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
      }
      done(h >>> 0);
    });
  }));
  return (await Promise.all(jobs)).join(' ');
})()`;
/** The tiles that carry the trees and the undergrowth at each of those places. */
const WOODED = PLACES.map((d) => [TREE_LEVEL, UNDERGROWTH_LEVEL].map((level) => {
  const f = dirToFace(d[0], d[1], d[2], { face: 0, s: 0, t: 0 });
  const n = 2 ** level;
  return { face: f.face, level, ix: Math.floor((f.s * 0.5 + 0.5) * n), iy: Math.floor((f.t * 0.5 + 0.5) * n) };
}));
/** Trees and undergrowth with their hashes, for the first four places that lie in a forest. */
const TREES = `(async () => {
  const { pool } = window.__earth.engine.world;
  const places = ${JSON.stringify(PLACES)}, keys = ${JSON.stringify(WOODED)};
  const biomes = await Promise.all(places.map((d) => pool.probe(d, 5)));
  const woods = keys.filter((_, i) => /forest/i.test(String(biomes[i].biome))).slice(0, 4).flat();
  const jobs = woods.map((key) => new Promise((done) => pool.requestTile(key, { texels: 128, quads: 32 }, (t) => {
    const plants = t.trees ?? t.undergrowth;
    if (!plants) return done([0, 0]);
    let h = 2166136261;
    for (const v of [plants.place, plants.look]) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
    }
    done([plants.look.length / 4, h >>> 0]);
  })));
  return Promise.all(jobs);
})()`;
interface Print { hashes: Record<string, number>; pois: [string, number, number, number][]; ground: [number, unknown][] }

/** Names the step that got stuck instead of waiting for ever. */
function within<T>(what: string, job: Promise<unknown>, seconds = 60): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`${what}: nothing after ${seconds} s`)), seconds * 1000); });
  return (Promise.race([job, late]) as Promise<T>).finally(() => clearTimeout(timer));
}

const prints = await Promise.all(engines.map(async (name) => {
  const browser = await openBrowser(name);
  const open = async (seed: string, query = '') => {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
    await page.goto(`${BASE}?inspect${query}#seed=${encodeURIComponent(seed)}`);
    await page.waitForFunction('window.__earth && window.__earth.engine.world && window.__earth.engine.world.pool.size > 0', null, { timeout: 60_000 });
    return page;
  };
  const out: Print[] = [];
  const tiles: string[] = [];
  const trees: [number, number][][] = [];
  for (const seed of seeds) {
    const page = await open(seed);
    out.push(await within<Print>(`${name}, atlas of "${seed}"`, page.evaluate(FINGERPRINT)));
    tiles.push(await within<string>(`${name}, tiles of "${seed}"`, page.evaluate(TILES)));
    trees.push(await within<[number, number][]>(`${name}, trees of "${seed}"`, page.evaluate(TREES)));
    await within(`${name}, closing "${seed}"`, page.close());
  }
  const reference = await open(seeds[0], '&kernel=js');
  const plain = `${await within(`${name}, reference tiles`, reference.evaluate(TILES))} ${JSON.stringify(await within(`${name}, reference trees`, reference.evaluate(TREES)))}`;
  await within(`${name}, closing`, browser.close());
  return { out, tiles, trees, plain };
}));

let failures = 0;
prints.forEach(({ tiles, trees, plain: js }, e) => {
  const wasm = `${tiles[0]} ${JSON.stringify(trees[0])}`;
  if (wasm !== js) failures++;
  console.log(`${wasm === js ? 'pass' : 'FAIL'}  ${engines[e]} builds the same tiles in WebAssembly as in TypeScript`);
});
seeds.forEach((seed, s) => {
  const a = prints[0].out[s];
  for (let e = 1; e < engines.length; e++) {
    const b = prints[e].out[s];
    const arrays = Object.keys(a.hashes).filter((k) => a.hashes[k] !== b.hashes[k]);
    const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
    const apart = [
      ...arrays,
      ...(same(a.pois, b.pois) ? [] : ['destinations']),
      ...(same(a.ground, b.ground) ? [] : ['ground']),
      ...(prints[0].tiles[s] === prints[e].tiles[s] ? [] : ['tiles']),
      ...(same(prints[0].trees[s], prints[e].trees[s]) ? [] : ['plants']),
    ];
    const planted = prints[e].trees[s].reduce((sum, [n]) => sum + n, 0);
    if (!planted) apart.push('plants missing');
    if (apart.length) failures++;
    console.log(`${apart.length ? 'FAIL' : 'pass'}  "${seed}" is the same in ${engines[e]} as in chrome  (${apart.length ? `these differ: ${apart.join(', ')}` : `${a.pois.length} destinations, ${a.ground.length} places, 9 tiles, ${planted} plants, every bit`})`);
  }
});
process.exit(failures ? 1 : 0);
