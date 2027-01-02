/** Frame loop and renderer ownership. Knows nothing about the interface. */
import * as THREE from 'three';
import { dot, length, scale, smoothstep, type Vec3 } from '../core/math';
import { computePose, type CameraState } from '../nav/cameraModel';
import type { Navigator } from '../nav/navigator';
import { createBillowTexture } from '../render/clouds/billows';
import { CloudVolume } from '../render/clouds/volume';
import { createGlobals, type ViewUniforms } from '../render/globals';
import { createNoiseTexture } from '../render/noiseTexture';
import { PostProcess } from '../render/postprocess';
import { clearRetired } from '../render/retire';
import { UNDERGROWTH } from '../render/cover/undergrowthModels';
import { PlantArt } from '../render/trees/forest';
import type { PlantKinds } from '../render/trees/plantKinds';
import { TREES } from '../render/trees/treeModels';
import { Drops } from '../render/weather/drops';
import { Mirror } from '../render/water/mirror';
import { WAVES_LOST } from '../render/water/waves';
import type { TileNode, ViewPoint } from '../terrain/quadtree';
import { generateAtlas } from '../workers/worldService';
import type { Progress } from '../world/atlas/buildAtlas';
import type { Atlas } from '../world/atlas/format';
import { EARTHLIKE, makeWorld } from '../world/config';
import { TREE_LEVEL } from '../world/trees';
import { UNDERGROWTH_LEVEL } from '../world/undergrowth';
import { FrameGovernor, QUALITY, samplesFor, splitFactorFor, type QualityLevel } from './quality';
import { PlanetClock } from './time';
import { type Flora, World } from './world';

const NEAR = 0.4;
const FAR = 2.5e8;

/** Mean scene luminance that needs no correction: temperate land in mid-morning. */
const KEY_LIGHT = 0.3;
/** Trees and shrubs this close throw shadows even when they are out of view themselves, in metres. */
const TREES_AROUND = 500;
const SHRUBS_AROUND = 40;
/** Scene light below which most of the view must lie in the shade: even the open sea has more. */
const SHADE_LIGHT = 0.1;

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly clock = new PlanetClock();
  readonly governor = new FrameGovernor();
  world: World | null = null;
  quality: QualityLevel;
  cloudsVisible = true;
  /** Drawn pixels per CSS pixel. */
  pixelRatio = 1;
  /** Runs every frame before rendering. */
  onFrame: (dt: number) => void = () => {};
  /** The browser took the graphics chip away. There is no world until it gives it back. */
  onLost: () => void = () => {};
  /** The chip is back, and so is the world that was shown, unless another one is on its way. */
  onRestored: () => void = () => {};
  private readonly globals = createGlobals(EARTHLIKE.radius);
  private readonly view: ViewUniforms = {
    uInvProj: { value: new THREE.Matrix4() },
    uCamRot: { value: new THREE.Matrix3() },
    uViewProj: { value: new THREE.Matrix4() },
    uLogFC: { value: 2 / (Math.log(FAR + 1) / Math.LN2) },
  };
  private readonly camera = new THREE.PerspectiveCamera(38, 1, NEAR, FAR);
  post!: PostProcess;
  volume!: CloudVolume;
  private drops!: Drops;
  private mirror!: Mirror;
  private readonly art: { [K in keyof Flora]: PlantArt | null } = { trees: null, undergrowth: null };
  private last = 0;
  /** Of the screen, when the picture was last sized for it. */
  private density = 0;
  private generation = 0;
  private running = false;
  /** Whether a world is being made. */
  private opening = false;
  /** What to rebuild once the graphics chip is back. */
  private parked: { atlas: Atlas; camera: CameraState } | null = null;
  private lost = false;
  /** Settles when the graphics chip is there. */
  private chip: Promise<void> = Promise.resolve();
  private found: () => void = () => {};
  private meterGain = 1;
  private readonly around: TileNode[] = [];
  private readonly beside: TileNode[] = [];
  private cloudFade = 1;

  constructor(readonly canvas: HTMLCanvasElement, quality: QualityLevel) {
    this.quality = quality;
    const context = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false, depth: false });
    if (!context) throw new Error('WebGL 2 is not available in this browser.');
    if (!context.getExtension('EXT_color_buffer_float') && !context.getExtension('EXT_color_buffer_half_float')) {
      throw new Error('This graphics device cannot render high dynamic range images.');
    }
    // A reversed float depth buffer resolves metres at planetary range. Where the
    // extension is missing, logarithmic depth does the same job at some fill cost.
    const reversed = !!context.getExtension('EXT_clip_control');
    this.renderer = new THREE.WebGLRenderer({
      canvas, context, antialias: false, reversedDepthBuffer: reversed, logarithmicDepthBuffer: !reversed,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = true;
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.info.autoReset = false;
    this.globals.uNoise.value = createNoiseTexture();
    this.globals.uBillows.value = createBillowTexture();
    this.equip();
    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
    // After those of three.js, which asks for the chip back and then starts afresh.
    canvas.addEventListener('webglcontextlost', () => this.lose());
    canvas.addEventListener('webglcontextrestored', () => this.recover());
  }

  /** Makes everything drawn with that outlives a world. */
  private equip(): void {
    this.post = new PostProcess();
    this.volume = new CloudVolume(this.globals, this.view);
    this.drops = new Drops(this.globals, this.view);
    this.mirror = new Mirror(this.globals, this.view);
  }

  /** Browsers take the graphics chip away from a page, above all on phones while it is in the
   *  background, and all that was on it is gone. Freed right here, while no call reaches the chip,
   *  nothing is left that would later name things the chip no longer knows. */
  private lose(): void {
    if (this.lost) return;
    this.lost = true;
    this.chip = new Promise((done) => (this.found = done));
    if (this.world) {
      if (!this.opening) this.parked = { atlas: this.world.atlas, camera: { ...this.world.nav.state } };
      this.world.dispose();
      this.world = null;
    }
    for (const name of ['trees', 'undergrowth'] as const) {
      this.art[name]?.dispose();
      this.art[name] = null;
    }
    for (const part of [this.post, this.volume, this.drops, this.mirror]) part.dispose();
    // Their numbers stay in memory and are sent again.
    this.globals.uNoise.value?.dispose();
    this.globals.uBillows.value?.dispose();
    clearRetired(this.renderer.getContext() as WebGL2RenderingContext, performance.now());
    this.onLost();
  }

  private recover(): void {
    if (!this.lost) return;
    this.lost = false;
    this.equip();
    const { parked } = this;
    this.parked = null;
    if (parked) this.show(parked.atlas, parked.camera);
    this.resize();
    this.found();
    this.onRestored();
  }

  private show(atlas: Atlas, camera: CameraState): World {
    const old = this.world;
    this.world = new World(atlas, this.renderer, this.globals, this.view, QUALITY[this.quality], camera, this.flora());
    old?.dispose();
    return this.world;
  }

  get nav(): Navigator | null {
    return this.world?.nav ?? null;
  }

  /** Builds a planet. Later calls supersede earlier ones still in progress. */
  async load(seed: string, camera: CameraState, onProgress: Progress): Promise<World | null> {
    const ticket = ++this.generation;
    this.opening = true;
    this.parked = null;
    try {
      const atlas = await generateAtlas(makeWorld(seed), (f, s) => {
        if (ticket === this.generation) onProgress(f, s);
      });
      await this.chip;
      return ticket === this.generation ? this.show(atlas, camera) : null;
    } finally {
      if (ticket === this.generation) this.opening = false;
    }
  }

  /** Rebuilds tiles at a new quality without regenerating geography. */
  setQuality(level: QualityLevel): void {
    if (level === this.quality) return;
    this.quality = level;
    this.governor.renderScale = this.governor.detailScale = 1;
    if (this.lost) return;
    if (this.world) this.show(this.world.atlas, { ...this.world.nav.state });
    this.resize();
  }

  private flora(): Flora {
    const q = QUALITY[this.quality];
    const get = (name: keyof Flora, plants: PlantKinds): PlantArt => {
      const { portrait } = q[name];
      if (this.art[name]?.cell !== portrait) {
        this.art[name]?.dispose();
        this.art[name] = new PlantArt(this.renderer, plants, portrait);
      }
      return this.art[name];
    };
    return { trees: get('trees', TREES), undergrowth: get('undergrowth', UNDERGROWTH) };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.renderer.setAnimationLoop((t) => this.tick(t));
  }

  resize(): void {
    this.density = window.devicePixelRatio;
    if (this.lost) return;
    const w = Math.max(2, this.canvas.clientWidth);
    const h = Math.max(2, this.canvas.clientHeight);
    const q = QUALITY[this.quality];
    const density = Math.min(window.devicePixelRatio || 1, q.maxPixelRatio);
    this.pixelRatio = density * this.governor.renderScale;
    // Whole pixels, set directly. Given a ratio, three.js rounds the canvas down but the area it
    // draws to up, and the picture comes out stretched by a pixel and slightly blurred.
    const width = Math.max(2, Math.round(w * this.pixelRatio));
    const height = Math.max(2, Math.round(h * this.pixelRatio));
    this.renderer.setSize(width, height, false);
    this.post.setSize(width, height, samplesFor(q.msaa, density));
    this.drops.count = q.drops;
    this.mirror.steps = q.mirror;
    this.mirror.setSize(this.post.target.width, this.post.target.height);
    // About as large to the eye on a dense screen as on others, which saves many rays there.
    this.volume.setSize(width, height, { ...q.clouds, coarse: Math.max(q.clouds.coarse, Math.min(3, Math.round(q.clouds.coarse * this.pixelRatio))) });
  }

  private viewPoint(eye: Vec3, look: Vec3, up: Vec3, right: Vec3, tan: number, aspect: number): ViewPoint {
    // Side planes only, opened slightly so tiles exist just before they scroll in.
    const t = tan * 1.06;
    const a = Math.atan(t * aspect);
    const b = Math.atan(t);
    const mix = (n: Vec3, angle: number): Vec3 => {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      return [n[0] * c + look[0] * s, n[1] * c + look[1] * s, n[2] * c + look[2] * s];
    };
    const neg = (v: Vec3): Vec3 => scale(v, -1);
    const q = QUALITY[this.quality];
    // Few tiles are in view from orbit, so spend the budget on finer ones.
    const sharpen = 1 + 0.9 * smoothstep(1.5e5, 2.5e6, length(eye) - (this.world?.radius ?? 0));
    return {
      eye, planes: [mix(right, a), mix(neg(right), a), mix(up, b), mix(neg(up), b)],
      splitFactor: splitFactorFor(q.texels, q.texelPixels, this.canvas.clientHeight, tan) * this.governor.detailScale * sharpen,
    };
  }

  private tick(now: number): void {
    const ms = this.last ? now - this.last : 16.7;
    this.last = now;
    const dt = Math.min(0.1, ms / 1000);
    if (!this.world) this.governor.observeIdle(ms);
    // The density alone changes when the window moves to another screen, which no event tells.
    else if (this.governor.tick(ms) || window.devicePixelRatio !== this.density) this.resize();
    this.step(dt);
  }

  /** Advances and draws one frame. Exposed so tests can drive time explicitly. */
  step(dt: number): void {
    this.renderer.info.reset();
    const world = this.world;
    if (!world) return;
    const g = this.globals;
    const nav = world.nav;
    const aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    this.onFrame(dt);
    this.clock.update(dt);
    // On tall screens hold the horizontal view instead, so the globe still fits.
    const narrow = Math.min(1, aspect / 1.05);
    nav.lens = { tanHalfFov: Math.tan((nav.fov * Math.PI) / 360) / narrow, aspect };
    nav.update(dt);

    const { eye, look, up, right } = nav.pose;
    const cam = this.camera;
    cam.fov = (Math.atan(nav.lens.tanHalfFov) * 360) / Math.PI;
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
    cam.matrixWorld.set(
      right[0], up[0], -look[0], 0,
      right[1], up[1], -look[1], 0,
      right[2], up[2], -look[2], 0,
      0, 0, 0, 1,
    );
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    this.view.uInvProj.value.copy(cam.projectionMatrixInverse);
    this.view.uCamRot.value.setFromMatrix4(cam.matrixWorld);
    this.view.uViewProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

    const r = length(eye);
    const altitude = r - world.radius;
    const upDir = scale(eye, 1 / r);
    const sun = this.clock.sunDirection;
    g.uCamUp.value.set(upDir[0], upDir[1], upDir[2]);
    g.uCamH.value = Math.max(0.0005, altitude / 1000);
    g.uSunDir.value.set(sun[0], sun[1], sun[2]);
    g.uPixelAngle.value = (2 * nav.lens.tanHalfFov) / this.post.target.height;
    g.uTime.value = (g.uTime.value + dt) % 3600;
    const drift = this.clock.elapsed / world.radius;
    g.uCloudSpin.value.set(Math.cos(drift * 9), Math.sin(drift * 9), Math.cos(drift * 21), Math.sin(drift * 21));
    g.uCloudPhase.value = (this.clock.elapsed / 90_000) % 64;
    this.cloudFade += ((this.cloudsVisible ? 1 : 0) - this.cloudFade) * Math.min(1, dt * 4);
    if (this.cloudFade < 0.002) this.cloudFade = 0;
    g.uCloudAmount.value = this.cloudFade;
    // Overcast breaks up on the way down, so descending rarely ends in blank white.
    g.uCloudThin.value = 0.4 * smoothstep(1.8e5, 3e4, altitude);
    // The volume appears in front of the sheet before that goes, or the ground would show through.
    const near = this.cloudFade * smoothstep(1.7e5, 1.2e5, altitude);
    g.uCloudSolid.value = smoothstep(1.7e5, 1.2e5, altitude);
    world.weather.update(eye, altitude, sun, dt);
    world.clouds.depth = QUALITY[this.quality].clouds.veil;
    world.clouds.update(altitude / 1000, this.cloudFade > 0, smoothstep(9e4, 1.2e5, altitude), near > 0);

    const a = -(this.clock.hours / 24) * 2 * Math.PI;
    world.sky.skyRotation.value.set(Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a));
    world.sky.projection.value.copy(cam.projectionMatrix);
    world.sky.pointScale.value = this.pixelRatio;
    const inAir = smoothstep(9e4, 2.5e4, altitude);
    world.sky.starGain.value = 1 - inAir * (1 - smoothstep(-0.07, -0.26, dot(upDir, sun)));

    // Orbit is exposed for sunlit cloud tops, the ground for landscape.
    this.post.exposure = (0.88 + 0.36 * smoothstep(4e6, 2e4, altitude)) * this.adaptation(dot(upDir, sun), altitude) * this.autoExposure(dt, dot(upDir, sun), altitude);

    const view = this.viewPoint(eye, look, up, right, nav.lens.tanHalfFov, aspect);
    world.terrain.update(view, look, dt, this.prefetchView(nav, aspect));
    world.terrain.carriersNear(eye, TREES_AROUND, TREE_LEVEL, this.around);
    world.forest.update(world.terrain.wooded, this.around, eye, view.splitFactor, dt);
    world.terrain.carriersNear(eye, SHRUBS_AROUND, UNDERGROWTH_LEVEL, this.beside);
    world.undergrowth.update(world.terrain.finest, this.beside, eye, view.splitFactor, dt);
    const ground = world.terrain.heightAt(upDir);
    world.terrain.lively = this.mirror.wanted(altitude - ground) || (altitude - ground) * this.globals.uPixelAngle.value < WAVES_LOST;
    world.wind.update(eye, dt);
    world.sea.update(eye, altitude - ground, dt);
    world.probe.update(eye, ground);
    world.cover.update(world.terrain.finest, world.terrain.look, eye, view.planes, dt);
    const { drawn } = world.shadows;
    world.shadows.update(eye, ground, sun, world.terrain.roots, world.terrain.changes, dt);
    const casters = [...world.forest.casters, ...world.undergrowth.casters];
    world.treeShadows.update(eye, ground, sun, casters, world.forest.changes + world.undergrowth.changes, world.shadows.drawn > drawn, dt);

    const picture = this.post.target;
    // Once at the start as well: shaders take a while to compile, which nobody notices then.
    const clouded = near > 0 || !this.volume.rehearsed;
    const mirrored = (world.terrain.watery && this.mirror.wanted(altitude - ground)) || !this.mirror.rehearsed;
    picture.resolveDepthBuffer = clouded || mirrored;
    this.mirror.aim(eye, altitude - ground);
    this.renderer.setRenderTarget(picture);
    this.renderer.render(world.scene, cam);
    if (clouded) {
      this.volume.render(this.renderer, picture, eye, nav.state.range, cam, near, dt);
      if (mirrored) this.mirror.keep(this.renderer, near > 0 ? this.volume.target.texture : picture.texture, picture.depthTexture, cam, eye);
      this.drops.render(this.renderer, this.volume.target, picture.depthTexture, cam, eye, altitude - ground, dt);
      if (world.clouds.over.visible) {
        // Reflections keep a picture of their own, and may have been the last to draw.
        this.renderer.setRenderTarget(this.volume.target);
        this.renderer.autoClear = false;
        this.renderer.render(world.clouds.over, cam);
        this.renderer.autoClear = true;
      }
    } else {
      this.volume.reset();
      if (mirrored) this.mirror.keep(this.renderer, picture.texture, picture.depthTexture, cam, eye);
    }
    if (!mirrored) this.mirror.reset();
    this.post.render(this.renderer, near > 0 ? this.volume.target : picture);
    clearRetired(this.renderer.getContext() as WebGL2RenderingContext, performance.now());
  }

  /** Holds back exposure over snow, sand and glint, and opens up a little under dark forest and
   *  more in the shade of mountains. Partial by design: snow should still look brighter than
   *  woodland, and shade darker than sunlight. */
  private autoExposure(dt: number, sunHeight: number, altitude: number): number {
    const light = this.post.sceneLight;
    const weight = smoothstep(3e6, 2e5, altitude) * smoothstep(0.02, 0.2, sunHeight);
    const open = (key: number) => Math.pow(key / light!, 0.6);
    const wanted = light === null ? 1 : light < SHADE_LIGHT ? Math.min(2.3, 1.25 * open(SHADE_LIGHT)) : Math.min(1.25, Math.max(0.5, open(KEY_LIGHT)));
    this.meterGain += (1 + (wanted - 1) * weight - this.meterGain) * Math.min(1, dt * 1.6);
    return this.meterGain;
  }

  /** Eyes adjust to dusk near the ground; from orbit the exposure stays photographic. */
  private adaptation(sunHeight: number, altitude: number): number {
    const dusk = smoothstep(0.16, -0.05, sunHeight);
    const night = smoothstep(-0.04, -0.24, sunHeight);
    const open = 1 + 2.6 * dusk + 46 * night;
    const low = smoothstep(3.2e6, 2.5e5, altitude);
    return 1 + (open - 1) * low;
  }

  /** During the second half of a flight, start loading the destination. */
  private prefetchView(nav: Navigator, aspect: number): ViewPoint | null {
    const f = nav.flight;
    if (!f || !this.world || f.elapsed < f.duration * 0.35) return null;
    const p = computePose(f.to, this.world.radius);
    return this.viewPoint(p.eye, p.look, p.up, p.right, nav.lens.tanHalfFov, aspect);
  }
}
