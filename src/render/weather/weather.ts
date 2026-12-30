/** The weather around the camera: asks the climate how clear the air is and whether it is cold enough
 *  for snow, and the workers where fog can lie. */
import * as THREE from 'three';
import { dot, length, scale, smoothstep, type Vec3 } from '../../core/math';
import type { TileWorkerPool } from '../../workers/worldService';
import type { Atlas } from '../../world/atlas/format';
import { FOG_REACH, FOG_TEXELS, type FogMap } from '../../world/fogMap';
import { LAPSE } from '../../world/surface';
import { toHalf } from '../../world/texels';
import { climateAt, fogHour, haziness, type LocalClimate } from '../../world/weather';
import { BASE_KM, FOLLOW } from '../clouds/shape';
import { type CoverMap, lowCover, rainfall } from '../clouds/weather';
import type { Globals } from '../globals';

/** Light lost per km in thick fog: one can see some 250 m. */
const THICK = 15;
/** Altitudes in metres between which fog appears on the way down, and local haze. */
const FOG_FROM = 6e4;
const FOG_FULL = 2.5e4;
const HAZE_FROM = 2.2e5;
const HAZE_FULL = 2e4;
/** Ask for a new map once the camera is this far from the middle of the old one, metres. */
const STRAY = 13_000;
const APPEAR_SECONDS = 1.5;

export class Weather {
  /** True when no better map of the fog is on its way. */
  settled = true;
  climate: LocalClimate = { rain: 0, warmth: 15 };
  map: FogMap | null = null;
  /** What falls around the camera, 0..1, and how much of it is snow. */
  falling = 0;
  snow = 0;
  /** How deep in fog the camera is, 0..1. */
  fog = 0;
  private asked = false;
  private strength = 0;
  private readonly texture: THREE.DataTexture;
  private readonly texels = new Uint16Array(FOG_TEXELS * FOG_TEXELS * 2);
  private disposed = false;

  constructor(private readonly globals: Globals, private readonly atlas: Atlas, private readonly pool: Pick<TileWorkerPool, 'fog'>, private readonly cover: CoverMap | null) {
    this.texture = new THREE.DataTexture(this.texels, FOG_TEXELS, FOG_TEXELS, THREE.RGFormat, THREE.HalfFloatType);
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    globals.uFogMap.value = this.texture;
    globals.uFog.value.set(0, 0, 0, 0);
  }

  /** @param altitude of the eye above the sea, metres */
  update(eye: Vec3, altitude: number, sun: Vec3, dt: number): void {
    const g = this.globals;
    const up = scale(eye, 1 / length(eye));
    this.climate = climateAt(this.atlas, up);
    g.uWarmth.value = this.climate.warmth;
    this.look(up, altitude / 1000);
    // From orbit the planet keeps its even veil.
    g.uHaze.value = 1 + (haziness(this.climate) - 1) * smoothstep(HAZE_FROM, HAZE_FULL, altitude);

    const near = smoothstep(FOG_FROM, FOG_FULL, altitude);
    const away = this.map ? Math.hypot(...up.map((v, k) => v - this.map!.center[k])) * this.atlas.config.radius : Infinity;
    const wanted = near > 0 && away > STRAY;
    if (wanted && !this.asked) {
      this.asked = true;
      void this.pool.fog(up).then((map) => {
        if (!this.disposed) this.take(map);
      });
    }
    this.settled = !this.asked && !wanted;
    const { map } = this;
    this.strength = Math.min(1, this.strength + dt / APPEAR_SECONDS);
    this.fog = 0;
    const amount = map && away < FOG_REACH ? fogHour(up, sun) * near * this.strength : 0;
    if (!map || amount <= 0.002 || map.top === -Infinity) {
      g.uFog.value.set(0, 0, 0, 0);
      return;
    }
    const full = 0.35 + 0.65 * amount;
    g.uFog.value.set(THICK * smoothstep(0, 0.45, amount), map.data[0] / 1000, map.top / 1000, full);
    const at = (axis: Vec3) => Math.floor(((dot(eye, axis) / FOG_REACH) * 0.5 + 0.5) * FOG_TEXELS);
    const texel = (at(map.y) * FOG_TEXELS + at(map.x)) * 2;
    this.fog = smoothstep(1, 0.6, (altitude - map.data[texel]) / Math.max(1, map.data[texel + 1] * full)) * smoothstep(8, 60, map.data[texel + 1] * full) * smoothstep(0.1, 0.5, amount);
    const row = (axis: Vec3, to: THREE.Vector4) => {
      const k = 1000 / FOG_REACH;
      to.set(axis[0] * k, axis[1] * k, axis[2] * k, dot(eye, axis) / FOG_REACH);
    };
    row(map.x, g.uFogX.value);
    row(map.y, g.uFogY.value);
  }

  /** What the clouds over the camera do to the light, and whether they bring rain. */
  private look(up: Vec3, km: number): void {
    const g = this.globals;
    this.snow = smoothstep(1.6, -1.2, this.climate.warmth - LAPSE * 1000 * km);
    if (!this.cover) return;
    const { x: cos, y: sin } = g.uCloudSpin.value;
    const { cover, land } = this.cover.at([cos * up[0] + sin * up[2], up[1], cos * up[2] - sin * up[0]]);
    const foot = BASE_KM + FOLLOW * 6 * land;
    const below = g.uCloudAmount.value * smoothstep(foot + 0.3, foot - 0.2, km);
    this.falling = rainfall(cover) * below;
    g.uGloom.value.set(below * g.uCloudSolid.value * smoothstep(0.42, 0.75, lowCover(cover, g.uCloudThin.value)), foot);
  }

  /** A word for the weather, if there is any to speak of. */
  get name(): string {
    if (this.falling > 0.05) {
      const what = this.snow > 0.8 ? 'snow' : this.snow > 0.2 ? 'sleet' : 'rain';
      return this.falling < 0.4 ? `light ${what}` : what;
    }
    return this.fog > 0.4 ? 'fog' : '';
  }

  private take(map: FogMap): void {
    // A map of the same area gives way to the new one unseen, as both show the same fog.
    const same = this.map && dot(this.map.center, map.center) > Math.cos((1.2 * FOG_REACH) / this.atlas.config.radius);
    if (!same) this.strength = 0;
    this.map = map;
    this.asked = false;
    const [base] = map.data;
    for (let i = 0; i < this.texels.length; i += 2) {
      this.texels[i] = toHalf((map.data[i] - base) / 1000);
      this.texels[i + 1] = toHalf(map.data[i + 1] / 1000);
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    if (this.globals.uFogMap.value === this.texture) {
      this.globals.uFogMap.value = null;
      this.globals.uFog.value.set(0, 0, 0, 0);
    }
  }
}
