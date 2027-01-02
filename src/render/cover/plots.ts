/** Which plots of ground show grass, flowers and small stones, and how much. A plot is one square of the
 *  finest tiles' mesh. Nothing here draws, so the rules can be tested on their own. */
import { smoothstep, type Vec3 } from '../../core/math';
import type { TileData } from '../../world/tileBuilder';

export interface CoverSettings {
  /** Distance at which the last blades of grass end, metres. 0 turns the cover off. */
  range: number;
  /** Blades of grass, stones and flowers per square metre right in front of the eye. */
  blades: number;
  stones: number;
  flowers: number;
}

/** Up to this distance everything is shown, in metres. Beyond, it thins out by this power. */
const FULL = 6;
const FALL = 1.45;
/** Blades of a clump. */
export const CLUMP = 8;

/** Share of the blades and stones left at a distance. */
export function kept(distance: number, range: number): number {
  return Math.min(1, (FULL / Math.max(distance, 1e-3)) ** FALL) * smoothstep(1, 0.7, distance / range);
}
/** How densely grass grows by the ground's texture family (see `SurfaceSample.texture`), and how
 *  many stones lie on it. Woods let little grass grow; dunes are bare of both. */
export const grassy = (family: number) => smoothstep(0.5, 0.34, family) * (0.3 + 0.7 * smoothstep(0.1, 0.22, family));
export const stony = (family: number) => smoothstep(0.495, 0.56, family) * smoothstep(0.94, 0.86, family);

/** The same for the shaders. */
export const KEPT_GLSL = /* glsl */ `
/** Distance at which the last blades of grass end, or 0. */
uniform float uCover;
float kept(float d) { return min(1.0, pow(${FULL.toFixed(1)} / max(d, 1e-3), ${FALL.toFixed(2)})) * (1.0 - smoothstep(0.7, 1.0, d / uCover)); }
float grassy(float family) { return (1.0 - smoothstep(0.34, 0.5, family)) * (0.3 + 0.7 * smoothstep(0.1, 0.22, family)); }
float stony(float family) { return smoothstep(0.495, 0.56, family) * (1.0 - smoothstep(0.86, 0.94, family)); }
`;

/** Blades are drawn in steps: the closer, the more of them, and the more joints each has. */
export const STEPS = [
  { from: 0, joints: 3 },
  { from: 9, joints: 2 },
  { from: 20, joints: 1 },
  { from: 42, joints: 1 },
] as const;

/** Of `total` in a plot, how many a step has to draw. */
export function drawnIn(step: number, total: number, range: number): number {
  const { from } = STEPS[step];
  return from >= range ? 0 : Math.ceil(total * kept(from, range));
}

/** Plots along the side of a block, which is looked at as a whole first. */
const BLOCK = 8;
/** Height that grass may reach, metres. */
const TALL = 1.2;

/** What is known about the plots of one tile. */
export class Plots {
  /** Plots along the tile's side. */
  readonly side: number;
  /** Largest share of grass and of stones anywhere in the plot, 0..255. */
  readonly grass: Uint8Array;
  readonly stones: Uint8Array;
  /** Whether there is any at all on the tile. */
  readonly bare: boolean;
  /** Middle of each plot and of each block, relative to the tile's centre. */
  private readonly middle: Float32Array;
  private readonly blocks: { x: number; y: number; z: number; reach: number; bare: boolean }[] = [];
  private readonly reach: number;

  constructor(tile: TileData, texels: number, private readonly size: number) {
    const V = Math.sqrt(tile.heights.length);
    const Q = (this.side = V - 1);
    const step = texels / Q;
    this.grass = new Uint8Array(Q * Q);
    this.stones = new Uint8Array(Q * Q);
    this.middle = new Float32Array(Q * Q * 3);
    this.reach = (size / Q) * 0.75 + TALL;
    const { position: p, color } = tile;
    let bare = true;
    for (let j = 0; j < Q; j++) {
      for (let i = 0; i < Q; i++) {
        const o = j * Q + i;
        let grass = 0;
        let stones = 0;
        for (let y = 0; y <= step; y++) {
          for (let x = 0; x <= step; x++) {
            const family = color[((j * step + y) * (texels + 1) + i * step + x) * 4 + 3] / 255;
            grass = Math.max(grass, grassy(family));
            stones = Math.max(stones, stony(family));
          }
        }
        this.grass[o] = Math.ceil(255 * grass);
        this.stones[o] = Math.ceil(255 * stones);
        if (grass || stones) bare = false;
        const a = (j * V + i) * 3;
        const b = a + (V + 1) * 3;
        for (let k = 0; k < 3; k++) this.middle[o * 3 + k] = (p[a + k] + p[b + k]) / 2;
      }
    }
    this.bare = bare;
    for (let j = 0; j < Q; j += BLOCK) {
      for (let i = 0; i < Q; i += BLOCK) {
        const m = ((j + BLOCK / 2) * V + i + BLOCK / 2) * 3;
        let reach = 0;
        let none = true;
        this.each(i, j, (o) => {
          reach = Math.max(reach, Math.hypot(this.middle[o * 3] - p[m], this.middle[o * 3 + 1] - p[m + 1], this.middle[o * 3 + 2] - p[m + 2]));
          if (this.grass[o] || this.stones[o]) none = false;
        });
        this.blocks.push({ x: p[m], y: p[m + 1], z: p[m + 2], reach: reach + this.reach, bare: none });
      }
    }
  }

  private each(i: number, j: number, visit: (plot: number) => void): void {
    for (let y = j; y < j + BLOCK; y++) for (let x = i; x < i + BLOCK; x++) visit(y * this.side + x);
  }

  /** Metres along the side of a plot. */
  get width(): number {
    return this.size / this.side;
  }

  /** Lists the plots in view by step.
   *  @param offset the tile's centre relative to the eye
   *  @param planes the sides of the view, facing in */
  gather(offset: Vec3, planes: readonly Vec3[], range: number, grass: PlotList[], stones: PlotList[]): void {
    const Q = this.side;
    const [ox, oy, oz] = offset;
    const sees = (x: number, y: number, z: number, reach: number) => {
      for (const n of planes) if (n[0] * x + n[1] * y + n[2] * z < -reach) return false;
      return true;
    };
    this.blocks.forEach((b, k) => {
      if (b.bare) return;
      const x = b.x + ox;
      const y = b.y + oy;
      const z = b.z + oz;
      const far = range + b.reach;
      if (x * x + y * y + z * z > far * far || !sees(x, y, z, b.reach)) return;
      const across = Q / BLOCK;
      this.each((k % across) * BLOCK, Math.floor(k / across) * BLOCK, (o) => {
        if (!this.grass[o] && !this.stones[o]) return;
        const px = this.middle[o * 3] + ox;
        const py = this.middle[o * 3 + 1] + oy;
        const pz = this.middle[o * 3 + 2] + oz;
        // From its nearest edge, so that no plot gets fewer blades than its first ones need.
        const d = Math.max(0, Math.sqrt(px * px + py * py + pz * pz) - this.width * 0.75);
        if (d >= range || !sees(px, py, pz, this.reach)) return;
        let s = STEPS.length - 1;
        while (STEPS[s].from > d) s--;
        if (this.grass[o]) grass[s].add(o);
        if (this.stones[o]) stones[s].add(o);
      });
    });
  }
}

/** Numbers of the plots to draw, in an array that the graphics chip reads. */
export class PlotList {
  count = 0;
  constructor(readonly plots: Uint16Array) {}
  add(plot: number): void {
    this.plots[this.count++] = plot;
  }
}
