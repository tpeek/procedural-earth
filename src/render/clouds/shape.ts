/** Where there is cloud. The sheets seen from orbit, the volume seen from nearby and the shadows
 *  on the ground all ask here, so that they agree with each other. */
import { NOISE_CELLS, NOISE_SIZE } from '../noiseTexture';
import { BILLOW_CELLS, BILLOW_SIZE } from './billows';
import { RAIN_THIN, RAINY } from './weather';

/** Altitude of the high clouds, km. */
export const HIGH_DECK_KM = 10.5;
/** Foot of the low clouds over the sea, and how closely it follows the height of the land. */
export const BASE_KM = 1.3;
export const FOLLOW = 0.85;
/** Room for the low clouds from foot to top, km. */
export const LAYER_KM = 4.2;
/** Nothing of the low clouds lies outside these altitudes, km. */
export const LOWEST_KM = BASE_KM - 0.1;
export const HIGHEST_KM = 10;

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
/** How strongly noise tells. It eats into thin cover and billows thick cover, so edges fray. */
float frayOf(float cover, float cells) { return (0.16 + 1.1 * cover * (1.0 - cover)) * mix(0.7, 1.25, cells); }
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
float solidThickness(float strength) { return max(0.0, strength - FOOT) * SIGMA * LAYER / RISE * 0.6; }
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
    return mix(t * (0.1 + 0.9 * t) * 6.5, solidThickness(strength), uCloudSolid) * uCloudAmount;
  }
  float cover = map.g - uCloudThin * 0.9;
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
  float frayed = cover + n * frayOf(cover, map.b);
  float t = 0.42 * smoothstep(0.1, 1.05, frayed);
  return t * (0.1 + 0.9 * t) * 1.8 * uCloudAmount;
}
`;
