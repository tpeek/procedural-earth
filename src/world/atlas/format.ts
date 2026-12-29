/** What the atlas holds and how it is laid out, for everything that reads it. */
import type { Vec3 } from '../../core/math';
import type { WorldConfig } from '../config';

/** Interleaved channels stored per atlas vertex. */
export const CH = {
  elevation: 0,
  mountain: 1,
  temperature: 2,
  precipitation: 3,
  gradX: 4,
  gradY: 5,
  gradZ: 6,
  /** Height above a lake's level up to which the ground is salty, or 0. */
  salt: 7,
} as const;
export const CHANNELS = 8;

/** Rivers as polylines: RIVER_POINTS samples of (x, y, z, level, halfWidth) per reach. */
export const RIVER_POINTS = 6;
export const RIVER_STRIDE = RIVER_POINTS * 5;

/** The lake level of vertices without a lake. */
export const NO_LAKE = -1e5;

export type PoiKind =
  | 'summit' | 'volcano' | 'island' | 'coast' | 'canyon' | 'lake' | 'delta' | 'desert' | 'glacier' | 'forest';

export interface PointOfInterest {
  kind: PoiKind;
  dir: Vec3;
  score: number;
}

export interface Atlas {
  config: WorldConfig;
  R: number;
  /** 6 faces × (R+3)² vertices × CHANNELS, with a one-vertex skirt per face. */
  fields: Float32Array;
  /** Same layout, one channel: lake surface level or NO_LAKE. */
  lake: Float32Array;
  /** Same layout: index of the river reach through this vertex, or -1. */
  reach: Int32Array;
  rivers: Float32Array;
  /** Same layout, two channels: nearest volcano indices or -1. */
  volcanoAt: Int16Array;
  /** 6 floats per volcano: direction, radius, height, youth. */
  volcanoes: Float32Array;
  /** Equirectangular RGBA8 climate summary for cloud generation. */
  climateMap: Uint8Array;
  climateWidth: number;
  climateHeight: number;
  pois: PointOfInterest[];
  landFraction: number;
}
