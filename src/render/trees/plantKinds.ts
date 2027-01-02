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
  /** How much farther than the others a kind stays a model. */
  near: readonly number[];
  /** The first and the last kind of stone. */
  stones: readonly [number, number];
  /** How much of what lies below the ground the pictures show, as a share of the height. They stand a
   *  little before the plant, so the ground does not hide it, and the water reeds stand in is level. */
  sunk: readonly number[];
  /** Kinds from this one on lie along their x axis. No picture can stand in for them, because one
   *  that is turned a little too far would show at once. They end where the models end. */
  lying: number;
  /** How much wider or narrower than its model a plant may be. */
  girth: readonly [number, number];
  /** Distances in metres between which leaves in front of the lens draw in. */
  lens: readonly [number, number];
  /** How far plants sway in the wind, as a share of their height, by kind. */
  sway: readonly number[];
  /** All shapes of the first kind, then those of the next. The same every time: they belong to the
   *  program, not to the planet. */
  grow(): TreeModel[];
}
