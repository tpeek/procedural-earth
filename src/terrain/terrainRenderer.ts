/** Streams tiles from the workers, keeps a bounded cache, and draws the selection. */
import * as THREE from 'three';
import { dirToFace, FACES, type FaceCoord } from '../core/cubeSphere';
import { length, type Vec3 } from '../core/math';
import type { TileLook } from '../render/cover/groundCover';
import type { Globals } from '../render/globals';
import { retire } from '../render/retire';
import { createTerrainMaterials, type TerrainMaterials } from '../render/terrainMaterial';
import type { TileOptions } from '../world/tileBuilder';
import type { TileWorkerPool } from '../workers/worldService';
import { DETAIL_PERIOD, FINE_PERIOD } from '../render/noiseTexture';
import { TREE_LEVEL } from '../world/trees';
import { MAX_LEVEL, morphRange, select, TileNode, tileDistance, USE, type ViewPoint } from './quadtree';
import { TileCache } from './tileCache';
import { SharedTileGeometry, TileSlot } from './tileSlot';

const FADE_SECONDS = 0.45;

export interface TerrainSettings {
  options: TileOptions;
  cacheSize: number;
  anisotropy: number;
  uploadsPerFrame: number;
}

export interface TerrainStats {
  drawn: number;
  resident: number;
  slots: number;
  pending: number;
  generated: number;
  meanTileMs: number;
}

const mod = (a: number, m: number) => a - Math.floor(a / m) * m;

export class TerrainRenderer {
  readonly group = new THREE.Group();
  /** Grows whenever a tile comes or goes. */
  changes = 0;
  readonly stats: TerrainStats = { drawn: 0, resident: 0, slots: 0, pending: 0, generated: 0, meanTileMs: 0 };
  readonly materials: TerrainMaterials;
  /** Whether a tile with water on it is in view. */
  watery = false;
  /** Whether water is close enough to show waves and reflections. */
  lively = true;
  /** Those that were never drawn with. The first tiles take turns, so that all compile while loading. */
  private readonly unused: Set<THREE.ShaderMaterial>;
  readonly roots: TileNode[];
  private readonly shared: SharedTileGeometry;
  private readonly cache: TileCache;
  private readonly free: TileSlot[] = [];
  private readonly arrivals: { node: TileNode; tile: Parameters<TileNode['accept']>[0] }[] = [];
  /** Tiles asked for that have not reached the screen yet. */
  private loading = 0;
  private frame = 0;
  private drawn: TileNode[] = [];
  /** Tiles that carry the trees of what is drawn. */
  readonly wooded = new Set<TileNode>();
  /** Tiles of the finest level that are drawn. */
  readonly finest = new Set<TileNode>();
  splitFactor = 4;
  /** Distance up to which trees stand on such a tile. */
  treeReach: (node: TileNode, splitFactor: number) => number = () => 0;
  private disposed = false;
  private readonly fc: FaceCoord = { face: 0, s: 0, t: 0 };

  constructor(
    private readonly pool: TileWorkerPool, private readonly radius: number, globals: Globals,
    uLogFC: THREE.IUniform<number>, private readonly settings: TerrainSettings,
  ) {
    this.cache = new TileCache(settings.cacheSize);
    this.shared = new SharedTileGeometry(settings.options);
    this.materials = createTerrainMaterials(globals, uLogFC);
    this.unused = new Set([this.materials.wet, this.materials.far, this.materials.dry]);
    const T = settings.options.texels;
    this.materials.tile.uTexMap.value.set(T / (T + 1), 0.5 / (T + 1));
    this.roots = FACES.map((_, face) => new TileNode({ face, level: 0, ix: 0, iy: 0 }, null, radius));
    this.group.matrixAutoUpdate = false;
  }

  /** True once the whole globe has a surface to show. */
  get ready(): boolean {
    return this.roots.every((r) => r.state === 'ready');
  }

  /** True when nothing on screen is waiting for finer data. */
  get settled(): boolean {
    return this.ready && this.stats.pending === 0 && this.drawn.every((n) => n.fade >= 1);
  }

  update(view: ViewPoint, forward: Vec3, dt: number, prefetch: ViewPoint | null): void {
    this.frame++;
    this.splitFactor = view.splitFactor;
    const taken = this.integrateArrivals();

    const sel = select(this.roots, view, this.radius, this.frame, forward);
    const urgent = new Set(sel.want.map((w) => w.node));
    let room = 0;
    if (prefetch) {
      // Tiles the camera is flying toward, once current needs are met and while there is room.
      const ahead = select(this.roots, prefetch, this.radius, this.frame, forward, USE.ahead);
      for (const w of ahead.want) w.priority *= 0.25;
      sel.want.push(...ahead.want);
      sel.want.sort((a, b) => b.priority - a.priority);
      room = this.cache.room(this.frame, this.loading + urgent.size, USE.ahead);
    }
    let capacity = this.pool.capacity;
    for (const { node } of sel.want) {
      if (node.state !== 'empty' || (!urgent.has(node) && room-- <= 0)) continue;
      if (capacity-- <= 0) break;
      this.request(node);
    }
    if (!sel.missing && sel.spare.length) {
      // The picture is complete, so prepare for the view to turn.
      let beside = Math.min(capacity, this.cache.room(this.frame, this.loading, USE.beside));
      for (const { node } of sel.spare) if (beside-- > 0) this.request(node);
    }

    for (const n of this.drawn) if (n.slot) n.slot.mesh.visible = false;
    this.wooded.clear();
    this.finest.clear();
    this.watery = false;
    for (const n of sel.draw) this.show(n, view.eye, dt);
    this.drawn = sel.draw;
    for (const n of this.cache.clear(this.frame)) this.release(n);

    this.stats.pending = sel.missing;
    this.stats.drawn = sel.draw.length;
    this.stats.resident = this.cache.tiles.size;
    this.pool.observe(performance.now(), taken, sel.missing);
  }

  private request(node: TileNode): void {
    node.state = 'loading';
    this.loading++;
    this.pool.requestTile(node.key, this.settings.options, (tile, ms) => {
      if (this.disposed) return;
      this.stats.generated++;
      this.stats.meanTileMs += (ms - this.stats.meanTileMs) / Math.min(this.stats.generated, 60);
      this.arrivals.push({ node, tile });
    });
  }

  /** Returns the number of tiles that became drawable. */
  private integrateArrivals(): number {
    const count = Math.min(this.settings.uploadsPerFrame, this.arrivals.length);
    for (let i = 0; i < count; i++) {
      const { node, tile } = this.arrivals.shift()!;
      const slot = this.free.pop() ?? this.createSlot();
      slot.fill(tile);
      node.accept(tile);
      this.changes++;
      node.slot = slot;
      node.lastUsed = this.frame;
      this.cache.tiles.add(node);
    }
    this.loading -= count;
    return count;
  }

  private createSlot(): TileSlot {
    const slot = new TileSlot(this.shared, this.materials.wet, this.settings.anisotropy);
    this.group.add(slot.mesh);
    this.stats.slots++;
    return slot;
  }

  private show(node: TileNode, eye: Vec3, dt: number): void {
    const slot = node.slot!;
    const parent = node.parent;
    if (node.lastDrawn !== this.frame - 1) {
      // Fade in only when replacing the parent; otherwise the tile was merely off screen.
      node.fade = parent && parent.lastDrawn >= this.frame - 1 ? 0 : 1;
    } else node.fade = Math.min(1, node.fade + dt / FADE_SECONDS);
    node.lastDrawn = this.frame;

    const mesh = slot.mesh;
    mesh.visible = true;
    const c = node.center;
    // Subtract in double precision; the GPU only ever sees camera-relative numbers.
    mesh.matrixWorld.makeTranslation(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]);

    let carrier: TileNode | null = node;
    while (carrier && carrier.key.level > TREE_LEVEL) carrier = carrier.parent;
    const wooded = carrier?.key.level === TREE_LEVEL && carrier.data?.trees ? this.treeReach(carrier, this.splitFactor) : 0;
    if (wooded) this.wooded.add(carrier!);
    if (node.key.level === MAX_LEVEL) this.finest.add(node);

    // Up to a distance a tile blends into its parent, which may have water where it has none.
    const dry = node.data!.dry && (parent?.data?.dry ?? true);
    if (!dry) this.watery = true;
    let material = dry ? this.materials.dry : this.lively ? this.materials.wet : this.materials.far;
    if (this.unused.size && !this.unused.has(material)) [material] = this.unused;
    this.unused.delete(material);
    mesh.material = material;

    const u = this.materials.tile;
    const [m0, m1] = morphRange(node, this.splitFactor);
    const face = FACES[node.key.face];
    mesh.onBeforeRender = () => {
      u.uTileCenter.value.set(c[0], c[1], c[2]);
      u.uMorphRange.value.set(m0, m1);
      u.uFade.value = node.fade;
      u.uColor.value = slot.color;
      u.uData.value = slot.data;
      u.uColorP.value = parent?.slot?.color ?? slot.color;
      u.uDataP.value = parent?.slot?.data ?? slot.data;
      u.uQuadrant.value.set(node.key.ix & 1, node.key.iy & 1);
      u.uTexel.value = node.size / this.settings.options.texels;
      u.uWooded.value = wooded;
      u.uFaceU.value.set(face.u[0], face.u[1], face.u[2]);
      u.uDetailOrigin.value.set(mod(c[0], DETAIL_PERIOD), mod(c[1], DETAIL_PERIOD), mod(c[2], DETAIL_PERIOD));
      u.uDetailFine.value.set(mod(c[0], FINE_PERIOD), mod(c[1], FINE_PERIOD), mod(c[2], FINE_PERIOD));
      material.uniformsNeedUpdate = true;
    };
  }

  /** What the shader of a tile knows about its ground, for whatever else grows from it. */
  readonly look = (node: TileNode): TileLook => ({
    color: node.slot!.color, data: node.slot!.data, texMap: this.materials.tile.uTexMap.value,
    origin: node.center.map((v) => mod(v, DETAIL_PERIOD)) as Vec3, fine: node.center.map((v) => mod(v, FINE_PERIOD)) as Vec3,
  });

  /** Loaded tiles of a level within a distance of the eye, in view or not. */
  carriersNear(eye: Vec3, within: number, level: number, out: TileNode[]): void {
    out.length = 0;
    const visit = (n: TileNode): void => {
      if (!n.slot || tileDistance(n, eye) > within) return;
      if (n.key.level < level) n.children?.forEach(visit);
      else out.push(n);
    };
    this.roots.forEach(visit);
  }

  /** Empties a tile. Its slot is kept for the next one to arrive. */
  private release(n: TileNode): void {
    this.changes++;
    n.slot!.mesh.visible = false;
    this.free.push(n.slot!);
    n.slot = null;
    n.data = null;
    n.state = 'empty';
    n.children = null;
  }

  /** Surface elevation under a direction from the finest loaded tile. */
  heightAt(dir: Vec3): number {
    const l = length(dir) || 1;
    const fc = dirToFace(dir[0] / l, dir[1] / l, dir[2] / l, this.fc);
    let node = this.roots[fc.face];
    if (!node.data) return 0;
    const s = Math.min(1 - 1e-15, Math.max(0, fc.s * 0.5 + 0.5));
    const t = Math.min(1 - 1e-15, Math.max(0, fc.t * 0.5 + 0.5));
    while (node.children) {
      const n = 2 ** (node.key.level + 1);
      const q = (Math.floor(s * n) & 1) + 2 * (Math.floor(t * n) & 1);
      const k = node.children[q];
      if (!k.data) break;
      node = k;
    }
    const Q = this.settings.options.quads;
    const n = 2 ** node.key.level;
    const x = (s * n - node.key.ix) * Q;
    const y = (t * n - node.key.iy) * Q;
    const i = Math.min(Q - 1, Math.max(0, Math.floor(x)));
    const j = Math.min(Q - 1, Math.max(0, Math.floor(y)));
    const u = x - i;
    const v = y - j;
    const h = node.data!.heights;
    const o = j * (Q + 1) + i;
    return (h[o] * (1 - u) + h[o + 1] * u) * (1 - v) + (h[o + Q + 1] * (1 - u) + h[o + Q + 2] * u) * v;
  }

  dispose(): void {
    this.disposed = true;
    for (const n of this.cache.tiles) n.slot?.dispose();
    for (const s of this.free) s.dispose();
    for (const m of [this.materials.wet, this.materials.far, this.materials.dry]) retire(m);
    this.group.clear();
  }
}
