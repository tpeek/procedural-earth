/** A family of plants that is drawn together: the trees, or what grows below them. Every kind comes
 *  in a few shapes. */
import type { TreeModel } from './builder';

/** Shapes per kind. */
export const SHAPES = 2;
/** Directions a plant can face. With the shapes they make up the 32 variants that the workers know. */
export const FACINGS = 16;

export interface PlantKinds {
  kinds: number;
  /** Radius of the sphere around (0, 0.5, 0) that holds the whole plant, by kind. */
  reach: readonly number[];
  /** Kinds from this one on are stone. */
  stoneFrom: number;
  /** How much wider or narrower than its model a plant may be. */
  girth: readonly [number, number];
  /** Distances in metres between which leaves in front of the lens draw in. */
  lens: readonly [number, number];
  /** How far plants sway in the wind, as a share of their height. */
  sway: number;
  /** All shapes of the first kind, then those of the next. The same every time: they belong to the
   *  program, not to the planet. */
  grow(): TreeModel[];
}
