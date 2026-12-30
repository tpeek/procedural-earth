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

/** Rivers as polylines, one per reach, with this many points each. */
export const RIVER_POINTS = 6;
/** What each of these points holds. The line is the axis of the river's valley; `meander.ts`
 *  bends the river around it. */
export const KNOT = {
  x: 0, y: 1, z: 2, level: 3,
  /** Half the river's width, metres. */
  half: 4,
  /** Direction downstream. */
  tx: 5, ty: 6, tz: 7,
  /** Grows by one from bend to bend. */
  phase: 8,
  /** How freely the river swings, 0..1, and how much it is split into several channels. */
  loose: 9, split: 10,
  /** How much of its fall it takes in steps, 0..1, and how firmly it builds land into the sea. */
  fall: 11, built: 12,
  size: 13,
} as const;
export const RIVER_STRIDE = RIVER_POINTS * KNOT.size;

/** The lake level of vertices without a lake. */
export const NO_LAKE = -1e5;

export type PoiKind =
  | 'summit' | 'volcano' | 'island' | 'coast' | 'canyon' | 'lake' | 'delta' | 'desert' | 'glacier' | 'forest';

export interface PointOfInterest {
  kind: PoiKind;
  dir: Vec3;
  score: number;
  /** Of a small island, the radius of a circle with the same area, in metres. */
  size?: number;
  /** On the shore of a lake, the way across the water, in radians clockwise from north. */
  facing?: number;
}

export interface Atlas {
  config: WorldConfig;
  R: number;
  /** 6 faces × (R+3)² vertices × CHANNELS, with a one-vertex skirt per face. */
  fields: Float32Array;
  /** Same layout, one channel: lake surface level or NO_LAKE. */
  lake: Float32Array;
  /** Rivers that can shape the ground, by cell: see `findPassing`. */
  first: Int32Array;
  passing: Int32Array;
  rivers: Float32Array;
  /** Same layout, two channels: nearest volcano indices or -1. */
  volcanoAt: Int16Array;
  /** 6 floats per volcano: direction, radius, height, youth. */
  volcanoes: Float32Array;
  /** Equirectangular RGBA8 climate summary for clouds and weather: rain, share of land, height and
   *  temperature. See `climateAt`. */
  climateMap: Uint8Array;
  climateWidth: number;
  climateHeight: number;
  pois: PointOfInterest[];
  landFraction: number;
}
