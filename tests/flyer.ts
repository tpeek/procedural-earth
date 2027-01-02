import { QUALITY, splitFactorFor } from '../src/app/quality';
import { faceToDir } from '../src/core/cubeSphere';
import { dot, length, scale, sub, type Vec3 } from '../src/core/math';
import { computePose, naturalTilt, type CameraState } from '../src/nav/cameraModel';
import { Navigator } from '../src/nav/navigator';
import { createGlobals } from '../src/render/globals';
import type { TileNode, ViewPoint } from '../src/terrain/quadtree';
import { TerrainRenderer } from '../src/terrain/terrainRenderer';
import type { TileData, TileKey } from '../src/world/tileBuilder';
import type { TileWorkerPool } from '../src/workers/worldService';

export const R = 6_371_000;
export const HIGH = QUALITY.high;
/** Tiles need no real content here, so they are as small as can be. */
export const options = { texels: 4, quads: 2 };

export function blank(key: TileKey): TileData {
  const n = 2 ** key.level;
  const at = (i: number, j: number) => scale(faceToDir(key.face, -1 + (2 * (key.ix + i)) / n, -1 + (2 * (key.iy + j)) / n), R);
  const center = at(0.5, 0.5);
  return {
    key, center, boundRadius: Math.max(length(sub(at(0, 0), center)), length(sub(at(1, 0), center))), minHeight: 0, maxHeight: 0, dry: true,
    heights: new Float32Array(9), position: new Float32Array(51), morph: new Float32Array(51), index: new Uint16Array(72),
    color: new Uint8Array(100), trees: null, undergrowth: null, bloom: 0, data: new Uint16Array(100),
  };
}

/** Workers that finish the oldest tiles first, a fixed number of them per frame. */
export class FakePool {
  private readonly queue: (() => void)[] = [];
  made: string[] = [];
  constructor(private readonly depth: number, private readonly speed: number) {}
  get capacity() {
    return this.depth - this.queue.length;
  }
  requestTile(key: TileKey, _: unknown, done: (t: TileData, ms: number) => void): void {
    this.queue.push(() => {
      this.made.push(`${key.face}/${key.level}/${key.ix}/${key.iy}`);
      done(blank(key), 8);
    });
  }
  observe(): void {}
  work(): void {
    for (const f of this.queue.splice(0, this.speed)) f();
  }
}

/** The app's frame loop without the drawing. */
export class Flyer {
  readonly pool: FakePool;
  readonly terrain: TerrainRenderer;
  readonly nav: Navigator;
  most = 0;
  constructor(readonly limit: number, uploadsPerFrame: number, start: CameraState, speed = 9, private readonly height = 800) {
    this.pool = new FakePool(16, speed);
    this.terrain = new TerrainRenderer(this.pool as unknown as TileWorkerPool, R, createGlobals(R), { value: 1 }, { options, cacheSize: limit, anisotropy: 1, uploadsPerFrame });
    this.nav = new Navigator(start, R, () => 0);
    this.nav.snap();
  }

  view(s: CameraState): { view: ViewPoint; look: Vec3 } {
    const { eye, look, up, right } = computePose(s, R);
    const tan = this.nav.lens.tanHalfFov;
    const side = (n: Vec3, sign: number, t: number): Vec3 => {
      const a = Math.atan(t * 1.06);
      return [0, 1, 2].map((k) => sign * n[k] * Math.cos(a) + look[k] * Math.sin(a)) as Vec3;
    };
    const planes = [side(right, 1, tan * 1.6), side(right, -1, tan * 1.6), side(up, 1, tan), side(up, -1, tan)];
    return { view: { eye, planes, splitFactor: splitFactorFor(HIGH.texels, HIGH.texelPixels, this.height, tan) }, look };
  }

  step(ahead: CameraState | null = null): void {
    this.pool.work();
    this.nav.update(1 / 60);
    const f = this.nav.flight;
    const to = ahead ?? (f && f.elapsed > f.duration * 0.35 ? f.to : null);
    const { view, look } = this.view(this.nav.state);
    this.terrain.update(view, look, 1 / 60, to && this.view(to).view);
    this.most = Math.max(this.most, this.terrain.stats.slots);
    for (const n of this.drawn) if (!n.slot?.mesh.visible) throw new Error('a tile on screen was released');
  }

  get drawn(): TileNode[] {
    return (this.terrain as unknown as { drawn: TileNode[] }).drawn;
  }

  /** Goes somewhere at once, without the flight. */
  jump(to: CameraState): void {
    const flight = this.nav.flyTo(to);
    flight.elapsed = flight.duration;
  }

  /** How many levels the coarsest tile within `angle` of the screen's centre falls short. */
  short(angle: number): number {
    const { view, look } = this.view(this.nav.state);
    let worst = 0;
    for (const n of this.drawn) {
      const to = sub(n.center, view.eye);
      const l = length(to);
      const off = Math.acos(Math.min(1, dot(to, look) / l)) - Math.asin(Math.min(1, n.boundRadius / l));
      if (off < angle) worst = Math.max(worst, Math.log2((view.splitFactor * n.size) / Math.max(1, l - n.boundRadius)));
    }
    return worst;
  }

  settle(frames = 900): boolean {
    for (let i = 0; i < frames; i++) {
      this.step();
      if (this.terrain.settled) return true;
    }
    return false;
  }
}

export const place = (lat: number, lon: number, range: number, heading = 0): CameraState => ({ lat, lon, range, heading, tilt: naturalTilt(range) });
