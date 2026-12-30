/** Everything behind the planet: stars, the sun and the air seen against space. */
import * as THREE from 'three';
import { Rng } from '../core/rng';
import { ATMOSPHERE_GLSL } from './atmosphere';
import type { Globals, ViewUniforms } from './globals';
import { retire } from './retire';

const FAR_Z = /* glsl */ `
#ifdef USE_REVERSED_DEPTH_BUFFER
#define FAR_Z 0.0
#else
#define FAR_Z 1.0
#endif
`;

const SKY_VERTEX = FAR_Z + /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
out vec3 vRay;
void main() {
  vec4 v = uInvProj * vec4(position.xy, 0.5, 1.0);
  vRay = uCamRot * (v.xyz / v.w);
  gl_Position = vec4(position.xy, FAR_Z, 1.0);
}`;

const SKY_FRAGMENT = ATMOSPHERE_GLSL + /* glsl */ `
in vec3 vRay;
out vec4 outColor;
void main() {
  vec3 v = normalize(vRay);
  float mu = dot(uCamUp, v);
  float nu = dot(v, uSunDir);
  vec3 L, T;
  // A ray that still meets the datum here belongs to terrain that is yet to load.
  float ground = uCamH < uRt - uRg ? distGround(uCamH, mu) : -1.0;
  marchAir(uCamH, mu, dot(uCamUp, uSunDir), nu, ground > 0.0 ? ground : 1e6, 28, L, T);
  L *= uSunE;
  // Solar disc with limb darkening, plus the glare a real lens would add.
  float ang = acos(clamp(nu, -1.0, 1.0));
  if (ground < 0.0) {
    float d = ang / 0.0052;
    if (d < 1.0) L += T * uSunE * 260.0 * (0.4 + 0.6 * sqrt(1.0 - d * d));
    L += T * uSunE * (0.55 * exp(-ang * 95.0) + 0.05 * exp(-ang * 16.0));
  }
  outColor = vec4(min(L, vec3(3000.0)), dot(T, vec3(0.3333)));
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = 1.0;
#endif
}`;

const STAR_VERTEX = FAR_Z + /* glsl */ `
uniform mat3 uSkyRot;
uniform mat3 uCamRot;
uniform mat4 uProj;
uniform float uPointScale;
uniform float uStarGain;
in float aLum;
in vec3 aTint;
out vec3 vColor;
void main() {
  vec4 p = uProj * vec4(transpose(uCamRot) * (uSkyRot * position), 1.0);
  gl_Position = vec4(p.xy, FAR_Z * p.w, p.w);
  float size = clamp(1.1 + 1.1 * sqrt(aLum), 1.1, 3.4) * uPointScale;
  gl_PointSize = size;
  vColor = uStarGain * aTint * aLum * 3.2 / (size * size) * uPointScale * uPointScale * 2.6;
}`;

const STAR_FRAGMENT = /* glsl */ `
precision highp float;
in vec3 vColor;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  outColor = vec4(vColor * exp(-dot(d, d) * 2.6), 1.0);
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = 1.0;
#endif
}`;

export class Sky {
  readonly dome: THREE.Mesh;
  readonly stars: THREE.Points;
  readonly skyRotation = { value: new THREE.Matrix3() };
  readonly pointScale = { value: 1 };
  /** Daylight and dusk drown the stars for anyone inside the air. */
  readonly starGain = { value: 1 };
  readonly projection = { value: new THREE.Matrix4() };

  constructor(globals: Globals, view: ViewUniforms, seed: number) {
    this.dome = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, uniforms: { ...globals, ...view },
      transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
      // Leaves behind in alpha which share of a pixel is solid ground. The clouds ask for it.
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.ZeroFactor,
    }));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 10;

    const rng = new Rng(seed);
    const count = 9000;
    const position = new Float32Array(count * 3);
    const lum = new Float32Array(count);
    const tint = new Float32Array(count * 3);
    const pole = rng.direction();
    for (let i = 0; i < count; i++) {
      let d = rng.direction();
      if (i > 3600) {
        // The faint majority gathers along a galactic plane.
        const h = d[0] * pole[0] + d[1] * pole[1] + d[2] * pole[2];
        const squash = 1 - 0.13 - 0.1 * rng.next();
        d = [d[0] - pole[0] * h * squash, d[1] - pole[1] * h * squash, d[2] - pole[2] * h * squash];
        const l = Math.hypot(d[0], d[1], d[2]);
        d = [d[0] / l, d[1] / l, d[2] / l];
      }
      position.set(d, i * 3);
      // Star counts rise about fourfold per magnitude, hence the steep power law.
      const u = rng.next();
      lum[i] = i > 3600 ? 0.012 + 0.03 * rng.next() : Math.min(3, 0.022 * Math.pow(u + 0.0009, -0.78));
      const heat = rng.gauss() * 0.5;
      tint.set([1 + 0.16 * Math.max(0, -heat), 1, 1 + 0.2 * Math.max(0, heat)], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aLum', new THREE.BufferAttribute(lum, 1));
    geo.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
    this.stars = new THREE.Points(geo, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: STAR_VERTEX, fragmentShader: STAR_FRAGMENT,
      uniforms: { uSkyRot: this.skyRotation, uCamRot: view.uCamRot, uProj: this.projection, uPointScale: this.pointScale, uStarGain: this.starGain },
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    }));
    this.stars.frustumCulled = false;
    this.stars.renderOrder = 5;
  }

  dispose(): void {
    this.dome.geometry.dispose();
    this.stars.geometry.dispose();
    retire(this.dome.material, this.stars.material);
  }
}
