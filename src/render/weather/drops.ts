/** Raindrops and snowflakes around the camera. They fill a box that repeats in all directions, so the
 *  same few thousand serve everywhere. Farther away, rain is a veil; see `clouds/volume.ts`. */
import * as THREE from 'three';
import type { Vec3 } from '../../core/math';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import { CLOUD_GLSL } from '../clouds/shape';
import { DEPTH_GLSL } from '../clouds/volume';
import type { Globals, ViewUniforms } from '../globals';
import { PROBE_GLSL } from '../lightProbe';
import { retire } from '../retire';
import { FOG_GLSL } from './fog';

/** Width of the box that repeats, metres (half as wide for every other drop), and speeds of fall and drift with the wind, metres a second. */
const RAIN = { box: 30, fall: 8.5, drift: 2.2 };
const SNOW = { box: 20, fall: 1.25, drift: 1.1 };
/** Heights above the ground in metres between which drops fade out. Up there one flies too fast. */
const LEAVE = [900, 2500] as const;

const VERTEX = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
${CLOUD_GLSL}${FOG_GLSL}${PROBE_GLSL}
uniform mat4 uViewProj;
uniform mat3 uCamRot;
uniform float uPixelAngle;
uniform float uTime;
uniform float uCount;
uniform float uShown;
uniform vec3 uWind;
/** The camera's place among the drops and among the flakes, in widths of their boxes. */
uniform vec3 uRainAt, uSnowAt;
out vec2 vAt;
out float vDist;
flat out vec4 vColor;
flat out float vFlake;
vec3 hash(uint n) {
  uvec3 q = uvec3(n * 1597334673u, n * 3812015801u, n * 2798796415u) ^ uvec3(n >> 7);
  q = (q ^ (q >> 15u)) * 2246822519u;
  q = (q ^ (q >> 13u)) * 3266489917u;
  return vec3(q ^ (q >> 16u)) / 4294967295.0;
}
void main() {
  gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
  vAt = position.xy;
  vec4 map = textureLod(uCloudMap, spinY(uCamUp, uCloudSpin.xy), 0.0);
  float amount = rainfall(map) * uCloudAmount * uShown * smoothstep(cloudBase(map) + 0.2, cloudBase(map) - 0.1, uCamH);
  uint id = uint(gl_InstanceID);
  if (amount <= 0.0 || (float(id) + 0.5) / uCount > 0.12 + 0.88 * amount) return;
  vec3 seed = hash(id + 1u);
  vec3 more = hash(id + 77777u);
  vFlake = step(more.x, snowAt(uCamH));
  float box = vFlake > 0.5 ? ${SNOW.box.toFixed(1)} : ${RAIN.box.toFixed(1)};
  // The box lies ahead of the camera, where it can be seen.
  vec3 middle = uCamRot * vec3(0.0, 0.0, -0.4);
  float half_ = float((id & 1u) + 1u);
  box /= half_;
  vec3 local = fract(seed - (vFlake > 0.5 ? uSnowAt : uRainAt) * half_ - middle) - 0.5;
  vec3 rel = (local + middle) * box;
  vec3 along, side;
  float width, reach;
  if (vFlake > 0.5) {
    // Flakes sway as they sink.
    vec3 a = normalize(cross(uCamUp, uWind));
    rel += (uWind * sin(uTime * (1.1 + more.y) + 40.0 * seed.x) + a * cos(uTime * (0.9 + more.z) + 40.0 * seed.y)) * 0.22;
    reach = width = mix(0.005, 0.013, more.y * more.y) * (half_ > 1.5 ? 0.8 : 1.4);
    side = normalize(cross(rel, uCamUp));
    along = normalize(cross(side, rel));
  } else {
    vec3 speed = uWind * ${RAIN.drift.toFixed(2)} * (0.85 + 0.3 * more.y) - uCamUp * ${RAIN.fall.toFixed(2)};
    // As long as it falls while the eye takes one look.
    reach = length(speed) * 0.5 * mix(0.016, 0.03, more.z);
    width = mix(0.0011, 0.0022, more.y);
    along = normalize(speed);
    side = normalize(cross(along, rel));
  }
  vDist = length(rel);
  // What is thinner than a pixel is drawn as wide as one and fainter for it.
  float px = vDist * uPixelAngle * 0.75;
  float faint = min(1.0, width / px);
  if (vFlake > 0.5) {
    reach = max(reach, px);
  }
  width = max(width, px);
  vec3 at = rel + side * position.x * width + along * position.y * reach;
  gl_Position = uViewProj * vec4(at, 1.0);
  vec3 sun, sky;
  probe(rel, sun, sky);
  float fade = smoothstep(0.35, 0.9, vDist) * (1.0 - smoothstep(0.4, 0.5, max(abs(local.x), max(abs(local.y), abs(local.z)))));
  float glow = min(phaseM(dot(normalize(rel), uSunDir)) * 4.0 * PI, 8.0);
  vColor = vFlake > 0.5
    ? vec4((sky + sun * (0.3 + 0.1 * glow)) / PI * 0.95, 0.95)
    : vec4((sky + sun * 0.12 * glow) / PI * 1.15, 0.42);
  vColor.a *= faint * fade;
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
${DEPTH_GLSL}
in vec2 vAt;
in float vDist;
flat in vec4 vColor;
flat in float vFlake;
out vec4 outColor;
void main() {
  float a = vFlake > 0.5 ? smoothstep(1.0, 0.25, length(vAt)) : (1.0 - vAt.x * vAt.x) * smoothstep(1.0, 0.5, abs(vAt.y));
  a *= vColor.a;
  if (a < 0.004 || depthKm(ivec2(gl_FragCoord.xy)) * 1000.0 < vDist) discard;
  outColor = vec4(vColor.rgb * a, a);
}`;

export class Drops {
  private rehearsed = false;
  private readonly scene = new THREE.Scene();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly fallen: { rain: Vec3; snow: Vec3 } = { rain: [0, 0, 0], snow: [0, 0, 0] };

  constructor(private readonly globals: Globals, view: ViewUniforms) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT,
      uniforms: {
        ...globals, uViewProj: view.uViewProj, uCamRot: view.uCamRot, uLogFC: view.uLogFC, uDepth: { value: null }, uDepthRange: { value: new THREE.Vector2() },
        uCount: { value: 1 }, uShown: { value: 0 }, uRainAt: { value: new THREE.Vector3() }, uSnowAt: { value: new THREE.Vector3() },
      },
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  set count(n: number) {
    this.mesh.geometry.instanceCount = n;
    this.mesh.material.uniforms.uCount.value = n;
  }

  /** Lays the drops over the picture in `target`, whose depth `depth` holds.
   *  @param eye the camera, in planet-fixed metres
   *  @param clearance its height above the ground, metres */
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, depth: THREE.Texture | null, camera: THREE.PerspectiveCamera, eye: Vec3, clearance: number, dt: number): void {
    const u = this.mesh.material.uniforms;
    const wind = this.globals.uWind.value;
    const up = this.globals.uCamUp.value;
    for (const [kind, fallen, to] of [[RAIN, this.fallen.rain, u.uRainAt.value], [SNOW, this.fallen.snow, u.uSnowAt.value]] as const) {
      const at = [0, 1, 2].map((k) => {
        fallen[k] = (fallen[k] + (wind.getComponent(k) * kind.drift - up.getComponent(k) * kind.fall) * dt) % kind.box;
        return (((eye[k] - fallen[k]) / kind.box) % 1 + 1) % 1;
      });
      to.set(at[0], at[1], at[2]);
    }
    const shown = 1 - Math.min(1, Math.max(0, (clearance - LEAVE[0]) / (LEAVE[1] - LEAVE[0])));
    // The first time, while the planet loads, only makes the browser compile the shader.
    if (shown <= 0 && this.rehearsed) return;
    this.rehearsed = true;
    u.uShown.value = shown;
    u.uDepth.value = depth;
    const e = camera.projectionMatrix.elements;
    u.uDepthRange.value.set(e[10], e[14]);
    renderer.setRenderTarget(target);
    const { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.render(this.scene, camera);
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    retire(this.mesh.material);
  }
}
