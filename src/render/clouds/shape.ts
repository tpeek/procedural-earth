/** Where there is cloud. The sheets seen from orbit, the volume seen from nearby and the shadows
 *  on the ground all ask here, so that they agree with each other. */
import { NOISE_CELLS, NOISE_SIZE } from '../noiseTexture';
import { BILLOW_CELLS, BILLOW_SIZE } from './billows';
import { RAIN_THIN, RAINY } from './weather';

/** Altitude of the high clouds, km, and how far they reach below and above it when seen from nearby. */
export const HIGH_DECK_KM = 10.5;
export const VEIL_BELOW_KM = 0.5;
export const VEIL_ABOVE_KM = 0.9;
/** Foot of the low clouds over the sea, and how closely it follows the height of the land. */
export const BASE_KM = 1.3;
export const FOLLOW = 0.85;
/** Room for heaps of cloud from foot to top, km. */
export const LAYER_KM = 4.2;
/** Flat layers and thunderheads from foot to top, as shares of that. */
const FLAT = 0.3;
const TOWER = 1.95;
/** Nothing of the low clouds lies outside these altitudes, km. */
export const LOWEST_KM = BASE_KM - 0.1;
export const HIGHEST_KM = 10;
/** Air no longer rises above this altitude, so here the tops of thunderheads spread, km. */
const CEILING_KM = 9.85;

const float = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/** Needs `uNoise` and `uRg` of the atmosphere. */
export const CLOUD_GLSL = /* glsl */ `
uniform samplerCube uCloudMap;
uniform highp sampler3D uBillows;
uniform vec4 uCloudSpin;
uniform float uCloudPhase;
uniform float uCloudAmount;
uniform float uCloudThin;
uniform float uCloudSolid;
#define LAYER ${float(LAYER_KM)}
/** Strength at which cloud starts at its foot, and how much more it takes to reach the top. */
#define FOOT 0.3
#define RISE 0.8
/** Light lost per km of cloud. */
#define SIGMA 11.0
/** Turns p with the weather. a holds the cosine and sine of the angle. */
vec3 spinY(vec3 p, vec2 a) { return vec3(a.x * p.x + a.y * p.z, p.y, a.x * p.z - a.y * p.x); }
/** Altitude of the foot of the low clouds, km. */
float cloudBase(vec4 map) { return ${float(BASE_KM)} + ${float(FOLLOW * 6)} * map.a; }
/** Where to draw the low clouds as a flat sheet, km: from afar above all but the highest peaks, which
 *  would cut holes into it, and from nearby where most of the volume is. */
float deckAltitude(vec4 map) { return cloudBase(map) + mix(0.8, 0.22, uCloudSolid) * LAYER; }
/** How hard it rains or snows below the thickest of the low clouds, 0..1. */
float rainfall(vec4 map) { return smoothstep(${RAINY[0].toFixed(2)}, ${RAINY[1].toFixed(2)}, map.r); }
/** Clouds that bring rain are thinned less: enough for lumpy tops, too little for holes. */
float lowCover(vec4 map) { return map.r - uCloudThin * (0.35 + 0.65 * smoothstep(0.35, 1.0, map.r)) * (1.0 - ${(1 - RAIN_THIN).toFixed(2)} * rainfall(map)); }
/** How strongly noise tells. It eats into thin cover and billows thick cover, so edges fray. Kinds of
 *  cloud that rise do so most. */
float frayOf(float cover, float kind) { return (0.16 + 1.1 * cover * (1.0 - cover)) * mix(0.7, 1.25, smoothstep(0.35, 0.95, kind)); }
/** What the kind of the low clouds makes of them: how high heaps or layers reach and how high towers, as
 *  shares of the layer, and how much of a thunderhead there is, 0..1. */
vec3 buildOf(vec4 map) {
  // Layers that bring rain are thick.
  float low = mix(mix(${float(FLAT)}, 0.95, rainfall(map)), 1.0, smoothstep(0.1, 0.5, map.b));
  return vec3(low, min(${float(TOWER)}, (${float(CEILING_KM)} - cloudBase(map)) / LAYER), smoothstep(0.6, 0.95, map.b));
}
/** How much of a thunderhead's outline belongs to its anvil at the share u of its height. */
float anvil(float u) { return smoothstep(0.7, 0.86, u) * (1.0 - smoothstep(0.9, 1.0, u)); }
/** Strength needed for cloud at height z of the layer, and how fast that falls at most on the way from here
 *  to anywhere nearer to the ground, or a little higher up. Toward the top it gets ever harder, so that the
 *  tallest clouds end in domes instead of a flat ceiling. Thunderheads have steep walls: once strong enough
 *  they reach all the way up, and spread there. */
vec2 climb(float z, vec3 build) {
  float y = z / build.x;
  float y2 = y * y;
  vec2 need = vec2(y + y2 * y2 * y, (1.0 + 5.0 * y2 * y2) / build.x);
  if (build.z > 0.0) {
    float u = z / build.y;
    float over = max(0.0, u - 0.9);
    vec2 tower = vec2(0.66 * (1.0 - exp(-4.5 * u)) + 0.1 * u - 0.17 * anvil(u) + 90.0 * over * over, 0.1 + 0.66 * (1.0 - exp(-4.5 * u)) / max(u, 0.001) + (u > 0.6 ? 1.7 + 180.0 * over : 0.0) + (u > 0.9 ? 0.9 : 0.0));
    need = mix(need, vec2(tower.x, tower.y / build.y), build.z);
  }
  return vec2(FOOT, 0.0) + RISE * need;
}
/** Height of the layer that cloud of this strength reaches. */
float topOf(float strength, vec3 build) {
  float s = max(0.0, strength - FOOT) / RISE;
  return mix(s * build.x, build.y * smoothstep(0.1, 0.78, s), build.z);
}
/** Noise at a wavelength of lambda km, faded out where a pixel of px km cannot show it. */
float smoke(vec3 at, float lambda, float px) {
  float w = smoothstep(1.5, 4.0, lambda / px);
  if (w <= 0.0) return 0.0;
  return w * (textureLod(uNoise, at / (lambda * ${float(NOISE_CELLS)}), log2(px * ${float(NOISE_SIZE / NOISE_CELLS)} / lambda)).r * 2.0 - 1.0);
}
float billow(vec3 at, float lambda, float px) {
  float w = smoothstep(1.5, 4.0, lambda / px);
  if (w <= 0.0) return 0.0;
  return w * (textureLod(uBillows, at / (lambda * ${float(BILLOW_CELLS)}), log2(px * ${float(+(BILLOW_SIZE / BILLOW_CELLS).toFixed(3))} / lambda)).r * 2.0 - 1.0);
}
/** Groups and streets of clouds, the same at every height. q is a unit vector turned with the weather.
 *  bend shifts what is smaller by a different amount everywhere, or it would look woven. */
float cloudGroups(vec3 q, float px, out vec3 bend) {
  vec3 c = q * uRg;
  float n = smoke(c + 82.8 * uCloudPhase, 46.0, px);
  bend = vec3(0.0);
  float w = smoothstep(1.5, 4.0, 12.42 / px);
  if (w <= 0.0) return n;
  vec4 s = textureLod(uNoise, (c.yzx + 17.0 + 48.4 * uCloudPhase) / ${float(+(12.42 * NOISE_CELLS).toFixed(2))}, log2(px * ${float(NOISE_SIZE / NOISE_CELLS)} / 12.42)) * 2.0 - 1.0;
  bend = s.yzw * 1.6 * w;
  return n + 0.62 * w * s.x;
}
/** Single clouds and the bulges on them. at is a place in km from the planet's centre. */
float cloudHeaps(vec3 at, float px, int octaves) {
  float n = 0.26 * smoke(at.zxy + 27.0 * uCloudPhase, 4.1, px) + 0.26 * billow(at.zxy + 20.0 * uCloudPhase, 2.9, px);
  if (octaves > 1) n += 0.24 * billow(at + 7.3 + 7.3 * uCloudPhase, 0.905, px);
  if (octaves > 2) n += 0.13 * billow(at.yzx + 2.5 * uCloudPhase, 0.244, px);
  if (octaves > 3) n += 0.07 * billow(at.zxy + 1.1 * uCloudPhase, 0.071, px);
  return n;
}
/** Optical thickness from foot to top of a cloud with firm edges. */
float solidThickness(float strength, vec3 build) { return topOf(strength, build) * SIGMA * LAYER * 0.6; }
/** Optical thickness of the high clouds at q, a unit vector turned with them, from foot to top. Where less
 *  of it is called for, as near their feet and tops, only the strongest are left. */
float veilThickness(vec3 q, vec4 map, float px, float less, int octaves) {
  float cover = map.g - uCloudThin * 0.5;
  if (cover < 0.004) return 0.0;
  float n = 0.0, a = 1.0, lambda = 90.0;
  vec3 c = q * uRg;
  c = vec3(c.x * 0.45 + c.z * 0.2, c.y * 1.7, c.z * 0.45 - c.x * 0.2);
  for (int i = 0; i < octaves; i++) {
    if (lambda / px < 1.5) break;
    n += a * smoke(c + lambda * ${float(NOISE_CELLS)} * uCloudPhase * (0.3 + 0.35 * float(i)), lambda, px);
    c = c.yzx + 17.0;
    a *= 0.62;
    lambda *= 0.27;
  }
  float t = 0.42 * smoothstep(0.1, 1.05, cover + n * (0.16 + 1.1 * cover * (1.0 - cover)) - less);
  return t * (0.1 + 0.9 * t) * 1.8 * uCloudAmount;
}
/** Optical thickness of a deck at q, a unit vector turned with it, where the weather is map. px is
 *  the footprint in km. */
float cloudThickness(vec3 q, vec4 map, float px, int deck, int octaves) {
  if (deck == 0) {
    float cover = lowCover(map);
    if (cover < 0.004) return 0.0;
    vec3 bend;
    float n = cloudGroups(q, px, bend);
    n += cloudHeaps(q * (uRg + deckAltitude(map)) + bend, px, octaves - 2);
    float strength = cover + n * frayOf(cover, map.b);
    float t = smoothstep(0.08, 1.05, strength);
    // From nearby, cloud has firm edges. From afar each pixel holds both cloud and gaps.
    return mix(t * (0.1 + 0.9 * t) * 6.5, solidThickness(strength, buildOf(map)), uCloudSolid) * uCloudAmount;
  }
  return veilThickness(q, map, px, 0.0, octaves);
}
`;
