/** Clouds without firm edges. Low ones are a thin sheet here, which stands in for the volume when seen
 *  from far above. High ones, veils of ice, are such a sheet from afar too, and from nearby a layer with
 *  some depth. */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import type { Globals, ViewUniforms } from '../globals';
import { smoothstep } from '../../core/math';
import { retire } from '../retire';
import { CLOUD_GLSL, HIGH_DECK_KM, VEIL_ABOVE_KM, VEIL_BELOW_KM } from './shape';

/** The high clouds lose their depth while the camera climbs from here to there, km. */
const DEEP_BELOW = 30;
const FLAT_ABOVE = 60;

const DECK_VERTEX = /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
out vec3 vRay;
void main() {
  vec4 v = uInvProj * vec4(position.xy, 0.5, 1.0);
  vRay = uCamRot * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 0.5, 1.0);
}`;

const COMMON = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uPixelAngle;
uniform mat4 uViewProj;
uniform float uLogFC;
${CLOUD_GLSL}
in vec3 vRay;
out vec4 outColor;
/** Distance to the shell at altitude h, or -1. Arranged to survive 32-bit precision. */
float meet(float h, float r, float mu) {
  float b = r * mu;
  float c = (uCamH - h) * (r + uRg + h);
  float disc = b * b - c;
  // From below, a ray that meets the ground can only reach the deck on the planet's far side.
  // Leaving at once matters: these layers write depth, so nothing hidden is skipped for free.
  // Pixels on the horizon itself show some sky, hence the margin of three.
  float horizon = -sqrt(uCamH * (2.0 * uRg + uCamH)) / r;
  if (disc < 0.0 || (c <= 0.0 && mu < horizon - 3.0 * uPixelAngle) || (c > 0.0 && b > 0.0)) return -1.0;
  float s = sqrt(disc);
  return c > 0.0 ? c / (-b + s) : -b + s;
}
void writeDepth(vec3 rel) {
  vec4 clip = uViewProj * vec4(rel * 1000.0, 1.0);
#if defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  gl_FragDepth = log2(1.0 + clip.w) * uLogFC * 0.5;
#elif defined(USE_REVERSED_DEPTH_BUFFER)
  gl_FragDepth = clip.z / clip.w;
#else
  gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
#endif
}
`;

const LOW_FRAGMENT = COMMON + /* glsl */ `
uniform float uShown;
/** The map is read with the sharpest filter there is, since much of a globe is seen at a slant. */
float thickness(vec3 p, float px, int octaves) {
  vec3 q = spinY(p, uCloudSpin.xy);
  return cloudThickness(q, texture(uCloudMap, q), px, 0, octaves);
}
void main() {
  vec3 v = normalize(vRay);
  float r = uRg + uCamH;
  float mu = dot(uCamUp, v);
  float height = 2.2;
  float t = meet(height, r, mu);
  if (t > 0.0) {
    // Low clouds keep clear of high ground, so their sheet is no perfect sphere.
    height = deckAltitude(textureLod(uCloudMap, spinY(normalize(uCamUp * r + v * t), uCloudSpin.xy), 1.0));
    float exact = meet(height, r, mu);
    if (exact > 0.0) t = exact;
  }
  if (t <= 0.0) {
    discard;
    return;
  }

  vec3 rel = v * t;
  vec3 p = normalize(uCamUp * r + rel);
  float cosV = abs(dot(p, v));
  float px = t * uPixelAngle / max(0.18, sqrt(cosV));
  bool above = uCamH > height;
  float tau = thickness(p, px, 5);
  if (tau < 0.004) {
    discard;
    return;
  }

  // Self-shadowing: compare with the thickness a little way toward the sun.
  float muS = dot(p, uSunDir);
  vec3 toSun = normalize(uSunDir - p * muS);
  float stepKm = clamp(px * 3.0, 1.4, 26.0);
  float slant = min(4.0, 1.0 / max(0.12, muS));
  float ahead = thickness(normalize(p + toSun * stepKm / uRg), px * 1.6, 3);
  float ahead2 = thickness(normalize(p + toSun * stepKm * 3.0 / uRg), px * 3.0, 2);
  float blocked = max(0.0, ahead - tau * 0.55) * 0.30 + max(0.0, ahead2 - tau * 0.55) * 0.16;
  float shade = 0.35 + 0.65 * exp(-blocked * slant * 0.6);

  vec3 sun = sunTransmittance(height, muS) * uSunE;
  vec3 sky = skyIrradiance(height, muS) * uSunE + moonlight();
  float nu = dot(v, uSunDir);
  float glow = phaseM(nu) * 4.0 * PI;
  vec3 light;
  if (above) {
    // Thick cloud reflects most light; wisps are dimmer and take on what lies below.
    float refl = 0.50 + 0.42 * (1.0 - exp(-tau * 0.45));
    light = (sun * (0.30 + 0.70 * max(0.0, muS)) * shade * refl + sky * 0.8) / PI;
  } else {
    float through = exp(-tau * 0.42);
    light = (sun * max(0.06, muS) * (0.16 + 0.84 * through) * mix(1.0, shade, 0.7) * (0.55 + 0.30 * min(glow, 9.0)) + sky * (0.42 + 0.4 * through)) / PI;
  }
  float alpha = 1.0 - exp(-tau * mix(1.0, 1.9, 1.0 - cosV));
  alpha *= uShown;
  vec3 color = throughAir(light, rel, 6);
  outColor = vec4(color * alpha, alpha);
  writeDepth(rel);
}`;

const VEIL_FRAGMENT = COMMON + /* glsl */ `
/** 1 from nearby, 0 once the layer is a sheet; and through how many slices to look. */
uniform float uDeep;
uniform int uSlices;
#define HIGH ${HIGH_DECK_KM.toFixed(1)}
/** Ice falls out of the clouds into slower air, which draws it out into streaks: km per km of height. */
#define TRAIL 2.3
/** Of what a whole cloud holds, its thick middle has more than feet and tops, which are eaten away. */
#define MIDDLE 1.55
/** How far one can see into the layer from inside, km. */
#define NEARBY 12.0
float cloudAt(vec3 p, float px, int octaves) {
  vec3 q = spinY(p, uCloudSpin.zw);
  return veilThickness(q, texture(uCloudMap, q), px, 0.0, octaves);
}
/** Where the ray leaves the shell at altitude h, which the camera is above. */
float leave(float h, float r, float mu) {
  float b = r * mu;
  return -b + sqrt(max(0.0, b * b - (uCamH - h) * (r + uRg + h)));
}
void main() {
  vec3 v = normalize(vRay);
  float r = uRg + uCamH;
  float mu = dot(uCamUp, v);
  float foot = HIGH - ${VEIL_BELOW_KM.toFixed(2)} * uDeep, top = HIGH + ${VEIL_ABOVE_KM.toFixed(2)} * uDeep;
  // The stretch of the ray that lies inside the layer.
  float from = uCamH > top ? meet(top, r, mu) : uCamH < foot ? meet(foot, r, mu) : 0.0;
  if (from < 0.0 || (uCamH < foot && from == 0.0)) {
    discard;
    return;
  }
  float to = uCamH < foot ? meet(top, r, mu) : meet(foot, r, mu);
  if (to <= 0.0) to = uCamH > top ? leave(top, r, mu) : meet(top, r, mu);
  float stretch = max(0.0, to - from);
  // From inside, slices lie closer together near the camera, and what is near hides the rest. Where a ray
  // leaves the layer far away must then not matter, or a line would show between those that leave it
  // upward and downward.
  float crowd = clamp(1.0 - from / max(stretch, 1e-3), 0.0, 1.0) * uDeep;
  stretch = mix(stretch, min(stretch, 3.0 * NEARBY), crowd);
  float whole = NEARBY / max(stretch, 1e-3) * (1.0 - exp(-stretch / NEARBY));

  vec3 eye = uCamUp * r;
  float t = from + 0.5 * mix(stretch, min(stretch, NEARBY), crowd);
  vec3 p = normalize(eye + v * t);
  float cosV = abs(dot(p, v));
  float px = t * uPixelAngle / max(0.18, sqrt(cosV));
  vec3 q = spinY(p, uCloudSpin.zw);
  vec4 map = texture(uCloudMap, q);
  if (map.g - uCloudThin * 0.5 < 0.004) {
    discard;
    return;
  }

  float muS = dot(p, uSunDir);
  vec3 sun = sunTransmittance(HIGH, muS) * uSunE;
  vec3 sky = skyIrradiance(HIGH, muS) * uSunE + moonlight();
  float glow = phaseM(dot(v, uSunDir)) * 4.0 * PI;
  vec3 east = normalize(vec3(q.z, 0.0, -q.x) + 1e-5);
  // At a slant, ice hides more of what is behind it, but never as much as an even layer would: there
  // are gaps in it.
  float path = uDeep > 0.0 ? min(mix(1.0, 1.9, 1.0 - cosV), stretch / (top - foot)) : mix(1.0, 1.9, 1.0 - cosV);
  int slices = uDeep > 0.0 ? uSlices : 1;
  float each = 1.0 / float(slices);
  float dither = slices > 1 ? fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) : 0.5;

  // Self-shadowing: compare with the thickness a little way toward the sun.
  vec3 toSun = normalize(uSunDir - p * muS);
  float stepKm = clamp(px * 3.0, 4.0, 26.0);
  float slant = min(4.0, 1.0 / max(0.12, muS));
  float here = veilThickness(q, map, px, 0.0, 3);
  float ahead = cloudAt(normalize(p + toSun * stepKm / uRg), px * 1.6, 3);
  float ahead2 = cloudAt(normalize(p + toSun * stepKm * 3.0 / uRg), px * 3.0, 2);
  float blocked = max(0.0, ahead - here * 0.55) * 0.30 + max(0.0, ahead2 - here * 0.55) * 0.16;
  float shade = 0.35 + 0.65 * exp(-blocked * slant * 0.6);

  float clear = 1.0, sumT = 0.0, sumW = 0.0;
  vec3 light = vec3(0.0);
  for (int k = 0; k < slices; k++) {
    float u = (float(k) + dither) * each;
    float s = slices > 1 ? from + stretch * mix(u, u * u * u, crowd) : t;
    vec3 at = eye + v * s;
    float h = length(at) - uRg;
    float y = slices > 1 ? clamp((h - foot) / (top - foot), 0.0, 1.0) : 0.5;
    vec3 there = spinY(at / (uRg + h), uCloudSpin.zw);
    there = normalize(there + east * ((top - h) * TRAIL / uRg));
    // Detail finer than the distance between slices would only be grain.
    float spot = max(s * uPixelAngle / max(0.18, sqrt(cosV)), slices > 1 ? stretch * each * sqrt(1.0 - cosV * cosV) * 0.4 : 0.0);
    float away = abs(y - 0.55) * 2.0;
    float tau = veilThickness(there, map, spot, 0.42 * away * away * uDeep, slices > 1 ? 6 : 5) * mix(1.0, MIDDLE, uDeep);
    if (tau < 0.002) continue;
    // Above the camera one sees the shaded side, below it the sunlit one.
    float side = smoothstep(-0.4, 0.4, (uCamH - h) / max(0.05, uDeep));
    vec3 S = vec3(0.0);
    if (side < 1.0) {
      float through = exp(-tau * mix(1.0, 2.0 * (1.0 - y), uDeep) * 0.42);
      S += (1.0 - side) * (sun * max(0.06, muS) * (0.16 + 0.84 * through) * mix(1.0, shade, 0.7) * (0.55 + 0.30 * min(glow, 9.0)) + sky * (0.42 + 0.4 * through)) / PI;
    }
    if (side > 0.0) {
      // Thick cloud reflects most light; wisps are dimmer and take on what lies below.
      float refl = 0.50 + 0.42 * (1.0 - exp(-tau * 0.45));
      S += side * (sun * (0.30 + 0.70 * max(0.0, muS)) * shade * refl * mix(1.0, exp(-0.35 * tau * (1.0 - y)), uDeep) + sky * 0.8) / PI;
    }
    float w = clear * (1.0 - exp(-tau * path * each * mix(1.0, 3.0 * u * u * exp(-(s - from) / NEARBY) / whole, crowd)));
    light += w * S;
    sumT += w * s;
    sumW += w;
    clear -= w;
    if (clear < 0.04) break;
  }
  if (sumW < 0.003) {
    discard;
    return;
  }
  light /= sumW;
  vec3 rel = v * (sumT / sumW);
  // There is hardly any air up there.
  outColor = vec4(throughAir(light, rel, uCamH > foot && uCamH < 60.0 ? 3 : 6) * sumW, sumW);
  writeDepth(rel);
}`;

/** Full-screen passes that write true depth per pixel. */
export class CloudDecks {
  readonly low: THREE.Mesh;
  readonly high: THREE.Mesh;
  /** The high deck once more, for a camera above it: to be drawn over the finished volume. */
  readonly over = new THREE.Scene();
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly shown = { value: 1 };
  private readonly deep = { value: 0 };
  private readonly slices = { value: 8 };
  private readonly materials: THREE.ShaderMaterial[];

  constructor(globals: Globals, view: ViewUniforms) {
    const deck = (fragmentShader: string, depthTest: boolean) => {
      const mesh = new THREE.Mesh(this.geometry, new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: DECK_VERTEX, fragmentShader,
        uniforms: { ...globals, ...view, uShown: this.shown, uDeep: this.deep, uSlices: this.slices },
        transparent: true, depthWrite: false, depthTest,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      }));
      mesh.frustumCulled = false;
      return mesh;
    };
    this.low = deck(LOW_FRAGMENT, true);
    this.high = deck(VEIL_FRAGMENT, true);
    // Nothing on the ground reaches up to it, so there is no need to compare depths.
    const over = deck(VEIL_FRAGMENT, false);
    this.over.add(over);
    this.materials = [this.low, this.high, over].map((m) => m.material as THREE.ShaderMaterial);
    this.low.renderOrder = 20;
    this.high.renderOrder = 21;
  }

  /** Through how many slices of the high clouds to look from nearby. */
  depth = 6;

  /** low: how much of the low deck to show, 0..1. volume: whether the volume is drawn as well. */
  update(cameraKm: number, visible: boolean, low: number, volume: boolean): void {
    this.shown.value = low;
    this.deep.value = 1 - smoothstep(DEEP_BELOW, FLAT_ABOVE, cameraKm);
    // The smaller the layer looks, the fewer will do.
    this.slices.value = Math.max(2, Math.round(this.depth * (1 - 0.6 * smoothstep(16, 45, cameraKm))));
    // No other cloud reaches as high as their feet.
    const above = cameraKm > HIGH_DECK_KM - VEIL_BELOW_KM * this.deep.value;
    this.low.visible = visible && low > 0;
    this.high.visible = visible && !(volume && above);
    this.over.visible = visible && volume && above;
  }

  dispose(): void {
    this.geometry.dispose();
    retire(...this.materials);
  }
}
