/** World definition. Every variant of planet is described by one of these; the
 *  engine never branches on a planet "type", only on these parameters. */
import { hashString } from '../core/rng';

export interface WorldConfig {
  /** Human-readable seed, as typed by the user and shared in URLs. */
  seedText: string;
  seed: number;
  /** Mean radius in metres. */
  radius: number;
  /** Fraction of the surface covered by continental crust, shelves included. */
  crustFraction: number;
  plateCount: number;
  continentCount: number;
  /** Multiplies orogenic uplift. */
  reliefScale: number;
  /** Degrees Celsius added everywhere. */
  temperatureOffset: number;
  /** Multiplies ocean evaporation. */
  moistureScale: number;
  /** Cells per cube-face edge of the macro simulation. */
  atlasResolution: number;
}

export type WorldPreset = Omit<WorldConfig, 'seedText' | 'seed'>;

export const EARTHLIKE: WorldPreset = {
  radius: 6_371_000,
  crustFraction: 0.375,
  plateCount: 18,
  continentCount: 9,
  reliefScale: 1,
  temperatureOffset: 0,
  moistureScale: 1,
  atlasResolution: 256,
};

/** Bump when generation changes so that shared links are never silently wrong. */
export const GENERATOR_VERSION = 1;

export const DEFAULT_SEED = 'meridian';

export function makeWorld(seedText: string, preset: WorldPreset = EARTHLIKE): WorldConfig {
  const text = seedText.trim() || DEFAULT_SEED;
  return { ...preset, seedText: text, seed: hashString(`${GENERATOR_VERSION}:${text}`) };
}
