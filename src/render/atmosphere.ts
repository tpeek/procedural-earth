/** Physically based atmosphere after Bruneton (2008) and Hillaire (2020).
 *  Three small lookup tables are rendered once; everything else is ray marched. */
import * as THREE from 'three';
import type { Globals } from './globals';
import { retire } from './retire';

/** Air model and table lookups. Lengths in km. */
const MODEL = /* glsl */ `
precision highp float;
#define PI 3.14159265359
uniform float uRg;
uniform float uRt;

// Slightly thinner than Earth's air, which keeps land colours legible from orbit.
const vec3 RAYLEIGH = vec3(5.802e-3, 13.558e-3, 33.1e-3) * 0.82;
const float MIE_S = 2.6e-3;
const float MIE_E = 2.95e-3;
const vec3 OZONE = vec3(0.650e-3, 1.881e-3, 0.085e-3);

void airAt(float h, out vec3 sR, out float sM, out vec3 ext) {
  float dR = exp(-h / 8.0);
  float dM = exp(-h / 1.2);
  float dO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  sR = RAYLEIGH * dR;
  sM = MIE_S * dM;
  ext = sR + MIE_E * dM + OZONE * dO;
}
float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseM(float c) {
  const float g = 0.78;
  float k = 0.1193662 * (1.0 - g * g) / (2.0 + g * g);
  return k * (1.0 + c * c) / pow(max(1e-4, 1.0 + g * g - 2.0 * g * c), 1.5);
}
/** Distance from altitude h along cosine mu to the top of the atmosphere. */
float distTop(float h, float mu) {
  float r = uRg + h;
  float b = r * mu;
  float c = (h - (uRt - uRg)) * (r + uRt);
  return -b + sqrt(max(0.0, b * b - c));
}
/** Distance to the ground sphere, or -1. */
float distGround(float h, float mu) {
  float r = uRg + h;
  float b = r * mu;
  float c = h * (r + uRg);
  float disc = b * b - c;
  if (mu >= 0.0 || disc < 0.0) return -1.0;
  return c / (-b + sqrt(disc));
}
/** Altitude after travelling t, written to stay accurate in 32-bit floats. */
float altitudeAt(float h, float mu, float t) {
  float r = uRg + h;
  float q = t * (2.0 * r * mu + t);
  return h + q / (r + sqrt(max(0.0, r * r + q)));
}
vec2 transmittanceUv(float h, float mu) {
  float H = sqrt((uRt - uRg) * (uRt + uRg));
  float rho = sqrt(max(0.0, h * (2.0 * uRg + h)));
  float d = distTop(h, mu);
  float dMin = uRt - uRg - h;
  float dMax = rho + H;
  return vec2((d - dMin) / (dMax - dMin), rho / H);
}
`;

const LOOKUP = /* glsl */ `
uniform sampler2D uTransmittance;
uniform sampler2D uMultiScatter;
/** Fraction of sunlight reaching altitude h, with a soft planetary shadow edge. */
vec3 sunTransmittance(float h, float muS) {
  h = clamp(h, 0.0, uRt - uRg);
  float r = uRg + h;
  float horizon = -sqrt(max(0.0, h * (2.0 * uRg + h))) / r;
  float lit = smoothstep(-0.0065, 0.0065, muS - horizon);
  if (lit <= 0.0) return vec3(0.0);
  vec2 uv = clamp(transmittanceUv(h, max(muS, horizon)), 0.0, 1.0);
  return lit * texture(uTransmittance, uv * vec2(255.0 / 256.0, 63.0 / 64.0) + vec2(0.5 / 256.0, 0.5 / 64.0)).rgb;
}
vec3 multiScatter(float h, float muS) {
  vec2 uv = vec2(muS * 0.5 + 0.5, clamp(h / (uRt - uRg), 0.0, 1.0));
  return texture(uMultiScatter, uv * (31.0 / 32.0) + 0.5 / 32.0).rgb;
}
`;

/** Marches in-scattered light and transmittance along a view segment. */
const MARCH = /* glsl */ `
/** Haze near the ground, as a multiple of the clearest air. */
uniform float uHaze;
/** How far clouds over the camera close out the sun, 0..1, and the height of their foot, km. */
uniform vec2 uGloom;
void marchAir(float h0, float mu, float muS0, float nu, float tMax, int steps, out vec3 L, out vec3 T) {
  L = vec3(0.0);
  T = vec3(1.0);
  float r0 = uRg + h0;
  float t0 = 0.0;
  float top = uRt - uRg;
  bool inside = h0 < top;
  if (!inside) {
    float b = r0 * mu;
    float disc = b * b - (h0 - top) * (r0 + uRt);
    if (disc < 0.0 || b > 0.0) return;
    float s = sqrt(disc);
    t0 = -b - s;
    tMax = min(tMax, -b + s);
  } else {
    tMax = min(tMax, distTop(h0, mu));
  }
  if (tMax <= t0) return;
  float span = tMax - t0;
  // Inside the air, detail sits near the eye; from space it is spread evenly.
  float bias = inside ? smoothstep(20.0, 300.0, span) : 0.0;
  float pR = phaseR(nu);
  float pM = phaseM(nu);
  float prev = 0.0;
  for (int i = 0; i < steps; i++) {
    float next = float(i + 1) / float(steps);
    next *= mix(1.0, next, bias);
    float dt = (next - prev) * span;
    float t = t0 + (prev + next) * 0.5 * span;
    prev = next;
    float h = max(0.0, altitudeAt(h0, mu, t));
    float muS = (r0 * muS0 + t * nu) / (uRg + h);
    vec3 sR, ext;
    float sM;
    airAt(h, sR, sM, ext);
    if (uHaze > 1.0 && h < 14.0) {
      // Steps are long next to the depth of the haze, so take its mean over each of them. k is how
      // much the altitude changes over half a step, in heights over which haze thins by a factor e.
      float haze = sM / MIE_S;
      float k = abs(r0 * mu + t) / (uRg + h) * dt / 2.4;
      if (k > 0.05) {
        float low = exp(min(0.0, k - h / 1.2));
        haze = (low - haze * haze / max(low, 1e-30)) / (2.0 * k);
      }
      haze *= uHaze - 1.0;
      sM += MIE_S * haze;
      ext += MIE_E * haze;
    }
    vec3 direct = (sR * pR + sM * pM) * sunTransmittance(h, muS);
    vec3 S = direct + (sR + sM) * multiScatter(h, muS);
    if (uGloom.x > 0.0 && h < uGloom.y + 0.6) {
      // Below a closed cover the air is lit faintly and evenly.
      float dim = uGloom.x * smoothstep(uGloom.y + 0.6, uGloom.y - 0.2, h);
      float fade = max(0.0, 1.0 - t / 220.0);
      S = mix(S, vec3(dot(S, vec3(0.3, 0.5, 0.2))) * vec3(0.24, 0.25, 0.265), dim * fade * fade);
    }
    vec3 stepT = exp(-ext * dt);
    L += T * (S - S * stepT) / max(ext, vec3(1e-7));
    T *= stepT;
  }
}
`;

/** What surface materials include: lighting terms and aerial perspective. */
export const ATMOSPHERE_GLSL = MODEL + LOOKUP + MARCH + /* glsl */ `
uniform sampler2D uIrradiance;
uniform vec3 uSunDir;
uniform float uSunE;
/** By night, from all over the sky. */
vec3 moonlight() { return vec3(0.62, 0.74, 1.0) * uSunE * 0.0042; }
uniform vec3 uCamUp;
uniform float uCamH;
/** Irradiance of the whole sky on level ground, relative to the sun's. */
vec3 skyIrradiance(float h, float muS) {
  vec2 uv = vec2(clamp((muS + 0.3) / 1.3, 0.0, 1.0), sqrt(clamp(h / (uRt - uRg), 0.0, 1.0)));
  return texture(uIrradiance, uv * vec2(127.0 / 128.0, 15.0 / 16.0) + vec2(0.5 / 128.0, 0.5 / 16.0)).rgb;
}
/** Adds air between the camera and a point at camera-relative position rel (km). */
vec3 throughAir(vec3 color, vec3 rel, int steps) {
  float t = length(rel);
  vec3 v = rel / max(t, 1e-6);
  vec3 L, T;
  marchAir(uCamH, dot(uCamUp, v), dot(uCamUp, uSunDir), dot(v, uSunDir), t, steps, L, T);
  return color * T + L * uSunE;
}
`;

const FULLSCREEN = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.5, 1.0);
}`;

const TRANSMITTANCE = MODEL + /* glsl */ `
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 uv = (vUv - vec2(0.5 / 256.0, 0.5 / 64.0)) * vec2(256.0 / 255.0, 64.0 / 63.0);
  float H = sqrt((uRt - uRg) * (uRt + uRg));
  float rho = H * clamp(uv.y, 0.0, 1.0);
  float r = sqrt(rho * rho + uRg * uRg);
  float h = rho * rho / (r + uRg);
  float dMin = uRt - r;
  float dMax = rho + H;
  float d = dMin + clamp(uv.x, 0.0, 1.0) * (dMax - dMin);
  float mu = d <= 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  float len = distTop(h, mu);
  vec3 depth = vec3(0.0);
  const int N = 64;
  for (int i = 0; i < N; i++) {
    vec3 sR, ext;
    float sM;
    airAt(max(0.0, altitudeAt(h, mu, (float(i) + 0.5) / float(N) * len)), sR, sM, ext);
    depth += ext * len / float(N);
  }
  outColor = vec4(exp(-depth), 1.0);
}`;

const MULTISCATTER = MODEL + /* glsl */ `
uniform sampler2D uTransmittance;
in vec2 vUv;
out vec4 outColor;
vec3 sunT(float h, float muS) {
  float r = uRg + h;
  float horizon = -sqrt(max(0.0, h * (2.0 * uRg + h))) / r;
  if (muS < horizon) return vec3(0.0);
  return texture(uTransmittance, clamp(transmittanceUv(h, muS), 0.0, 1.0)).rgb;
}
void main() {
  vec2 uv = clamp((vUv - 0.5 / 32.0) * (32.0 / 31.0), 0.0, 1.0);
  float muS = uv.x * 2.0 - 1.0;
  float h = clamp(uv.y, 0.001, 0.999) * (uRt - uRg);
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - muS * muS)), muS, 0.0);
  vec3 L2 = vec3(0.0), F = vec3(0.0);
  const int A = 8;
  for (int i = 0; i < A; i++) for (int j = 0; j < A; j++) {
    float ph = 2.0 * PI * (float(i) + 0.5) / float(A);
    float mu = 1.0 - 2.0 * (float(j) + 0.5) / float(A);
    float s = sqrt(1.0 - mu * mu);
    vec3 v = vec3(cos(ph) * s, mu, sin(ph) * s);
    float ground = distGround(h, mu);
    float len = ground > 0.0 ? ground : distTop(h, mu);
    vec3 T = vec3(1.0);
    const int N = 20;
    float dt = len / float(N);
    for (int k = 0; k < N; k++) {
      float t = (float(k) + 0.3) * dt;
      float hh = max(0.0, altitudeAt(h, mu, t));
      float ms = ((uRg + h) * muS + t * dot(v, sun)) / (uRg + hh);
      vec3 sR, ext;
      float sM;
      airAt(hh, sR, sM, ext);
      vec3 st = exp(-ext * dt);
      vec3 sca = sR + sM;
      vec3 S = sca * sunT(hh, ms) / (4.0 * PI);
      L2 += T * (S - S * st) / ext / float(A * A);
      F += T * (sca - sca * st) / ext / float(A * A);
      T *= st;
    }
    if (ground > 0.0) {
      float ms = ((uRg + h) * muS + len * dot(v, sun)) / uRg;
      L2 += T * sunT(0.0, ms) * max(0.0, ms) * 0.15 / PI / float(A * A);
    }
  }
  outColor = vec4(L2 / (1.0 - F), 1.0);
}`;

const IRRADIANCE = MODEL + LOOKUP + MARCH + /* glsl */ `
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 uv = clamp((vUv - vec2(0.5 / 128.0, 0.5 / 16.0)) * vec2(128.0 / 127.0, 16.0 / 15.0), 0.0, 1.0);
  float muS = uv.x * 1.3 - 0.3;
  float h = uv.y * uv.y * (uRt - uRg) * 0.999;
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - muS * muS)), muS, 0.0);
  vec3 E = vec3(0.0);
  const int A = 12;
  const int B = 6;
  for (int i = 0; i < A; i++) for (int j = 0; j < B; j++) {
    float ph = 2.0 * PI * (float(i) + 0.5) / float(A);
    float c2 = (float(j) + 0.5) / float(B);
    float mu = sqrt(c2);
    float s = sqrt(1.0 - c2);
    vec3 v = vec3(cos(ph) * s, mu, sin(ph) * s);
    vec3 L, T;
    marchAir(h, mu, muS, dot(v, sun), 1e6, 18, L, T);
    E += L * PI / float(A * B);
  }
  outColor = vec4(E, 1.0);
}`;

export class AtmosphereTables {
  private readonly targets: THREE.WebGLRenderTarget[];

  constructor(renderer: THREE.WebGLRenderer, globals: Globals) {
    const make = (w: number, h: number) =>
      new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      });
    this.targets = [make(256, 64), make(32, 32), make(128, 16)];
    // The tables hold the clearest air. Local haze only counts between the camera and what it sees.
    globals.uHaze.value = 1;
    globals.uGloom.value.set(0, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    quad.frustumCulled = false;
    scene.add(quad);
    const run = (target: THREE.WebGLRenderTarget, fragmentShader: string) => {
      const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN, fragmentShader, uniforms: globals,
        depthTest: false, depthWrite: false,
      });
      quad.material = material;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      retire(material);
    };
    run(this.targets[0], TRANSMITTANCE);
    globals.uTransmittance.value = this.targets[0].texture;
    run(this.targets[1], MULTISCATTER);
    globals.uMultiScatter.value = this.targets[1].texture;
    run(this.targets[2], IRRADIANCE);
    globals.uIrradiance.value = this.targets[2].texture;
    quad.geometry.dispose();
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
  }
}
