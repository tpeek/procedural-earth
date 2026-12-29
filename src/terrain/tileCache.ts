/** Decides which loaded tiles stay and which make way. Like the quadtree it knows nothing of
 *  rendering, so its rules can be tested on their own.
 *
 *  What the view shows always stays, even beyond the limit. Everything else has to fit in what
 *  is left: first tiles for the place the camera is flying to, then those just off screen, which
 *  save a wait when the view turns, then old ones, latest first. */
import { USE, type TileNode, type Use } from './quadtree';

/** Old tiles are cleared a little below the limit, so that it need not be done every frame. */
const TRIM = 0.92;
/** Frames for which a tile still counts as used, as tiles on the edge of a change come and go. */
const GRACE = 2;

export class TileCache {
  readonly tiles = new Set<TileNode>();

  constructor(readonly limit: number) {}

  /** How many tiles may still be fetched for a use, when `loading` are on their way: what the
   *  tiles in use for the same or anything better leave. Call after selecting for `frame`. */
  room(frame: number, loading: number, use: Use): number {
    let used = loading;
    for (const n of this.tiles) if (permanent(n) || (n.lastUsed >= frame && n.use >= use)) used++;
    return this.limit - used;
  }

  /** Takes out the tiles to release now, least useful first. A tile with others loaded below
   *  it has to wait for them, so a whole branch takes several frames to clear. */
  clear(frame: number): TileNode[] {
    const over = this.tiles.size - this.limit;
    if (over <= 0) return [];
    const worth = (n: TileNode) => (n.lastUsed < frame - GRACE ? 0 : n.use);
    const leaves: TileNode[] = [];
    for (const n of this.tiles) {
      if (permanent(n) || worth(n) === USE.view) continue;
      if (n.children?.some((k) => k.state !== 'empty')) continue;
      leaves.push(n);
    }
    leaves.sort((a, b) => worth(a) - worth(b) || a.lastUsed - b.lastUsed || b.key.level - a.key.level);
    const old = this.tiles.size - Math.floor(this.limit * TRIM);
    const out = leaves.filter((n, i) => i < (worth(n) === 0 ? old : over));
    for (const n of out) this.tiles.delete(n);
    return out;
  }
}

/** The coarsest tiles never leave: they fill in wherever nothing better has arrived. */
const permanent = (n: TileNode) => n.key.level < 2;
