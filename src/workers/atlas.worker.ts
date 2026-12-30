/// <reference lib="webworker" />
import { buildAtlas } from '../world/atlas/buildAtlas';
import { compileKernel, makeKernel } from '../world/kernel';
import { settlePlaces } from '../world/places';
import { Terrain } from '../world/terrain';
import type { AtlasRequest, AtlasResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;
const post = (m: AtlasResponse, transfer: Transferable[] = []) => self.postMessage(m, transfer);

self.onmessage = (e: MessageEvent<AtlasRequest>) => {
  try {
    const kernel = compileKernel();
    const atlas = buildAtlas(e.data.config, (fraction, stage) => post({ type: 'progress', fraction, stage }), kernel);
    atlas.pois = settlePlaces(new Terrain(atlas, makeKernel(kernel, atlas)), atlas.pois);
    post({ type: 'done', atlas, kernel }, [
      atlas.fields.buffer, atlas.lake.buffer, atlas.first.buffer, atlas.passing.buffer, atlas.rivers.buffer,
      atlas.volcanoAt.buffer, atlas.volcanoes.buffer, atlas.climateMap.buffer,
    ] as Transferable[]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
