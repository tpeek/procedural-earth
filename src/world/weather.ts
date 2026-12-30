/** The weather as far as the climate decides it: how clear the air is, whether rain or snow falls,
 *  and at which hours fog lies in the valleys. Where it rains is up to the clouds; see
 *  `render/weather/`. */
import { enuBasis } from '../core/geo';
import { asin, atan2 } from '../core/exact';
import { clamp, dot, lerp, saturate, smoothstep, type Vec3 } from '../core/math';
import type { Atlas } from './atlas/format';

export interface LocalClimate {
  /** Annual precipitation, metres. */
  rain: number;
  /** Mean annual temperature at sea level, °C. */
  warmth: number;
}

/** How the climate map holds its numbers in bytes. */
export const CLIMATE = { rain: 2.5, coldest: -45, span: 85 } as const;

/** Reads the climate map between its pixels. */
export function climateAt({ climateMap: map, climateWidth: w, climateHeight: h }: Pick<Atlas, 'climateMap' | 'climateWidth' | 'climateHeight'>, dir: Vec3): LocalClimate {
  const x = (atan2(dir[0], dir[2]) / (2 * Math.PI) + 0.5) * w - 0.5;
  const y = clamp((asin(clamp(dir[1], -1, 1)) / Math.PI + 0.5) * h - 0.5, 0, h - 1);
  const i = Math.floor(x);
  const j = Math.min(h - 2, Math.floor(y));
  const at = (channel: number) => {
    const px = (a: number, b: number) => map[(b * w + ((a + w) % w)) * 4 + channel] / 255;
    return lerp(lerp(px(i, j), px(i + 1, j), x - i), lerp(px(i, j + 1), px(i + 1, j + 1), x - i), y - j);
  };
  return { rain: at(0) * CLIMATE.rain, warmth: CLIMATE.coldest + at(3) * CLIMATE.span };
}

/** How many times as much haze as the clearest air the lowest kilometres hold. Warm air carries more
 *  water, and droplets swell in it: rainforests are milky, deserts and ice clear. */
export function haziness({ rain, warmth }: LocalClimate): number {
  const damp = smoothstep(0.15, 1.9, rain);
  return 1 + 21 * damp * (0.22 + 0.78 * smoothstep(-8, 26, warmth));
}

/** How much fog the hour allows, 0..1. It gathers through the night, is thickest at sunrise and lifts
 *  as the sun climbs. up and sun are unit vectors. */
export function fogHour(up: Vec3, sun: Vec3): number {
  const height = dot(up, sun);
  const level = Math.sqrt(Math.max(1e-9, 1 - sun[1] * sun[1]));
  const east = dot(enuBasis(up).east, sun) / level;
  // How high the sun gets here today. Where that is not much, as in winter, less has to do.
  const noon = level * Math.sqrt(Math.max(0, 1 - up[1] * up[1])) + sun[1] * up[1];
  const morning = 1 - smoothstep(0.45, 0.95, height / Math.max(0.35, noon));
  const evening = 0.75 * smoothstep(0.02, -0.4, height);
  return lerp(evening, morning, smoothstep(-0.5, 0.2, east));
}

/** Depth of the fog in metres above a valley floor, at its thickest hour. relief is how far the land
 *  around rises above that floor, temperature that of the floor itself. */
export function fogDepth(relief: number, rain: number, temperature: number, water: number): number {
  const damp = saturate(smoothstep(0.3, 1.3, rain) + 0.35 * water * smoothstep(0.1, 0.4, rain));
  // Cold air drains off the slopes and gathers below. On flat land there is little of it.
  const pool = 13 + 11 * water + Math.min(230, 0.62 * Math.max(0, relief - 12));
  return pool * damp * smoothstep(-14, 1, temperature);
}
