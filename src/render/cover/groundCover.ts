/** Grass, flowers and small stones on the ground around the eye. For each tile close by it lists the plots
 *  in view; the shaders do the rest. */
import * as THREE from 'three';
import { mix32 } from '../../core/rng';
import { sub, type Vec3 } from '../../core/math';
import { type TileNode, tileDistance } from '../../terrain/quadtree';
import type { Globals } from '../globals';
import { rehearse } from '../rehearse';
import { retire } from '../retire';
import { StreamAttribute } from '../streamAttribute';
import { createCoverMaterials, flowerShape, stoneShape } from './coverMaterial';
import { CLUMP, type CoverSettings, drawnIn, PlotList, Plots, STEPS } from './plots';

/** What the ground of a tile looks like, as its own shader sees it. */
export interface TileLook {
  color: THREE.Texture;
  data: THREE.Texture;
  texMap: THREE.Vector2;
  origin: Vec3;
  fine: Vec3;
}

/** Tiles with fewer flowers than this, 0..1, have none. */
const BARE = 0.02;

/** One mesh per step, kind and tile. */
class Batch {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  readonly list: PlotList;
  private readonly plots: StreamAttribute<Uint16Array>;

  /** @param host a batch that stands on the same plots and has sent them already */
  constructor(gl: WebGL2RenderingContext, shape: THREE.BufferGeometry, material: THREE.Material, capacity: number, private readonly host: Batch | null = null) {
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(shape.index);
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
    this.list = host?.list ?? new PlotList(new Uint16Array(capacity));
    this.plots = host?.plots ?? new StreamAttribute(gl, this.list.plots, 1);
    g.setAttribute('aPlot', this.plots as unknown as THREE.BufferAttribute);
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = this.mesh.matrixWorldAutoUpdate = false;
    this.mesh.visible = false;
  }

  show(): void {
    const n = this.list.count;
    this.mesh.visible = n > 0;
    if (!n) return;
    this.mesh.geometry.instanceCount = n;
    if (!this.host) this.plots.send(n);
  }
}

/** What one plot bears, by step. */
type Shapes = Record<'grass' | 'stones' | 'flowers', THREE.BufferGeometry[]>;

/** A tile that carries cover. */
class Patch {
  node: TileNode | null = null;
  data: TileNode['data'] = null;
  plots: Plots | null = null;
  lastUsed = -1;
  /** 0..1 as it grows after it came. */
  grown = 0;
  readonly ground: THREE.DataTexture;
  readonly grass: Batch[];
  readonly stones: Batch[];
  /** They stand in the grass, on the same plots. */
  readonly flowers: Batch[];

  constructor(gl: WebGL2RenderingContext, readonly side: number, shapes: Shapes, materials: ReturnType<typeof createCoverMaterials>) {
    const V = side + 1;
    this.ground = new THREE.DataTexture(new Float32Array(V * V * 4), V, V, THREE.RGBAFormat, THREE.FloatType);
    this.grass = shapes.grass.map((g) => new Batch(gl, g, materials.grass, side * side));
    this.stones = shapes.stones.map((g) => new Batch(gl, g, materials.stones, side * side));
    this.flowers = shapes.flowers.map((g, k) => new Batch(gl, g, materials.flowers, side * side, this.grass[k]));
  }

  get batches(): Batch[] {
    return [...this.grass, ...this.flowers, ...this.stones];
  }

  fill(node: TileNode, texels: number): void {
    this.node = node;
    const data = (this.data = node.data!);
    this.plots = new Plots(data, texels, node.size);
    this.grown = 0;
    const Q = this.side;
    const V = Q + 1;
    const to = this.ground.image.data as Float32Array;
    for (let i = 0; i < V * V; i++) {
      for (let k = 0; k < 3; k++) to[i * 4 + k] = data.position[i * 3 + k];
      // The third corner of a square's first triangle tells which way it is split.
      const square = Math.floor(i / V) * Q + (i % V);
      to[i * 4 + 3] = i % V < Q && i < Q * V && data.index[square * 6 + 2] === i + V ? 1 : 0;
    }
    this.ground.needsUpdate = true;
  }

  dispose(): void {
    this.ground.dispose();
    for (const b of this.batches) b.mesh.geometry.dispose();
  }
}

/** Steps in which stones have shadows of their own. */
const SHADED = 3;
/** Seconds in which the cover of a new tile grows. */
const GROW_SECONDS = 0.6;
/** Tiles are kept a little beyond the range, in metres, so that they do not come and go. */
const SLACK = 20;

export class GroundCover {
  readonly group = new THREE.Group();
  enabled = true;
  /** Plots drawn in the last frame, and the blades, stones and flowers on them. */
  readonly stats = { plots: 0, blades: 0, stones: 0, flowers: 0, meshes: 0 };
  private readonly materials: ReturnType<typeof createCoverMaterials>;
  private readonly patches = new Map<TileNode, Patch>();
  private readonly free: Patch[] = [];
  private readonly shapes: Shapes;
  /** Blades, stones and flowers of a full plot. */
  private readonly total: Record<keyof Shapes, number>;
  private frame = 0;

  /** @param quads squares along a tile's mesh  @param size metres along the side of the finest tiles */
  constructor(
    private readonly gl: WebGL2RenderingContext, private readonly globals: Globals, uLogFC: THREE.IUniform<number>,
    private readonly settings: CoverSettings, private readonly texels: number, private readonly quads: number, size: number,
  ) {
    this.materials = createCoverMaterials(globals, uLogFC);
    this.group.matrixAutoUpdate = false;
    const area = (size / quads) ** 2;
    this.total = { grass: Math.max(1, Math.round((settings.blades * area) / CLUMP)) * CLUMP, stones: Math.max(1, Math.round(settings.stones * area)), flowers: Math.max(1, Math.round(settings.flowers * area)) };
    this.materials.grass.uTotal.value = this.total.grass;
    this.materials.stones.uTotal.value = this.total.stones;
    this.materials.flowers.uTotal.value = this.total.flowers;
    this.shapes = {
      grass: STEPS.map(({ joints }, k) => blades(drawnIn(k, this.total.grass, settings.range), joints)),
      stones: STEPS.map(({ joints }, k) => stones(drawnIn(k, this.total.stones, settings.range), joints < 2, k < SHADED)),
      flowers: STEPS.map((_, k) => flowers(drawnIn(k, this.total.flowers, settings.range), k > 0)),
    };
    rehearse(this.group, [this.materials.grass, this.materials.stones, this.materials.flowers]);
  }

  /** @param nodes tiles of the finest level drawn in this frame  @param look how a tile's shader sees its ground */
  update(nodes: Iterable<TileNode>, look: (node: TileNode) => TileLook, eye: Vec3, planes: readonly Vec3[], dt: number): void {
    this.frame++;
    const { range } = this.settings;
    const s = this.stats;
    s.plots = s.blades = s.stones = s.flowers = s.meshes = 0;
    const on = this.enabled && range > 0;
    this.globals.uCover.value = on ? range : 0;
    if (on) {
      for (const node of nodes) {
        if (!node.slot) continue;
        const distance = tileDistance(node, eye);
        if (distance > range + (this.patches.has(node) ? SLACK : 0)) continue;
        this.show(this.patchFor(node), node, look(node), eye, planes, range, dt);
      }
    }
    for (const [node, p] of this.patches) {
      if (p.lastUsed === this.frame) continue;
      for (const b of p.batches) b.mesh.visible = false;
      // Turning the view must not make grass grow anew, so keep it for as long as the tile lasts.
      if (node.data === p.data && tileDistance(node, eye) < range + SLACK) continue;
      this.patches.delete(node);
      p.node = p.data = null;
      this.free.push(p);
    }
  }

  private patchFor(node: TileNode): Patch {
    let p = this.patches.get(node);
    if (!p) {
      p = this.free.pop();
      if (!p) {
        p = new Patch(this.gl, this.quads, this.shapes, this.materials);
        for (const b of p.batches) {
          // Blades hide ground whose pixels are costly, so draw them first.
          b.mesh.renderOrder = -1;
          this.group.add(b.mesh);
        }
      }
      this.patches.set(node, p);
    }
    if (p.data !== node.data) p.fill(node, this.texels);
    return p;
  }

  private show(p: Patch, node: TileNode, look: TileLook, eye: Vec3, planes: readonly Vec3[], range: number, dt: number): void {
    p.lastUsed = this.frame;
    p.grown = Math.min(1, p.grown + dt / GROW_SECONDS);
    const plots = p.plots!;
    for (const b of p.batches) b.list.count = 0;
    const offset = sub(node.center, eye);
    if (!plots.bare) plots.gather(offset, planes, range, p.grass.map((b) => b.list), p.stones.map((b) => b.list));
    const { tile } = this.materials;
    const seed = mix32(mix32(node.key.ix ^ Math.imul(node.key.iy, 0x9e3779b1)) ^ node.key.face);
    // While the tile itself still moves from its parent's shape to its own, the cover stays low.
    const fade = p.grown * node.fade * node.fade;
    const { bloom } = node.data!;
    const set = (material: THREE.ShaderMaterial) => () => {
      tile.uGround.value = p.ground;
      tile.uSide.value = p.side;
      tile.uSeed.value = seed;
      tile.uFade.value = fade;
      tile.uBloom.value = bloom;
      tile.uColor.value = look.color;
      tile.uData.value = look.data;
      tile.uTexMap.value.copy(look.texMap);
      tile.uDetailOrigin.value.set(...look.origin);
      tile.uDetailFine.value.set(...look.fine);
      material.uniformsNeedUpdate = true;
    };
    for (const [kind, batches, material, total] of [
      ['blades', p.grass, this.materials.grass, this.total.grass], ['flowers', p.flowers, this.materials.flowers, this.total.flowers],
      ['stones', p.stones, this.materials.stones, this.total.stones],
    ] as const) {
      batches.forEach((b, k) => {
        if (kind === 'flowers' && bloom < BARE) {
          b.mesh.visible = false;
          return;
        }
        b.show();
        if (!b.mesh.visible) return;
        b.mesh.matrixWorld.makeTranslation(offset[0], offset[1], offset[2]);
        b.mesh.onBeforeRender = set(material);
        this.stats.meshes++;
        // Flowers share theirs with the grass.
        if (kind !== 'flowers') this.stats.plots += b.list.count;
        this.stats[kind] += b.list.count * drawnIn(k, total, range);
      });
    }
  }

  dispose(): void {
    for (const p of [...this.patches.values(), ...this.free]) p.dispose();
    for (const g of Object.values(this.shapes).flat()) g.dispose();
    this.globals.uCover.value = 0;
    this.group.clear();
    retire(this.materials.grass, this.materials.stones, this.materials.flowers);
  }
}

function shape(parts: Record<string, [values: number[], size: number]>, index: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, [values, size]] of Object.entries(parts)) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), size));
  g.setIndex(new THREE.BufferAttribute(index.some((i) => i > 65535) ? new Uint32Array(index) : new Uint16Array(index), 1));
  return g;
}

/** All blades of a plot: x is the side of the blade, y how far up. They end in a point. */
function blades(count: number, joints: number): THREE.BufferGeometry {
  const position: number[] = [];
  const number: number[] = [];
  const index: number[] = [];
  for (let b = 0; b < count; b++) {
    const first = number.length;
    for (let k = 0; k < joints; k++) {
      position.push(-1, k / joints, 0, 1, k / joints, 0);
      number.push(b, b);
    }
    position.push(0, 1, 0);
    number.push(b);
    for (let k = 0; k < joints; k++) {
      const o = first + k * 2;
      index.push(o, o + 1, o + 2);
      if (k < joints - 1) index.push(o + 1, o + 3, o + 2);
    }
  }
  return shape({ position: [position, 3], aNumber: [number, 1] }, index);
}

/** All stones of a plot, each followed by the copy that becomes its shadow. */
function stones(count: number, simple: boolean, shaded: boolean): THREE.BufferGeometry {
  const one = stoneShape(simple);
  const corners = one.position.length / 3;
  const [position, number, corner, shadow, index]: number[][] = [[], [], [], [], []];
  for (let b = 0; b < count; b++) {
    for (const flat of shaded ? [0, 1] : [0]) {
      const first = number.length;
      position.push(...one.position);
      for (let k = 0; k < corners; k++) {
        number.push(b);
        corner.push(k);
        shadow.push(flat);
      }
      for (const i of one.index) index.push(first + i);
    }
  }
  return shape({ position: [position, 3], aNumber: [number, 1], aCorner: [corner, 1], aShadow: [shadow, 1] }, index);
}

/** All flowers of a plot. */
function flowers(count: number, simple: boolean): THREE.BufferGeometry {
  const one = flowerShape(simple);
  const [position, number, part, index]: number[][] = [[], [], [], []];
  for (let b = 0; b < count; b++) {
    for (const i of one.index) index.push(number.length + i);
    position.push(...one.position);
    for (const of of one.part) {
      number.push(b);
      part.push(of);
    }
  }
  return shape({ position: [position, 3], aNumber: [number, 1], aPart: [part, 1] }, index);
}
