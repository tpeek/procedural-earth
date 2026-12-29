/** Level-of-detail selection on the cube-sphere. No rendering or I/O here, which
 *  keeps the rules that prevent cracks and popping testable on their own. */
import { faceToDir } from '../core/cubeSphere';
import { dot, length, scale, sub, type Vec3 } from '../core/math';
import type { TileData, TileKey } from '../world/tileBuilder';
import { tileSize } from '../world/tileBuilder';
import type { TileSlot } from './tileSlot';

export const MAX_LEVEL = 17;
/** Highest terrain anywhere, used for conservative culling before data arrives. */
const MAX_RELIEF = 9500;

/** Angle from the centre of the screen, in radians, at which a tile's rank has halved. Tiles in
 *  the middle therefore get two to three levels ahead of those in the corners. */
const CENTRE = 0.15;
/** How many levels to ask for below a tile that is still on its way. A new place needs some ten,
 *  one above the other, and waiting for each in turn leaves the workers idle. */
const LOOK_AHEAD = 3;

export type TileState = 'empty' | 'loading' | 'ready';

/** What a tile is good for, in rising order: just off screen beside a visible one, wanted
 *  where the camera is flying to, or part of the current view. */
export const USE = { beside: 1, ahead: 2, view: 3 } as const;
export type Use = (typeof USE)[keyof typeof USE];

export class TileNode {
  children: TileNode[] | null = null;
  state: TileState = 'empty';
  data: TileData | null = null;
  slot: TileSlot | null = null;
  readonly dir: Vec3;
  readonly size: number;
  /** Where the tile is and how far it reaches: guesses on the safe side until it has loaded
   *  once. The truth is kept after a release. Falling back to a guess would make a tile hidden
   *  behind the horizon look visible again, so that it is fetched and released forever. */
  center!: Vec3;
  boundRadius!: number;
  maxHeight = MAX_RELIEF;
  private known = false;
  private readonly flatRadius: number;
  /** Angular radius seen from the planet centre. */
  readonly angular: number;
  /** Last frame that had a use for this tile, and the best use it had. */
  lastUsed = -1;
  use: Use = USE.view;
  lastDrawn = -1;
  fade = 1;

  constructor(readonly key: TileKey, readonly parent: TileNode | null, private readonly radius: number) {
    const n = 2 ** key.level;
    this.dir = faceToDir(key.face, -1 + (2 * (key.ix + 0.5)) / n, -1 + (2 * (key.iy + 0.5)) / n);
    this.size = tileSize(radius, key.level);
    const corner = faceToDir(key.face, -1 + (2 * key.ix) / n, -1 + (2 * key.iy) / n);
    const corner2 = faceToDir(key.face, -1 + (2 * (key.ix + 1)) / n, -1 + (2 * key.iy) / n);
    const chord = Math.max(length(sub(corner, this.dir)), length(sub(corner2, this.dir))) * 1.06;
    this.angular = 2 * Math.asin(Math.min(1, chord / 2));
    this.flatRadius = chord * radius;
    this.guess();
  }

  /** Places the tile before its own heights have arrived: within the parent's range of heights
   *  or, while the parent is missing too, at the height the nearest loaded tile above has here. */
  private guess(): void {
    let from = this.parent;
    while (from && !from.data) from = from.parent;
    const d = from?.data;
    let mid = d ? (d.minHeight + d.maxHeight) / 2 : 0;
    let half = d ? (d.maxHeight - d.minHeight) / 2 : 0;
    if (from && d && from !== this.parent) {
      const quads = Math.sqrt(d.heights.length) - 1;
      const n = 2 ** (this.key.level - from.key.level);
      const i = Math.floor(((this.key.ix + 0.5) / n - from.key.ix) * quads);
      const j = Math.floor(((this.key.iy + 0.5) / n - from.key.iy) * quads);
      mid = d.heights[j * (quads + 1) + i];
      half = Math.min(half, this.size / 4);
    }
    this.center = scale(this.dir, this.radius + mid);
    this.boundRadius = this.flatRadius + half;
    this.guessBelow();
  }

  private guessBelow(): void {
    for (const k of this.children ?? []) if (!k.known) k.guess();
  }

  split(): TileNode[] {
    if (!this.children) {
      const { face, level, ix, iy } = this.key;
      this.children = [0, 1, 2, 3].map(
        (q) => new TileNode({ face, level: level + 1, ix: ix * 2 + (q & 1), iy: iy * 2 + (q >> 1) }, this, this.radius),
      );
    }
    return this.children;
  }

  touch(frame: number, use: Use): void {
    if (this.lastUsed < frame || use > this.use) this.use = use;
    this.lastUsed = frame;
  }

  accept(data: TileData): void {
    this.data = data;
    this.state = 'ready';
    this.center = data.center;
    this.boundRadius = data.boundRadius;
    this.maxHeight = data.maxHeight;
    this.known = true;
    this.guessBelow();
  }
}

export interface ViewPoint {
  eye: Vec3;
  /** Inward-facing frustum side planes through the eye: normals only. */
  planes: Vec3[];
  /** A tile splits when nearer than this many of its own edge lengths. */
  splitFactor: number;
}

/** Distance from the eye to a tile, never overestimated. */
export function tileDistance(node: TileNode, eye: Vec3): number {
  return Math.max(0, length(sub(node.center, eye)) - node.boundRadius);
}

export function shouldSplit(node: TileNode, view: ViewPoint, maxLevel = MAX_LEVEL): boolean {
  return node.key.level < maxLevel && tileDistance(node, view.eye) < view.splitFactor * node.size;
}

/** Distances over which a tile blends into its parent. The blend completes before
 *  the parent's own split distance, so both sides of a level boundary agree. */
export function morphRange(node: TileNode, splitFactor: number): [number, number] {
  if (node.key.level === 0) return [1e20, 2e20];
  const end = splitFactor * node.size * 2 * 0.985;
  return [end * 0.6, end];
}

export function isVisible(node: TileNode, view: ViewPoint, radius: number): boolean {
  const rel = sub(node.center, view.eye);
  for (const p of view.planes) if (dot(p, rel) < -node.boundRadius) return false;
  // Horizon: hidden when the angular gap exceeds both sightline dips combined.
  const r = length(view.eye);
  const occluder = radius - 400;
  if (r <= occluder) return true;
  const top = radius + node.maxHeight;
  const gap = Math.acos(Math.min(1, Math.max(-1, dot(node.dir, view.eye) / r))) - node.angular;
  if (gap <= 0) return true;
  return gap < Math.acos(occluder / r) + Math.acos(Math.min(1, occluder / top));
}

export interface Wish {
  node: TileNode;
  priority: number;
}

export interface Selection {
  draw: TileNode[];
  /** Tiles worth generating, most urgent first. */
  want: Wish[];
  /** Tiles just outside the picture whose absence would show if the view turned. A parent
   *  replaces everything below it as soon as one visible child is missing, and a large parent
   *  covers the whole screen, so without these it would flash up coarse. */
  spare: Wish[];
  /** Visible tiles still absent, whether queued, loading or not yet requested. */
  missing: number;
}

/** Chooses tiles to draw. A parent keeps drawing until every visible child is ready,
 *  so the surface never has holes while finer data streams in. */
export function select(roots: TileNode[], view: ViewPoint, radius: number, frame: number, forward: Vec3, use: Use = USE.view): Selection {
  const out: Selection = { draw: [], want: [], spare: [], missing: 0 };
  /** Gain from having the tile in finer detail: how large it looks, and how central. */
  const rank = (node: TileNode): number => {
    const to = sub(node.center, view.eye);
    const l = length(to) || 1;
    const middle = Math.acos(Math.min(1, Math.max(-1, dot(to, forward) / l)));
    const off = Math.max(0, middle - Math.asin(Math.min(1, node.boundRadius / l)));
    return (view.splitFactor * node.size) / Math.max(1, l - node.boundRadius) / (1 + (off / CENTRE) ** 2);
  };
  /** Goes on below a tile that cannot be drawn yet: keeps what is there, and asks for what will
   *  be needed next, so that it is there or on its way by then. */
  const lookAhead = (node: TileNode, depth: number, weight: number): void => {
    if (node.state !== 'ready') {
      depth--;
      weight /= 2;
    }
    if (depth < 0 || !shouldSplit(node, view)) return;
    const priority = rank(node) * weight;
    for (const k of node.split()) {
      if (!isVisible(k, view, radius)) continue;
      k.touch(frame, use);
      if (k.state === 'empty') out.want.push({ node: k, priority });
      lookAhead(k, depth, weight);
    }
  };
  const visit = (node: TileNode): void => {
    node.touch(frame, use);
    if (node.state !== 'ready') {
      out.missing++;
      if (node.state === 'empty') out.want.push({ node, priority: 100 * rank(node) });
      return;
    }
    if (shouldSplit(node, view)) {
      const kids = node.split();
      // The children replace their parent together, so they share its rank.
      const priority = rank(node);
      let complete = true;
      const shown: TileNode[] = [];
      for (const k of kids) {
        if (!isVisible(k, view, radius)) continue;
        k.touch(frame, use);
        shown.push(k);
        if (k.state !== 'ready') {
          complete = false;
          out.missing++;
          if (k.state === 'empty') out.want.push({ node: k, priority });
        }
      }
      if (!shown.length) return;
      // Falling back by a single level is hardly seen, so the finest neighbours do not matter.
      if (shown.length < 4 && shown.some((k) => shouldSplit(k, view))) {
        for (const k of kids) {
          if (shown.includes(k)) continue;
          k.touch(frame, USE.beside);
          if (k.state === 'empty') out.spare.push({ node: k, priority });
        }
      }
      if (complete) {
        for (const k of shown) visit(k);
        return;
      }
      for (const k of shown) lookAhead(k, LOOK_AHEAD, 1);
    }
    out.draw.push(node);
  };
  for (const root of roots) if (root.state !== 'ready' || isVisible(root, view, radius)) visit(root);
  out.want.sort((a, b) => b.priority - a.priority);
  out.spare.sort((a, b) => b.priority - a.priority);
  return out;
}
