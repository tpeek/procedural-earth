import type { Atlas } from '../world/atlas/format';
import type { WorldConfig } from '../world/config';
import type { FogMap } from '../world/fogMap';
import type { ShoreMap } from '../world/shoreMap';
import type { TileData, TileKey, TileOptions } from '../world/tileBuilder';

export type AtlasRequest = { config: WorldConfig };
export type AtlasResponse =
  | { type: 'progress'; fraction: number; stage: string }
  /** `kernel` is the compiled arithmetic for the tile workers, or null where unsupported. */
  | { type: 'done'; atlas: Atlas; kernel: WebAssembly.Module | null }
  | { type: 'error'; message: string };

export interface ProbeResult {
  biome: string;
  elevation: number;
  wet: boolean;
  waterLevel: number;
  temperature: number;
  precipitation: number;
}

export type TileRequest =
  | { type: 'atlas'; atlas: Atlas; kernel: WebAssembly.Module | null }
  | { type: 'tile'; id: number; key: TileKey; options: TileOptions }
  | { type: 'probe'; id: number; dir: [number, number, number]; spacing: number }
  | { type: 'fog'; id: number; dir: [number, number, number] }
  | { type: 'shore'; id: number; dir: [number, number, number]; reach: number };

export type TileResponse =
  /** Sent once, after the planet has arrived. */
  | { type: 'ready' }
  | { type: 'tile'; id: number; tile: TileData; ms: number }
  | { type: 'probe'; id: number; result: ProbeResult }
  | { type: 'fog'; id: number; result: FogMap }
  | { type: 'shore'; id: number; result: ShoreMap };
