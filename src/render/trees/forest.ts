/** Draws the plants around the viewer: trees, or the undergrowth. Tiles bring them along from the
 *  workers; this class keeps their buffers, thins them out with distance and swaps in models where
 *  one stands close. */
import * as THREE from 'three';
import type { Vec3 } from '../../core/math';
import { type TileNode, tileDistance } from '../../terrain/quadtree';
import type { TileData } from '../../world/tileBuilder';
import { type Trees, VARIANTS } from '../../world/trees';
import type { Globals } from '../globals';
import { rehearse } from '../rehearse';
import { retire } from '../retire';
import { FACINGS, type PlantKinds, SHAPES } from './plantKinds';
import { takePortraits } from './portraits';
import { createTreeMaterials, drawn, type TreeTextures } from './treeMaterial';
import { createTwigTexture } from './twigTexture';

export interface PlantSettings {
  /** How far trees reach, as a share of the distance up to which their tiles are loaded. */
  reach: number;
  /** Distance up to which trees are models, metres. Some kinds stay so for longer. */
  near: number;
  /** Pixels per side of a portrait. */
  portrait: number;
}

export interface TreeSettings extends PlantSettings {
  /** Texels along a side of each shadow map, for trees and undergrowth alike. */
  shade: number;
}

/** Models and pictures of a family of plants. They do not depend on the planet and outlive it. */
export class PlantArt implements TreeTextures {
  readonly models: THREE.BufferGeometry[];
  readonly twigs: THREE.Texture;
  readonly portraits: THREE.WebGLRenderTarget;

  constructor(renderer: THREE.WebGLRenderer, readonly plants: PlantKinds, readonly cell: number) {
    this.models = plants.grow().map((m) => {
      const g = new THREE.BufferGeometry();
      g.setIndex(new THREE.BufferAttribute(m.index, 1));
      g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
      g.setAttribute('aOpen', new THREE.BufferAttribute(m.open, 1));
      g.setAttribute('aInward', new THREE.BufferAttribute(m.inward, 3));
      return g;
    });
    this.twigs = createTwigTexture();
    this.portraits = takePortraits(renderer, plants, this.models, this.twigs, cell);
  }

  dispose(): void {
    for (const m of this.models) m.dispose();
    this.twigs.dispose();
    this.portraits.dispose();
  }
}

/** Most models of one shape at a time. A closed wood has about 900 trees within Ultra's range. */
const MAX_NEAR = 1200;
const GROW_SECONDS = 0.7;
/** Frames after which the buffers of a grove out of sight may go to another. */
const KEEP = 120;

class Stand {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  readonly place: THREE.InstancedBufferAttribute;
  readonly look: THREE.InstancedBufferAttribute;

  constructor(base: THREE.BufferGeometry, material: THREE.Material, capacity: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(base.index);
    for (const [name, a] of Object.entries(base.attributes)) g.setAttribute(name, a);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.look = new THREE.InstancedBufferAttribute(new Uint8Array(capacity * 4), 4, true);
    for (const a of [this.place, this.look]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPlace', this.place);
    g.setAttribute('aLook', this.look);
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = this.mesh.matrixWorldAutoUpdate = false;
  }

  upload(count: number): void {
    for (const a of [this.place, this.look]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * 4);
      a.needsUpdate = true;
    }
  }
}

class Grove extends Stand {
  trees: Trees | null = null;
  lastUsed = 0;
  grown = 0;
}

/** A grove as its shadows need it. */
export interface Caster {
  art: PlantArt;
  /** Too low for its shadow to be seen from far away. */
  low: boolean;
  geometry: THREE.InstancedBufferGeometry;
  center: Vec3;
  up: Vec3;
  radius: number;
  /** Trees of the grove, whether drawn or not, and the distance at which the last ones go. */
  total: number;
  far: number;
  grown: number;
}

export class Forest {
  readonly group = new THREE.Group();
  /** Portraits and models drawn in the last frame. */
  readonly stats = { groves: 0, portraits: 0, models: 0 };
  /** Groves in view, and those close by outside it, whose shadows may fall into it. */
  readonly casters: Caster[] = [];
  /** Grows whenever a caster comes, goes or grows. */
  changes = 0;
  private readonly materials: ReturnType<typeof createTreeMaterials>;
  private readonly quad = new THREE.PlaneGeometry(2, 2);
  private readonly groves = new Map<TileNode, Grove>();
  private readonly free: Grove[] = [];
  private readonly near: Stand[];
  private readonly filled: number[];
  /** Distance up to which plants are models, by kind, and the largest of these. */
  private readonly modelReach: number[];
  private readonly farthest: number;
  private frame = 0;

  /** @param plantsOf the plants that a tile brings along  @param most plants on one tile, at most
   *  @param low whether they are too low to throw shadows that are seen from far away */
  constructor(
    private readonly art: PlantArt, globals: Globals, uLogFC: THREE.IUniform<number>, private readonly settings: PlantSettings, coverage: boolean,
    private readonly plantsOf: (tile: TileData) => Trees | null, private readonly most: number, private readonly low: boolean,
  ) {
    this.materials = createTreeMaterials(art.plants, globals, uLogFC, art, coverage);
    this.filled = new Array<number>(art.models.length).fill(0);
    this.modelReach = art.plants.near.map((n) => n * settings.near);
    this.farthest = Math.max(...this.modelReach);
    this.materials.uNear.value.set(settings.near * 0.72, settings.near);
    this.group.matrixAutoUpdate = false;
    // What stands in front hides ground whose pixels are costly, so draw it first.
    this.near = art.models.map((m) => {
      const s = new Stand(m, this.materials.model, MAX_NEAR);
      s.mesh.renderOrder = -2;
      this.group.add(s.mesh);
      return s;
    });
    rehearse(this.group, [this.materials.model, this.materials.portrait]);
  }

  /** Distance up to which trees stand on a tile of the level that carries them. */
  reach(node: TileNode, splitFactor: number): number {
    return splitFactor * node.size * 2 * 0.95 * this.settings.reach;
  }

  /** @param nodes tiles that carry trees and are part of the picture
   *  @param around tiles with trees close by, in the picture or not */
  update(nodes: ReadonlySet<TileNode>, around: readonly TileNode[], eye: Vec3, splitFactor: number, dt: number): void {
    this.frame++;
    this.filled.fill(0);
    this.stats.groves = this.stats.portraits = 0;
    this.casters.length = 0;
    for (const node of [...nodes, ...around.filter((n) => !nodes.has(n))]) {
      const trees = node.data && this.plantsOf(node.data);
      if (!trees) continue;
      const far = this.reach(node, splitFactor);
      const distance = tileDistance(node, eye);
      const total = trees.place.length / 4;
      const shown = drawn(total, distance, far);
      if (distance >= far || !shown) continue;
      const grove = this.groveFor(node, trees);
      if (grove.grown < 1 || grove.lastUsed !== this.frame - 1) this.changes++;
      grove.lastUsed = this.frame;
      grove.grown = Math.min(1, grove.grown + dt / GROW_SECONDS);
      const { geometry } = grove.mesh;
      geometry.instanceCount = shown;
      this.casters.push({ art: this.art, low: this.low, geometry, center: node.center, up: node.dir, radius: node.boundRadius, total, far, grown: grove.grown });
      grove.mesh.visible = nodes.has(node);
      if (!grove.mesh.visible) continue;
      this.show(grove, node, eye, far, total, shown);
      if (distance < this.farthest) this.gather(trees, node.center, eye);
    }
    for (const [node, grove] of this.groves) {
      if (grove.lastUsed === this.frame) continue;
      if (grove.lastUsed === this.frame - 1) this.changes++;
      grove.mesh.visible = false;
      if (grove.lastUsed > this.frame - KEEP && node.data && this.plantsOf(node.data) === grove.trees) continue;
      this.groves.delete(node);
      this.free.push(grove);
    }
    this.stats.models = 0;
    this.near.forEach((s, k) => {
      const n = this.filled[k];
      s.mesh.visible = n > 0;
      s.mesh.geometry.instanceCount = n;
      if (n) s.upload(n);
      this.stats.models += n;
    });
  }

  private groveFor(node: TileNode, trees: Trees): Grove {
    let grove = this.groves.get(node);
    if (!grove) {
      grove = this.free.pop();
      if (!grove) {
        grove = new Grove(this.quad, this.materials.portrait, this.most);
        grove.mesh.renderOrder = -1;
        this.group.add(grove.mesh);
      }
      grove.trees = null;
      this.groves.set(node, grove);
    }
    if (grove.trees !== trees) {
      grove.trees = trees;
      grove.grown = 0;
      grove.place.array.set(trees.place);
      grove.look.array.set(trees.look);
      grove.upload(trees.place.length / 4);
    }
    return grove;
  }

  private show(grove: Grove, node: TileNode, eye: Vec3, far: number, total: number, shown: number): void {
    const { mesh } = grove;
    const c = node.center;
    mesh.matrixWorld.makeTranslation(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]);
    const u = this.materials.grove;
    const altKm = Math.max(0, (node.data!.minHeight + node.data!.maxHeight) / 2000);
    mesh.onBeforeRender = () => {
      u.uUp.value.set(node.dir[0], node.dir[1], node.dir[2]);
      u.uAltKm.value = altKm;
      u.uCount.value = total;
      u.uFar.value = far;
      u.uGrown.value = grove.grown;
      this.materials.portrait.uniformsNeedUpdate = true;
    };
    this.stats.groves++;
    this.stats.portraits += shown;
  }

  /** Collects the trees of a grove that stand close enough to be models. */
  private gather({ place, look }: Trees, center: Vec3, eye: Vec3): void {
    const [x0, y0, z0] = [center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]];
    const reach = this.modelReach;
    const most = this.farthest ** 2;
    for (let o = 0; o < place.length; o += 4) {
      const x = place[o] + x0;
      const y = place[o + 1] + y0;
      const z = place[o + 2] + z0;
      const far = x * x + y * y + z * z;
      if (far > most) continue;
      const l = look[o + 3];
      const kind = Math.floor(l / VARIANTS);
      if (far > reach[kind] ** 2) continue;
      const model = kind * SHAPES + Math.floor((l % VARIANTS) / FACINGS);
      if (this.filled[model] >= MAX_NEAR) continue;
      const to = this.filled[model]++ * 4;
      const stand = this.near[model];
      const p = stand.place.array;
      p[to] = x;
      p[to + 1] = y;
      p[to + 2] = z;
      p[to + 3] = place[o + 3];
      for (let c = 0; c < 4; c++) stand.look.array[to + c] = look[o + c];
    }
  }

  dispose(): void {
    for (const s of [...this.near, ...this.groves.values(), ...this.free]) s.mesh.geometry.dispose();
    this.quad.dispose();
    retire(this.materials.model, this.materials.portrait);
    this.group.clear();
  }
}
