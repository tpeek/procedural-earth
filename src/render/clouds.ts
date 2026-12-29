/** Clouds: a baked global weather map plus procedural detail, drawn as two decks. */
import * as THREE from 'three';
import { Rng, subSeed } from '../core/rng';
import type { Atlas } from '../world/atlas/format';
import { ATMOSPHERE_GLSL } from './atmosphere';
import type { Globals } from './globals';

export const LOW_DECK_KM = 5.6;
export const HIGH_DECK_KM = 10.5;
const CYCLONES = 26;

/** Density lookup shared with the terrain shader, which uses it for cloud shadows. */
export const CLOUD_GLSL = /* glsl */ `
uniform samplerCube uCloudMap;
uniform vec2 uCloudSpin;
uniform float uCloudPhase;
uniform float uCloudAmount;
uniform float uCloudThin;
vec3 spinY(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x);
}
/** Optical thickness of a deck at unit direction p. px is the footprint in km. */
float cloudThickness(vec3 p, float px, int deck, int octaves) {
  vec3 q = spinY(p, deck == 0 ? uCloudSpin.x : uCloudSpin.y);
  vec4 map = texture(uCloudMap, q);
  float cover = (deck == 0 ? map.r : map.g) - uCloudThin * (deck == 0 ? 0.35 + 0.65 * smoothstep(0.35, 1.0, map.r) : 0.9);
  if (cover < 0.004) return 0.0;
  float cells = map.b;
  float n = 0.0, a = 1.0, lambda = deck == 0 ? 46.0 : 90.0;
  vec3 c = q * uRg;
  if (deck == 1) c = vec3(c.x * 0.45 + c.z * 0.2, c.y * 1.7, c.z * 0.45 - c.x * 0.2);
  for (int i = 0; i < octaves; i++) {
    float w = smoothstep(1.5, 4.0, lambda / px);
    if (w <= 0.0) break;
    vec3 u = c / (lambda * 6.0) + vec3(uCloudPhase * (0.3 + 0.35 * float(i)));
    n += a * w * (texture(uNoise, u).r * 2.0 - 1.0);
    c = c.yzx + 17.0;
    a *= 0.62;
    lambda *= 0.27;
  }
  // Noise eats into thin cover and billows thick cover, so edges fray naturally.
  float frayed = cover + n * (0.16 + 0.55 * cover * (1.0 - cover) * 2.0) * mix(0.7, 1.25, cells);
  float t = deck == 0 ? smoothstep(0.08, 1.05, frayed) : 0.42 * smoothstep(0.1, 1.05, frayed);
  return t * (0.1 + 0.9 * t) * (deck == 0 ? 6.5 : 1.8) * uCloudAmount;
}
`;

const BAKE_VERTEX = /* glsl */ `
out vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
}`;

const BAKE_FRAGMENT = /* glsl */ `
precision highp float;
in vec3 vDir;
out vec4 outColor;
uniform sampler2D uClimate;
uniform vec4 uCyclone[${CYCLONES}];
uniform vec4 uCycloneB[${CYCLONES}];
uniform vec3 uOffset;

vec3 hash3(vec3 p) {
  uvec3 q = uvec3(ivec3(p) + 32768) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
  uvec3 r = uvec3(n, n * 16807u, n * 48271u);
  return vec3(r) * (2.0 / 4294967295.0) - 1.0;
}
float noise(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(hash3(i), f);
  float n100 = dot(hash3(i + vec3(1, 0, 0)), f - vec3(1, 0, 0));
  float n010 = dot(hash3(i + vec3(0, 1, 0)), f - vec3(0, 1, 0));
  float n110 = dot(hash3(i + vec3(1, 1, 0)), f - vec3(1, 1, 0));
  float n001 = dot(hash3(i + vec3(0, 0, 1)), f - vec3(0, 0, 1));
  float n101 = dot(hash3(i + vec3(1, 0, 1)), f - vec3(1, 0, 1));
  float n011 = dot(hash3(i + vec3(0, 1, 1)), f - vec3(0, 1, 1));
  float n111 = dot(hash3(i + vec3(1, 1, 1)), f - vec3(1, 1, 1));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
const mat3 R3 = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
float fbm(vec3 p, int n, float g) {
  float s = 0.0, a = 1.0, t = 0.0;
  for (int i = 0; i < n; i++) {
    s += a * noise(p);
    t += a;
    a *= g;
    p = R3 * p * 2.07 + 3.7;
  }
  return s / t;
}
/** Distance to the nearest feature point: open and closed convective cells. */
float cellular(vec3 p) {
  vec3 i = floor(p), f = p - i;
  float d = 8.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 o = vec3(x, y, z);
    vec3 r = o + 0.5 + 0.5 * hash3(i + o + 91.0) - f;
    d = min(d, dot(r, r));
  }
  return sqrt(d);
}
void main() {
  vec3 p = normalize(vDir);
  float lat0 = asin(clamp(p.y, -1.0, 1.0));

  // Large-scale stirring, then each storm winds the field around its own centre.
  vec3 q = p + uOffset;
  vec3 w = vec3(fbm(q * 1.7, 4, 0.5), fbm(q * 1.7 + 9.1, 4, 0.5), fbm(q * 1.7 - 5.3, 4, 0.5));
  vec3 s = normalize(p + 0.34 * w);
  float storm = 0.0, eye = 1.0, clearing = 0.0;
  for (int i = 0; i < ${CYCLONES}; i++) {
    vec3 c = uCyclone[i].xyz;
    float r = uCyclone[i].w;
    float d = acos(clamp(dot(p, c), -1.0, 1.0)) / r;
    if (d > 1.7) continue;
    float turn = uCycloneB[i].x * exp(-d * 2.1) * (1.0 - smoothstep(1.0, 1.7, d));
    s = cross(c, s) * sin(turn) + s * cos(turn) + c * dot(c, s) * (1.0 - cos(turn));
    // Comma-shaped cloud shield hugging a logarithmic spiral.
    vec3 e = normalize(cross(vec3(0.0, 1.0, 0.0), c));
    vec3 n = cross(c, e);
    float a = atan(dot(p, n), dot(p, e));
    float spin = sign(uCycloneB[i].x);
    float arm = 0.5 + 0.5 * cos(a * spin + 6.4 * log(d + 0.11) + uCycloneB[i].y + 1.3 * w.x);
    float tail = pow(arm, 1.25) * (0.75 + 1.1 * fbm(q * 6.0 + 3.0, 4, 0.55)) * (1.0 - smoothstep(0.35, 1.5, d)) * smoothstep(0.02, 0.22, d);
    float core = (1.0 - smoothstep(0.06, 0.42, d)) * uCycloneB[i].z;
    storm = max(storm, (tail * 0.95 + core * 0.8) * uCycloneB[i].w);
    clearing = max(clearing, (1.0 - arm) * (1.0 - smoothstep(0.5, 1.3, d)) * smoothstep(0.1, 0.4, d));
    if (uCycloneB[i].z > 0.9) eye = min(eye, smoothstep(0.012, 0.03, d));
  }

  float lat = degrees(lat0) + 9.0 * w.y * 2.0;
  float a = abs(lat);
  vec2 cuv = vec2(atan(p.x, p.z) / 6.2831853 + 0.5, lat0 / 3.1415927 + 0.5);
  vec4 climate = textureLod(uClimate, cuv, 0.0);
  float land = climate.g;
  float rain = climate.r;

  float belt = 0.60 * exp(-pow((lat - 5.0) / 8.5, 2.0)) + 0.66 * exp(-pow((a - 53.0) / 15.0, 2.0)) + 0.30 * smoothstep(66.0, 84.0, a);
  float dry = exp(-pow((a - 23.0) / 9.5, 2.0));

  // Mid-latitude weather is drawn out along the flow; the tropics are clumpy.
  vec3 z = vec3(s.x, s.y * 2.1, s.z);
  float broad = fbm(z * 2.6 + uOffset * 2.0, 7, 0.56);
  float bands = 1.0 - abs(fbm(z * 3.4 - 7.0 + 0.5 * w, 7, 0.58)) * 3.6;
  float fine = fbm(s * 15.0 + 2.0 * w, 7, 0.62);
  float clumps = fbm(p * 9.0 + 1.2 * w + 4.0, 7, 0.62);

  float tropical = (1.0 - smoothstep(8.0, 26.0, a));
  float cover = belt * 0.72 + broad * 1.25 + 0.42 * max(0.0, bands) * smoothstep(24.0, 42.0, a) * (0.5 + broad);
  cover += tropical * (clumps * 1.7 + 0.02);
  cover += fine * 0.62 - dry * 0.27 - 0.01;
  cover += land * (rain * 0.42 - 0.23);
  cover = mix(cover, cover * 0.5 - 0.05, clearing * 0.5);
  cover = max(cover, storm * (0.62 + 1.5 * fine + 0.35 * broad) );
  cover *= eye;
  // High plateaus stand above most of the weather.
  cover -= 0.7 * smoothstep(0.5, 0.85, climate.b);

  // Marine stratocumulus breaks into cells over cool subtropical water.
  float deckMask = smoothstep(0.08, 0.34, fbm(q * 2.3 + 31.0, 4, 0.5) + 0.16) * dry * (1.0 - land);
  float cells = cellular(p * 165.0 + 5.0 * w);
  float open = smoothstep(0.35, 0.75, cells);
  cover = max(cover, deckMask * (0.44 - 0.17 * open + 0.8 * fine));
  // Fair-weather cumulus: faint speckle nearly everywhere.
  float puffs = fbm(p * 90.0 + w * 6.0, 4, 0.6);
  cover += smoothstep(0.02, 0.4, puffs) * 0.24 * (1.0 - 0.8 * dry * land) * (1.0 - smoothstep(60.0, 75.0, a));

  float low = smoothstep(0.03, 0.95, cover);
  float streak = fbm(vec3(s.x * 3.0, s.y * 13.0, s.z * 3.0) + 2.5 * w, 6, 0.6);
  float high = smoothstep(0.0, 0.55, streak + 0.5 * broad + 0.3 * storm + 0.16 * belt - 0.06);
  outColor = vec4(low, high * 0.85, clamp(tropical + deckMask, 0.0, 1.0), 1.0);
}`;

export function bakeCloudMap(renderer: THREE.WebGLRenderer, atlas: Atlas, size: number): THREE.WebGLCubeRenderTarget {
  const rng = new Rng(subSeed(atlas.config.seed, 'weather'));
  const a: THREE.Vector4[] = [];
  const b: THREE.Vector4[] = [];
  let guard = 0;
  while (a.length < CYCLONES) {
    const tropicalStorm = a.length >= CYCLONES - 4;
    const hemi = rng.next() < 0.5 ? -1 : 1;
    const lat = (hemi * (tropicalStorm ? rng.range(11, 24) : rng.range(36, 66)) * Math.PI) / 180;
    const lon = rng.range(0, Math.PI * 2);
    const c = new THREE.Vector3(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
    const r = tropicalStorm ? rng.range(0.07, 0.11) : rng.range(0.13, 0.27);
    if (guard++ < 500 && a.some((o) => o.x * c.x + o.y * c.y + o.z * c.z > Math.cos((o.w + r) * 0.85))) continue;
    a.push(new THREE.Vector4(c.x, c.y, c.z, r));
    b.push(new THREE.Vector4(-hemi * rng.range(2.4, 4.6) * (tropicalStorm ? 1.5 : 1), rng.range(0, 6.28), tropicalStorm ? 1 : rng.range(0.1, 0.6), rng.range(0.65, 1)));
  }
  const climate = new THREE.DataTexture(atlas.climateMap, atlas.climateWidth, atlas.climateHeight, THREE.RGBAFormat);
  climate.wrapS = THREE.RepeatWrapping;
  climate.minFilter = climate.magFilter = THREE.LinearFilter;
  climate.needsUpdate = true;
  const off = rng.direction();
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: BAKE_VERTEX, fragmentShader: BAKE_FRAGMENT, side: THREE.DoubleSide,
    depthTest: false, depthWrite: false,
    uniforms: {
      uClimate: { value: climate }, uCyclone: { value: a }, uCycloneB: { value: b },
      uOffset: { value: new THREE.Vector3(off[0] * 40, off[1] * 40, off[2] * 40) },
    },
  });
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  target.texture.anisotropy = 4;
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const camera = new THREE.CubeCamera(0.1, 10, target);
  camera.update(renderer, scene);
  material.dispose();
  mesh.geometry.dispose();
  climate.dispose();
  return target;
}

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
uniform float uDeckH;
uniform int uDeck;
uniform mat4 uViewProj;
uniform float uLogFC;
${CLOUD_GLSL}
in vec3 vRay;
out vec4 outColor;
void main() {
  vec3 v = normalize(vRay);
  // Exact ray–shell intersection, arranged to survive 32-bit precision.
  float r = uRg + uCamH;
  float mu = dot(uCamUp, v);
  float b = r * mu;
  float c = (uCamH - uDeckH) * (r + uRg + uDeckH);
  float disc = b * b - c;
  // From below, a ray that meets the ground can only reach the deck on the planet's far side.
  // Leaving at once matters: these layers write depth, so nothing hidden is skipped for free.
  // Pixels on the horizon itself show some sky, hence the margin of three.
  float horizon = -sqrt(uCamH * (2.0 * uRg + uCamH)) / r;
  if (disc < 0.0 || (c <= 0.0 && mu < horizon - 3.0 * uPixelAngle)) {
    discard;
    return;
  }
  float s = sqrt(disc);
  float t = c > 0.0 ? c / (-b + s) : -b + s;
  if (t <= 0.0 || (c > 0.0 && b > 0.0)) {
    discard;
    return;
  }

  vec3 rel = v * t;
  vec3 p = normalize(uCamUp * r + rel);
  float cosV = abs(dot(p, v));
  float px = t * uPixelAngle / max(0.18, sqrt(cosV));
  bool above = uCamH > uDeckH;
  float tau = cloudThickness(p, px, uDeck, 5);
  if (tau < 0.004) {
    discard;
    return;
  }

  // Self-shadowing: compare with the thickness a little way toward the sun.
  float muS = dot(p, uSunDir);
  vec3 toSun = normalize(uSunDir - p * muS);
  float stepKm = clamp(px * 3.0, uDeck == 0 ? 1.4 : 4.0, 26.0);
  float slant = min(4.0, 1.0 / max(0.12, muS));
  float ahead = cloudThickness(normalize(p + toSun * stepKm / uRg), px * 1.6, uDeck, 3);
  float ahead2 = cloudThickness(normalize(p + toSun * stepKm * 3.0 / uRg), px * 3.0, uDeck, 2);
  float blocked = max(0.0, ahead - tau * 0.55) * 0.30 + max(0.0, ahead2 - tau * 0.55) * 0.16;
  float shade = 0.35 + 0.65 * exp(-blocked * slant * 0.6);

  vec3 sun = sunTransmittance(uDeckH, muS) * uSunE;
  vec3 sky = skyIrradiance(uDeckH, muS) * uSunE;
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
  // Passing through the deck: nearby cloud dissolves so it never reads as a sheet.
  alpha *= smoothstep(0.25, 3.5, t);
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

export interface ViewUniforms {
  [key: string]: THREE.IUniform;
  uInvProj: THREE.IUniform<THREE.Matrix4>;
  uCamRot: THREE.IUniform<THREE.Matrix3>;
  uViewProj: THREE.IUniform<THREE.Matrix4>;
  uLogFC: THREE.IUniform<number>;
}

/** The two visible decks. Full-screen passes that write true depth per pixel. */
export class CloudLayers {
  readonly low: THREE.Mesh;
  readonly high: THREE.Mesh;
  private readonly geometry = new THREE.PlaneGeometry(2, 2);

  constructor(globals: Globals, view: ViewUniforms) {
    const deck = (index: number, height: number) => {
      const mesh = new THREE.Mesh(this.geometry, new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: DECK_VERTEX, fragmentShader: DECK_FRAGMENT,
        uniforms: { ...globals, ...view, uDeck: { value: index }, uDeckH: { value: height } },
        transparent: true, depthWrite: false, depthTest: true,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      }));
      mesh.frustumCulled = false;
      return mesh;
    };
    this.low = deck(0, LOW_DECK_KM);
    this.high = deck(1, HIGH_DECK_KM);
  }

  update(cameraKm: number, visible: boolean): void {
    this.low.visible = this.high.visible = visible;
    const above = cameraKm > LOW_DECK_KM;
    this.low.renderOrder = above ? 20 : 21;
    this.high.renderOrder = above ? 21 : 20;
  }

  dispose(): void {
    this.geometry.dispose();
    (this.low.material as THREE.Material).dispose();
    (this.high.material as THREE.Material).dispose();
  }
}
