/** The state of the water around the camera: the swell that the wind drives, and maps of the shore from
 *  the workers, which breakers follow. */
import * as THREE from 'three';
import { cross, dot, length, scale, smoothstep, type Vec3 } from '../../core/math';
import { SHORE_REACH, SHORE_TEXELS, type ShoreMap } from '../../world/shoreMap';
import type { TileWorkerPool } from '../../workers/worldService';
import type { Globals } from '../globals';
import { SWELL } from './waves';

/** Below this altitude in metres each map of the shore is used, and halfway down in full. */
const FROM = [1800, 9000];
/** Ask for a new map once the camera is this far from the middle of the old one, as a share of its reach. */
const STRAY = 0.22;
const APPEAR_SECONDS = 1.2;
/** Gravity, which ties the speed of a wave to its length. */
const G = 9.81;
const TURN = 2 * Math.PI;

interface Layer { map: ShoreMap | null; asked: boolean; strength: number }

export class Sea {
  /** True when no better map of the shore is on its way. */
  settled = true;
  readonly layers: Layer[] = SHORE_REACH.map(() => ({ map: null, asked: false, strength: 0 }));
  private readonly texture: THREE.DataArrayTexture;
  private readonly texels = new Uint16Array(SHORE_TEXELS * SHORE_TEXELS * 4 * SHORE_REACH.length);
  /** Phase of each wave of the swell at the camera. */
  private readonly phase = SWELL.map((_, i) => i * 2.4);
  private readonly last: Vec3 = [0, 0, 0];
  private disposed = false;

  constructor(private readonly globals: Globals, private readonly radius: number, private readonly pool: Pick<TileWorkerPool, 'shore'>) {
    this.texture = new THREE.DataArrayTexture(this.texels, SHORE_TEXELS, SHORE_TEXELS, SHORE_REACH.length);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.HalfFloatType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    globals.uShoreMap.value = this.texture;
    globals.uShoreOn.value.set(0, 0);
  }

  /** @param height of the eye above the ground or water below it, metres */
  update(eye: Vec3, height: number, dt: number): void {
    const up = scale(eye, 1 / length(eye));
    this.roll(eye, up, dt);
    this.settled = true;
    this.layers.forEach((layer, i) => {
      const reach = SHORE_REACH[i];
      const near = smoothstep(FROM[i], FROM[i] / 2, height);
      const away = layer.map ? length([up[0] - layer.map.center[0], up[1] - layer.map.center[1], up[2] - layer.map.center[2]]) * this.radius : Infinity;
      const wanted = near > 0 && away > STRAY * reach;
      if (wanted && !layer.asked) {
        layer.asked = true;
        void this.pool.shore(up, reach).then((map) => {
          if (!this.disposed) this.take(i, map);
        });
      }
      if (layer.asked || wanted) this.settled = false;
      layer.strength = Math.min(1, layer.strength + dt / APPEAR_SECONDS);
      const { map } = layer;
      const on = map?.wet && away < 2 * reach ? near * layer.strength : 0;
      this.globals.uShoreOn.value.setComponent(i, on);
      if (!map || on === 0) return;
      const row = (axis: Vec3, to: THREE.Vector4) => to.set(axis[0] / reach, axis[1] / reach, axis[2] / reach, dot(eye, axis) / reach);
      row(map.x, this.globals.uShoreX.value[i]);
      row(map.y, this.globals.uShoreY.value[i]);
    });
  }

  /** Moves the swell on. Its waves are flat ones on the plane that touches the sea below the camera, so
   *  their phase follows the camera's way instead of its place, which would not fit around a globe. */
  private roll(eye: Vec3, up: Vec3, dt: number): void {
    const g = this.globals;
    const wind = g.uWind.value;
    const to: Vec3 = [wind.x, wind.y, wind.z];
    const side = cross(up, to);
    const way: Vec3 = [eye[0] - this.last[0], eye[1] - this.last[1], eye[2] - this.last[2]];
    SWELL.forEach(({ length: long, turn }, i) => {
      const k = TURN / long;
      const [c, s] = [Math.cos(turn) * k, Math.sin(turn) * k];
      const wave: Vec3 = [to[0] * c + side[0] * s, to[1] * c + side[1] * s, to[2] * c + side[2] * s];
      this.phase[i] = (this.phase[i] + dot(wave, way) - Math.sqrt(G * k) * dt) % TURN;
      g.uSwell.value[i].set(...wave, this.phase[i]);
    });
    this.last[0] = eye[0];
    this.last[1] = eye[1];
    this.last[2] = eye[2];
  }

  private take(i: number, map: ShoreMap): void {
    const layer = this.layers[i];
    // A map of the same area gives way to the new one unseen, as both show the same shore.
    const same = layer.map && length([map.center[0] - layer.map.center[0], map.center[1] - layer.map.center[1], map.center[2] - layer.map.center[2]]) * this.radius < 1.2 * SHORE_REACH[i];
    if (!same) layer.strength = 0;
    layer.map = map;
    layer.asked = false;
    this.texels.set(map.data, i * map.data.length);
    this.texture.addLayerUpdate(i);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    if (this.globals.uShoreMap.value === this.texture) {
      this.globals.uShoreMap.value = null;
      this.globals.uShoreOn.value.set(0, 0);
    }
  }
}
