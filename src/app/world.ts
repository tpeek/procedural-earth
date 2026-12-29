/** One loaded planet: its atlas, workers, terrain, weather and camera. Everything
 *  here is created for a seed and disposed of together when the seed changes. */
import * as THREE from 'three';
import { subSeed } from '../core/rng';
import { CameraState } from '../nav/cameraModel';
import { Navigator } from '../nav/navigator';
import { AtmosphereTables } from '../render/atmosphere';
import { bakeCloudMap, CloudLayers, type ViewUniforms } from '../render/clouds';
import type { Globals } from '../render/globals';
import { GroundShadows } from '../render/shadows';
import { Sky } from '../render/sky';
import { Forest, type TreeArt } from '../render/trees/forest';
import { TreeShadows } from '../render/trees/treeShadows';
import { TerrainRenderer } from '../terrain/terrainRenderer';
import { TileWorkerPool } from '../workers/worldService';
import type { Atlas } from '../world/atlas/format';
import type { QualitySettings } from './quality';

export class World {
  readonly scene = new THREE.Scene();
  readonly pool: TileWorkerPool;
  readonly terrain: TerrainRenderer;
  readonly forest: Forest;
  readonly shadows: GroundShadows;
  readonly treeShadows: TreeShadows;
  readonly clouds: CloudLayers;
  readonly sky: Sky;
  readonly nav: Navigator;
  readonly radius: number;
  private readonly tables: AtmosphereTables;
  private readonly cloudMap: THREE.WebGLCubeRenderTarget;

  constructor(
    readonly atlas: Atlas, renderer: THREE.WebGLRenderer, globals: Globals, view: ViewUniforms,
    quality: QualitySettings, camera: CameraState, trees: TreeArt,
  ) {
    this.radius = atlas.config.radius;
    globals.uRg.value = this.radius / 1000;
    globals.uRt.value = this.radius / 1000 + 100;
    this.tables = new AtmosphereTables(renderer, globals);
    this.cloudMap = bakeCloudMap(renderer, atlas, quality.cloudMap);
    globals.uCloudMap.value = this.cloudMap.texture;
    this.pool = new TileWorkerPool(atlas);
    this.terrain = new TerrainRenderer(this.pool, this.radius, globals, view.uLogFC, {
      options: { texels: quality.texels, quads: quality.quads },
      cacheSize: quality.cacheSize, anisotropy: quality.anisotropy, uploadsPerFrame: 8,
    });
    this.terrain.material.tile.uAirSteps.value = quality.airSteps;
    this.shadows = new GroundShadows(renderer, globals, quality.shadows, this.radius, quality.quads);
    this.forest = new Forest(trees, globals, view.uLogFC, quality.trees, quality.msaa > 0);
    this.treeShadows = new TreeShadows(renderer, globals, trees, quality.trees.shade, this.radius);
    this.terrain.treeReach = (node, splitFactor) => this.forest.reach(node, splitFactor);
    this.clouds = new CloudLayers(globals, view);
    this.sky = new Sky(globals, view, subSeed(atlas.config.seed, 'stars'));
    this.scene.add(this.sky.stars, this.forest.group, this.terrain.group, this.sky.dome, this.clouds.low, this.clouds.high);
    this.scene.matrixWorldAutoUpdate = false;
    this.nav = new Navigator(camera, this.radius, (d) => this.terrain.heightAt(d));
    this.nav.snap();
  }

  dispose(): void {
    this.pool.dispose();
    this.terrain.dispose();
    this.forest.dispose();
    this.shadows.dispose();
    this.treeShadows.dispose();
    this.clouds.dispose();
    this.sky.dispose();
    this.cloudMap.dispose();
    this.tables.dispose();
  }
}
