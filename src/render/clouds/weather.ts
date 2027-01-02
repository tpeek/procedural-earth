/** The weather map: cover of both cloud decks for the whole planet, drawn once per world.
 *  R is the cover of the low clouds, G that of the high ones, B the kind of the low clouds from flat
 *  layers (0) over heaps (0.5) to thunderheads (1), and A the height of the land below, smoothed over
 *  some 80 km. */
import * as THREE from 'three';
import { smoothstep, type Vec3 } from '../../core/math';
import { Rng, subSeed } from '../../core/rng';
import type { Atlas } from '../../world/atlas/format';
import { CLIMATE } from '../../world/weather';
import { retire } from '../retire';

const CYCLONES = 26;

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
  float storm = 0.0, eye = 1.0, clearing = 0.0, squall = 0.0;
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
    squall = max(squall, smoothstep(0.35, 0.8, tail) * smoothstep(0.45, 0.8, d) * uCycloneB[i].w);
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

  // Flat layers lie over cool sea, over cold land and in the wide shields of cloud of the middle latitudes.
  float warmth = ${CLIMATE.coldest.toFixed(1)} + ${CLIMATE.span.toFixed(1)} * climate.a;
  float flatness = max(deckMask, 0.9 * smoothstep(5.0, -8.0, warmth));
  flatness = max(flatness, smoothstep(0.35, 0.75, low) * smoothstep(24.0, 36.0, a));
  // Warm, damp air rises highest: over the wet tropics, and in the squall lines at the outer arms of storms.
  float muggy = smoothstep(17.0, 25.0, warmth) * smoothstep(0.35, 1.1, rain * ${CLIMATE.rain.toFixed(1)} + 0.5 * (1.0 - land));
  float rising = muggy * smoothstep(0.02, 0.3, clumps + 0.25 * broad + 0.06);
  rising = max(rising, squall * smoothstep(6.0, 14.0, warmth));
  float kind = mix(mix(0.5, 0.06, flatness), 1.0, rising);
  outColor = vec4(low, high * 0.85, kind, climate.b);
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
  retire(material);
  mesh.geometry.dispose();
  climate.dispose();
  return target;
}

/** Texels along a side of each face in the copy that the page keeps. */
const COPY = 128;

/** The weather map as far as the page itself needs it: how much low cloud there is over a place. */
export class CoverMap {
  /** @param faces RGBA of each face of the cube, in the order and orientation of WebGL */
  constructor(private readonly faces: readonly Uint8Array[], private readonly size: number) {}

  /** Null where the browser does not let the page read what the graphics chip has drawn. */
  static read(renderer: THREE.WebGLRenderer, atlas: Atlas): CoverMap | null {
    const target = bakeCloudMap(renderer, atlas, COPY);
    const faces = Array.from({ length: 6 }, (_, face) => {
      const texels = new Uint8Array(COPY * COPY * 4);
      renderer.readRenderTargetPixels(target, 0, 0, COPY, COPY, texels, face);
      return texels;
    });
    target.dispose();
    // No planet is without any cloud.
    return faces.some((f) => f.some((v, i) => i % 4 === 0 && v > 0)) ? new CoverMap(faces, COPY) : null;
  }

  /** Cover of the low clouds, 0..1, their kind, and height of the land below, 0..1, at a unit vector that
   *  has been turned with the weather. */
  at([x, y, z]: Vec3): { cover: number; kind: number; land: number } {
    const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
    const [face, s, t, m] = ax >= ay && ax >= az ? (x > 0 ? [0, -z, -y, ax] : [1, z, -y, ax])
      : ay >= az ? (y > 0 ? [2, x, z, ay] : [3, x, -z, ay])
      : z > 0 ? [4, x, -y, az] : [5, -x, -y, az];
    const n = this.size;
    const u = Math.min(n - 1.001, Math.max(0, (s / m * 0.5 + 0.5) * n - 0.5));
    const v = Math.min(n - 1.001, Math.max(0, (t / m * 0.5 + 0.5) * n - 0.5));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const read = (channel: number) => {
      const px = (a: number, b: number) => this.faces[face][(b * n + a) * 4 + channel] / 255;
      return (px(i, j) * (1 - u + i) + px(i + 1, j) * (u - i)) * (1 - v + j) + (px(i, j + 1) * (1 - u + i) + px(i + 1, j + 1) * (u - i)) * (v - j);
    };
    return { cover: read(0), kind: read(2), land: read(3) };
  }
}

/** Cover from which on it rains, and that where it pours. */
export const RAINY = [0.7, 0.93] as const;
/** How much of the thinning near the ground is left where it pours. */
export const RAIN_THIN = 0.5;
/** The same as `rainfall` in `shape.ts`. */
export const rainfall = (cover: number): number => smoothstep(RAINY[0], RAINY[1], cover);
/** The same as `lowCover` in `shape.ts`. */
export const lowCover = (cover: number, thin: number): number =>
  cover - thin * (0.35 + 0.65 * smoothstep(0.35, 1, cover)) * (1 - (1 - RAIN_THIN) * rainfall(cover));
