/** The breeze that moves grass, shrubs and trees. It comes in gusts that travel with the wind, so
 *  that a wave runs through a meadow. */
import * as THREE from 'three';
import type { Vec3 } from '../core/math';
import { clamp, cross, length, scale } from '../core/math';
import { prevailingWind } from '../world/atlas/climate';
import type { Globals } from './globals';

/** Speed of the gusts, metres a second. */
const SPEED = 5.5;
/** The pattern of gusts repeats after this many metres. */
const PERIOD = 192;

export const WIND_GLSL = /* glsl */ `
uniform float uTime;
/** Unit vector downwind. */
uniform vec3 uWind;
/** The camera's place in the pattern of gusts. */
uniform vec3 uGust;
/** Strength of the wind at a place relative to the camera, 0..1 and mostly about a third. */
float gust(vec3 rel) {
  float g = textureLod(uNoise, (uGust + rel) / ${PERIOD.toFixed(1)}, 0.0).r * 2.0 - 1.0;
  return clamp(0.35 + 0.9 * g, 0.03, 1.0);
}
`;

export class Wind {
  private readonly travel: Vec3 = [0, 0, 0];

  constructor(private readonly globals: Globals) {}

  /** @param eye the camera, in planet-fixed metres */
  update(eye: Vec3, dt: number): void {
    // The way it mostly blows at this latitude, which is also what shaped the climate.
    const up = scale(eye, 1 / length(eye));
    const east = cross([0, 1, 0], up);
    const l = length(east);
    const x: Vec3 = l > 1e-6 ? scale(east, 1 / l) : [1, 0, 0];
    const y = cross(up, x);
    const { u, v } = prevailingWind((Math.asin(clamp(up[1], -1, 1)) * 180) / Math.PI);
    const speed = Math.hypot(u, v) || 1;
    const to = [0, 1, 2].map((k) => (x[k] * u + y[k] * v) / speed) as Vec3;
    const g = this.globals;
    g.uWind.value.set(...to);
    const at = [0, 1, 2].map((k) => {
      this.travel[k] = (this.travel[k] + to[k] * SPEED * dt) % PERIOD;
      const v = (eye[k] - this.travel[k]) % PERIOD;
      return v < 0 ? v + PERIOD : v;
    });
    (g.uGust as THREE.IUniform<THREE.Vector3>).value.set(at[0], at[1], at[2]);
  }
}
