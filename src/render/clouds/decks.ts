/** Clouds as two thin sheets. The low one stands in for the volume when seen from far above; the
 *  high one, of ice, is as thin as that in nature. */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import type { Globals, ViewUniforms } from '../globals';
import { retire } from '../retire';
import { CLOUD_GLSL, HIGH_DECK_KM } from './shape';

const DECK_VERTEX = /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
out vec3 vRay;
void main() {
  vec4 v = uInvProj * vec4(position.xy, 0.5, 1.0);
  vRay = uCamRot * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 0.5, 1.0);
}`;

const DECK_FRAGMENT = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uPixelAngle;
uniform int uDeck;
uniform float uShown;
uniform mat4 uViewProj;
uniform float uLogFC;
${CLOUD_GLSL}
#define HIGH ${HIGH_DECK_KM.toFixed(1)}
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
/** The map is read with the sharpest filter there is, since much of a globe is seen at a slant. */
float thickness(vec3 p, float px, int octaves) {
  vec3 q = spinY(p, uDeck == 0 ? uCloudSpin.xy : uCloudSpin.zw);
  return cloudThickness(q, texture(uCloudMap, q), px, uDeck, octaves);
}
void main() {
  vec3 v = normalize(vRay);
  float r = uRg + uCamH;
  float mu = dot(uCamUp, v);
  float height = uDeck == 0 ? 2.2 : HIGH;
  float t = meet(height, r, mu);
  if (uDeck == 0 && t > 0.0) {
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
  float stepKm = clamp(px * 3.0, uDeck == 0 ? 1.4 : 4.0, 26.0);
  float slant = min(4.0, 1.0 / max(0.12, muS));
  float ahead = thickness(normalize(p + toSun * stepKm / uRg), px * 1.6, 3);
  float ahead2 = thickness(normalize(p + toSun * stepKm * 3.0 / uRg), px * 3.0, 2);
  float blocked = max(0.0, ahead - tau * 0.55) * 0.30 + max(0.0, ahead2 - tau * 0.55) * 0.16;
  float shade = 0.35 + 0.65 * exp(-blocked * slant * 0.6);

  vec3 sun = sunTransmittance(height, muS) * uSunE;
  vec3 sky = skyIrradiance(height, muS) * uSunE;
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
  light += vec3(0.0016, 0.0021, 0.0032) * uSunE * 0.02;
  float alpha = 1.0 - exp(-tau * mix(1.0, 1.9, 1.0 - cosV));
  // Passing through the high clouds: what is near dissolves so it never reads as a sheet.
  alpha *= uDeck == 0 ? uShown : smoothstep(0.25, 3.5, t);
  vec3 color = throughAir(light, rel, 6);
  outColor = vec4(color * alpha, alpha);

  vec4 clip = uViewProj * vec4(rel * 1000.0, 1.0);
#if defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  gl_FragDepth = log2(1.0 + clip.w) * uLogFC * 0.5;
#elif defined(USE_REVERSED_DEPTH_BUFFER)
  gl_FragDepth = clip.z / clip.w;
#else
  gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
#endif
}`;

/** Full-screen passes that write true depth per pixel. */
export class CloudDecks {
  readonly low: THREE.Mesh;
  readonly high: THREE.Mesh;
  /** The high deck once more, for a camera above it: to be drawn over the finished volume. */
  readonly over = new THREE.Scene();
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly shown = { value: 1 };
  private readonly materials: THREE.ShaderMaterial[];

  constructor(globals: Globals, view: ViewUniforms) {
    const deck = (index: number, depthTest: boolean) => {
      const mesh = new THREE.Mesh(this.geometry, new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: DECK_VERTEX, fragmentShader: DECK_FRAGMENT,
        uniforms: { ...globals, ...view, uDeck: { value: index }, uShown: this.shown },
        transparent: true, depthWrite: false, depthTest,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      }));
      mesh.frustumCulled = false;
      return mesh;
    };
    this.low = deck(0, true);
    this.high = deck(1, true);
    // Nothing on the ground reaches up to it, so there is no need to compare depths.
    const over = deck(1, false);
    this.over.add(over);
    this.materials = [this.low, this.high, over].map((m) => m.material as THREE.ShaderMaterial);
    this.low.renderOrder = 20;
    this.high.renderOrder = 21;
  }

  /** low: how much of the low deck to show, 0..1. volume: whether the volume is drawn as well. */
  update(cameraKm: number, visible: boolean, low: number, volume: boolean): void {
    this.shown.value = low;
    const above = cameraKm > HIGH_DECK_KM;
    this.low.visible = visible && low > 0;
    this.high.visible = visible && !(volume && above);
    this.over.visible = visible && volume && above;
  }

  dispose(): void {
    this.geometry.dispose();
    retire(...this.materials);
  }
}
