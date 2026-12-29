/** Draws the trees around the viewer. Tiles bring them along from the workers; this class keeps
 *  their buffers, thins them out with distance and swaps in models where one stands close. */
import * as THREE from 'three';
import type { Vec3 } from '../../core/math';
import { type TileNode, tileDistance } from '../../terrain/quadtree';
import { KINDS, MAX_TREES, TURNS, type Trees } from '../../world/trees';
import type { Globals } from '../globals';
import { retire } from '../retire';
import { takePortraits } from './portraits';
import { createTreeMaterials, share, type TreeTextures } from './treeMaterial';
import { growTrees } from './treeModels';
import { createTwigTexture } from './twigTexture';

export interface TreeSettings {
  /** How far trees reach, as a share of the distance up to which their tiles are loaded. */
  reach: number;
  /** Distance up to which trees are models, metres. */
  near: number;
  /** Pixels per side of a portrait. */
  portrait: number;
}

/** Models and pictures of the trees. They do not depend on the planet and outlive it. */
export class TreeArt implements TreeTextures {
  readonly models: THREE.BufferGeometry[];
  readonly twigs: THREE.Texture;
  readonly portraits: THREE.WebGLRenderTarget;

  constructor(renderer: THREE.WebGLRenderer, readonly cell: number) {
    this.models = growTrees().map((m) => {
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
    this.portraits = takePortraits(renderer, this.models, this.twigs, cell);
  }

  dispose(): void {
    for (const m of this.models) m.dispose();
    this.twigs.dispose();
    this.portraits.dispose();
  }
}

/** Most models of one kind at a time. A closed wood has about 900 trees within Ultra's range. */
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

export class Forest {
  readonly group = new THREE.Group();
  /** Portraits and models drawn in the last frame. */
  readonly stats = { groves: 0, portraits: 0, models: 0 };
  private readonly materials: ReturnType<typeof createTreeMaterials>;
  private readonly quad = new THREE.PlaneGeometry(2, 2);
  private readonly groves = new Map<TileNode, Grove>();
  private readonly free: Grove[] = [];
  private readonly near: Stand[];
  private readonly filled = new Array<number>(KINDS).fill(0);
  private frame = 0;

  constructor(art: TreeArt, globals: Globals, uLogFC: THREE.IUniform<number>, private readonly settings: TreeSettings, coverage: boolean) {
    this.materials = createTreeMaterials(globals, uLogFC, art, coverage);
    this.materials.uNear.value.set(settings.near * 0.72, settings.near);
    this.group.matrixAutoUpdate = false;
    // What stands in front hides ground whose pixels are costly, so draw it first.
    this.near = art.models.map((m) => {
      const s = new Stand(m, this.materials.model, MAX_NEAR);
      s.mesh.renderOrder = -2;
      this.group.add(s.mesh);
      return s;
    });
  }

  /** Distance up to which trees stand on a tile of the level that carries them. */
  reach(node: TileNode, splitFactor: number): number {
    return splitFactor * node.size * 2 * 0.95 * this.settings.reach;
  }

  /** @param nodes tiles that carry trees and are part of the picture */
  update(nodes: Iterable<TileNode>, eye: Vec3, splitFactor: number, dt: number): void {
    this.frame++;
    this.filled.fill(0);
    this.stats.groves = this.stats.portraits = 0;
    for (const node of nodes) {
      const trees = node.data?.trees;
      if (!trees) continue;
      const far = this.reach(node, splitFactor);
      const distance = tileDistance(node, eye);
      const total = trees.place.length / 4;
      const shown = Math.min(total, Math.ceil(total * (share(distance, far) + 0.01)));
      if (distance >= far || !shown) continue;
      const grove = this.groveFor(node, trees);
      grove.lastUsed = this.frame;
      grove.grown = Math.min(1, grove.grown + dt / GROW_SECONDS);
      this.show(grove, node, eye, far, total, shown);
      if (distance < this.settings.near) this.gather(trees, node.center, eye);
    }
    for (const [node, grove] of this.groves) {
      if (grove.lastUsed === this.frame) continue;
      grove.mesh.visible = false;
      if (grove.lastUsed > this.frame - KEEP && node.data?.trees === grove.trees) continue;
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
        grove = new Grove(this.quad, this.materials.portrait, MAX_TREES);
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
    mesh.visible = true;
    mesh.geometry.instanceCount = shown;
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
    const reach = this.settings.near ** 2;
    for (let o = 0; o < place.length; o += 4) {
      const x = place[o] + x0;
      const y = place[o + 1] + y0;
      const z = place[o + 2] + z0;
      if (x * x + y * y + z * z > reach) continue;
      const kind = Math.floor(look[o + 3] / TURNS);
      if (this.filled[kind] >= MAX_NEAR) continue;
      const to = this.filled[kind]++ * 4;
      const stand = this.near[kind];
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
