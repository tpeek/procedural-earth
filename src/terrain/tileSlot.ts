/** GPU resources for one resident tile. Slots are recycled rather than disposed, so
 *  memory is bounded by the cache size however far the user travels. */
import * as THREE from 'three';
import { type Level, mipLevels } from '../world/texels';
import type { TileData, TileOptions } from '../world/tileBuilder';
import { buildTileUv } from '../world/tileBuilder';

export class SharedTileGeometry {
  readonly uv: THREE.BufferAttribute;
  readonly levels: readonly Level[];
  constructor(readonly options: TileOptions) {
    this.uv = new THREE.BufferAttribute(buildTileUv(options.quads), 2);
    this.levels = mipLevels(options.texels + 1);
  }
}

export class TileSlot {
  readonly mesh: THREE.Mesh;
  readonly color: THREE.DataTexture;
  readonly data: THREE.DataTexture;
  private readonly position: THREE.BufferAttribute;
  private readonly morph: THREE.BufferAttribute;
  private readonly index: THREE.BufferAttribute;

  constructor(private readonly shared: SharedTileGeometry, material: THREE.Material, anisotropy: number) {
    const V = shared.options.quads + 1;
    const vertices = V * V + 4 * shared.options.quads;
    const T = shared.options.texels + 1;
    this.position = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
    this.morph = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
    const Q = shared.options.quads;
    this.index = new THREE.BufferAttribute(new Uint16Array(Q * Q * 6 + 24 * Q), 1);
    this.index.setUsage(THREE.DynamicDrawUsage);
    this.position.setUsage(THREE.DynamicDrawUsage);
    this.morph.setUsage(THREE.DynamicDrawUsage);
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(this.index);
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aMorph', this.morph);
    geometry.setAttribute('aUv', shared.uv);
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.matrixWorldAutoUpdate = false;

    this.color = new THREE.DataTexture(null, T, T, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.color.colorSpace = THREE.SRGBColorSpace;
    this.data = new THREE.DataTexture(null, T, T, THREE.RGBAFormat, THREE.HalfFloatType);
    for (const t of [this.color, this.data]) {
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      // The workers made them, which is far cheaper than leaving it to the graphics card.
      t.generateMipmaps = false;
      t.anisotropy = anisotropy;
    }
  }

  fill(tile: TileData): void {
    this.position.array = tile.position;
    this.morph.array = tile.morph;
    this.index.array = tile.index;
    this.index.needsUpdate = true;
    this.position.needsUpdate = true;
    this.morph.needsUpdate = true;
    const { levels } = this.shared;
    const split = (all: Uint8Array | Uint16Array) =>
      levels.map(({ start, width }) => ({ data: all.subarray(start, start + width * width * 4), width, height: width }));
    this.color.mipmaps = split(tile.color);
    this.data.mipmaps = split(tile.data);
    this.color.needsUpdate = true;
    this.data.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.color.dispose();
    this.data.dispose();
  }
}
