/** One loaded planet: its atlas, workers, terrain, weather and camera. Everything
 *  here is created for a seed and disposed of together when the seed changes. */
import * as THREE from 'three';
import { subSeed } from '../core/rng';
import { CameraState } from '../nav/cameraModel';
import { Navigator } from '../nav/navigator';
import { AtmosphereTables } from '../render/atmosphere';
import { CloudDecks } from '../render/clouds/decks';
import { bakeCloudMap, CoverMap } from '../render/clouds/weather';
import { GroundCover } from '../render/cover/groundCover';
import type { Globals, ViewUniforms } from '../render/globals';
import { LightProbe } from '../render/lightProbe';
import { GroundShadows } from '../render/shadows';
import { Sky } from '../render/sky';
import { Forest, type PlantArt } from '../render/trees/forest';
import { TreeShadows } from '../render/trees/treeShadows';
import { Weather } from '../render/weather/weather';
import { Sea } from '../render/water/sea';
import { Wind } from '../render/wind';
import { MAX_LEVEL } from '../terrain/quadtree';
import { TerrainRenderer } from '../terrain/terrainRenderer';
import { TileWorkerPool } from '../workers/worldService';
import type { Atlas } from '../world/atlas/format';
import { tileSize } from '../world/tileBuilder';
import { MAX_TREES } from '../world/trees';
import { MAX_UNDERGROWTH } from '../world/undergrowth';
import type { QualitySettings } from './quality';

/** Models and pictures of everything that grows, in the sizes that one quality asks for. */
export interface Flora {
  trees: PlantArt;
  undergrowth: PlantArt;
}

export class World {
  readonly scene = new THREE.Scene();
  readonly pool: TileWorkerPool;
  readonly terrain: TerrainRenderer;
  readonly forest: Forest;
  readonly undergrowth: Forest;
  readonly shadows: GroundShadows;
  readonly treeShadows: TreeShadows;
  readonly cover: GroundCover;
  readonly probe: LightProbe;
  readonly wind: Wind;
  readonly weather: Weather;
  readonly sea: Sea;
  readonly clouds: CloudDecks;
  readonly sky: Sky;
  readonly nav: Navigator;
  readonly radius: number;
  private readonly tables: AtmosphereTables;
  private readonly cloudMap: THREE.WebGLCubeRenderTarget;

  constructor(
    readonly atlas: Atlas, renderer: THREE.WebGLRenderer, globals: Globals, view: ViewUniforms,
    quality: QualitySettings, camera: CameraState, flora: Flora,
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
    this.terrain.materials.tile.uAirSteps.value = quality.airSteps;
    this.shadows = new GroundShadows(renderer, globals, quality.shadows, this.radius, quality.quads);
    this.forest = new Forest(flora.trees, globals, view.uLogFC, quality.trees, quality.msaa > 0, (t) => t.trees, MAX_TREES, false);
    this.undergrowth = new Forest(flora.undergrowth, globals, view.uLogFC, quality.undergrowth, quality.msaa > 0, (t) => t.undergrowth, MAX_UNDERGROWTH, true);
    this.treeShadows = new TreeShadows(renderer, globals, [flora.trees, flora.undergrowth], quality.trees.shade, this.radius);
    this.cover = new GroundCover(renderer.getContext() as WebGL2RenderingContext, globals, view.uLogFC, quality.cover, quality.texels, quality.quads, tileSize(this.radius, MAX_LEVEL));
    this.probe = new LightProbe(renderer, globals);
    this.wind = new Wind(globals);
    this.weather = new Weather(globals, atlas, this.pool, CoverMap.read(renderer, atlas));
    this.sea = new Sea(globals, atlas.config.radius, this.pool);
    this.terrain.treeReach = (node, splitFactor) => this.forest.reach(node, splitFactor);
    this.clouds = new CloudDecks(globals, view);
    this.sky = new Sky(globals, view, subSeed(atlas.config.seed, 'stars'));
    this.scene.add(this.sky.stars, this.forest.group, this.undergrowth.group, this.cover.group, this.terrain.group, this.sky.dome, this.clouds.low, this.clouds.high);
    this.scene.matrixWorldAutoUpdate = false;
    this.nav = new Navigator(camera, this.radius, (d) => this.terrain.heightAt(d));
    this.nav.snap();
  }

  dispose(): void {
    this.pool.dispose();
    this.terrain.dispose();
    this.forest.dispose();
    this.undergrowth.dispose();
    this.shadows.dispose();
    this.treeShadows.dispose();
    this.cover.dispose();
    this.probe.dispose();
    this.weather.dispose();
    this.sea.dispose();
    this.clouds.dispose();
    this.sky.dispose();
    this.cloudMap.dispose();
    this.tables.dispose();
  }
}
