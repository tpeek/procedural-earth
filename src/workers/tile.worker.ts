/// <reference lib="webworker" />
import { mapFog } from '../world/fogMap';
import { makeKernel } from '../world/kernel';
import { mapShore } from '../world/shoreMap';
import { biomeName, LAPSE } from '../world/surface';
import { Terrain } from '../world/terrain';
import { buildTile } from '../world/tileBuilder';
import type { TileRequest, TileResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;
let terrain: Terrain | null = null;

self.onmessage = (e: MessageEvent<TileRequest>) => {
  const msg = e.data;
  if (msg.type === 'atlas') {
    terrain = new Terrain(msg.atlas, makeKernel(msg.kernel, msg.atlas));
    self.postMessage({ type: 'ready' } satisfies TileResponse);
    return;
  }
  if (!terrain) return;
  if (msg.type === 'tile') {
    const t0 = performance.now();
    const tile = buildTile(terrain, msg.key, msg.options);
    const res: TileResponse = { type: 'tile', id: msg.id, tile, ms: performance.now() - t0 };
    self.postMessage(res, [
      tile.position.buffer, tile.morph.buffer, tile.heights.buffer, tile.color.buffer, tile.data.buffer, tile.index.buffer,
      ...[tile.trees, tile.undergrowth].flatMap((t) => (t ? [t.place.buffer, t.look.buffer] : [])),
    ] as Transferable[]);
  } else if (msg.type === 'fog') {
    const result = mapFog(terrain, msg.dir);
    self.postMessage({ type: 'fog', id: msg.id, result } satisfies TileResponse, [result.data.buffer]);
  } else if (msg.type === 'shore') {
    const result = mapShore(terrain, msg.dir, msg.reach);
    self.postMessage({ type: 'shore', id: msg.id, result } satisfies TileResponse, [result.data.buffer]);
  } else {
    const s = terrain.evaluate(msg.dir[0], msg.dir[1], msg.dir[2], msg.spacing);
    const res: TileResponse = {
      type: 'probe', id: msg.id,
      result: {
        biome: biomeName(s), elevation: s.height, wet: s.wet, waterLevel: s.waterLevel,
        temperature: s.temperature - LAPSE * Math.max(0, s.surface), precipitation: s.precipitation,
      },
    };
    self.postMessage(res);
  }
};
