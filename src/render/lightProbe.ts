/** Daylight around the camera, worked out once per frame for a few spots. Grass has hundreds of
 *  thousands of corners, and none of them can afford to look through the clouds by itself.
 *
 *  The picture is read from the probe of the frame before. If it used the one drawn just now, the
 *  graphics chip could not start on its corners before every earlier drawing was finished, and
 *  that wait costs far more than the grass. */
import * as THREE from 'three';
import { cross, length, scale, type Vec3 } from '../core/math';
import { ATMOSPHERE_GLSL } from './atmosphere';
import { CLOUD_GLSL } from './clouds/shape';
import type { Globals } from './globals';
import { DAYLIGHT_GLSL } from './light';
import { retire } from './retire';

/** Spots along each side, and half the width they cover, in metres. Shadows of clouds are blurred
 *  over more than the distance between two spots. */
const SPOTS = 4;
const REACH = 160;

export const PROBE_GLSL = /* glsl */ `
uniform highp sampler2D uProbeSun;
uniform highp sampler2D uProbeSky;
uniform vec3 uProbeX;
uniform vec3 uProbeY;
/** Light from the sun and from the sky near the camera, before anything on the ground shades it. */
void probe(vec3 rel, out vec3 sun, out vec3 sky) {
  vec2 at = vec2(dot(rel, uProbeX), dot(rel, uProbeY)) * 0.5 + 0.5;
  sun = textureLod(uProbeSun, at, 0.0).rgb;
  sky = textureLod(uProbeSky, at, 0.0).rgb;
}
`;

const VERTEX = /* glsl */ `
out vec2 vAt;
void main() { vAt = position.xy; gl_Position = vec4(position.xy, 0.5, 1.0); }`;

const FRAGMENT = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
${CLOUD_GLSL}${DAYLIGHT_GLSL}
uniform vec3 uX, uY;
uniform float uGroundKm;
in vec2 vAt;
layout(location = 0) out vec4 outSun;
layout(location = 1) out vec4 outSky;
void main() {
  vec3 up = normalize(uCamUp * (uRg + uGroundKm) + (uX * vAt.x + uY * vAt.y) * ${(REACH / 1000).toFixed(3)});
  vec3 sun, sky;
  float muS = dot(up, uSunDir);
  daylight(cloudShade(up, uGroundKm, muS, 1.0), uGroundKm, muS, sun, sky);
  outSun = vec4(sun, 1.0);
  outSky = vec4(sky, 1.0);
}`;

export class LightProbe {
  /** One to read and one to draw, in turns. */
  private readonly targets: THREE.WebGLRenderTarget[];
  private now = 0;
  private warm = false;
  private readonly material: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly globals: Globals) {
    this.targets = [0, 1].map(() => new THREE.WebGLRenderTarget(SPOTS, SPOTS, {
      count: 2, type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    }));
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false,
      uniforms: { ...globals, uX: { value: new THREE.Vector3() }, uY: { value: new THREE.Vector3() }, uGroundKm: { value: 0 } },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  /** @param ground height of the ground below the eye, metres */
  update(eye: Vec3, ground: number): void {
    const up = scale(eye, 1 / length(eye));
    const x = cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up);
    const X = scale(x, 1 / length(x));
    const Y = cross(up, X);
    const u = this.material.uniforms;
    u.uX.value.set(...X);
    u.uY.value.set(...Y);
    u.uGroundKm.value = Math.max(0, ground / 1000);
    this.globals.uProbeX.value.set(...scale(X, 1 / REACH));
    this.globals.uProbeY.value.set(...scale(Y, 1 / REACH));
    if (!this.warm) this.draw();
    this.warm = true;
    const [sun, sky] = this.targets[this.now].textures;
    this.globals.uProbeSun.value = sun;
    this.globals.uProbeSky.value = sky;
    this.draw();
  }

  private draw(): void {
    this.now = 1 - this.now;
    this.renderer.setRenderTarget(this.targets[this.now]);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
  }

  dispose(): void {
    if (this.targets.some((t) => t.textures[0] === this.globals.uProbeSun.value)) this.globals.uProbeSun.value = this.globals.uProbeSky.value = null;
    for (const t of this.targets) t.dispose();
    this.scene.clear();
    retire(this.material);
  }
}
