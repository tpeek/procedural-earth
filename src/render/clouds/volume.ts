/** The low clouds as a volume, for a camera near or inside them, along with rain or snow below them
 *  and fog in the valleys. Rays walk through the air at a fraction of the picture's resolution, stop
 *  at the ground, and are then smoothed over a few frames and laid over the full picture. */
import * as THREE from 'three';
import { length, smoothstep, sub, type Vec3 } from '../../core/math';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import type { Globals, ViewUniforms } from '../globals';
import { retire } from '../retire';
import { ALOFT_GLSL, SHADOW_GLSL } from '../shadows';
import { FOG_GLSL } from '../weather/fog';
import { CLOUD_GLSL, HIGHEST_KM, LOWEST_KM } from './shape';

export interface CloudSettings {
  /** Pixels of the picture along each side of one cloud pixel. Each frame has rays for a quarter of these. */
  coarse: number;
  /** Most steps along a ray, and steps from each of those toward the sun. */
  steps: number;
  light: number;
  /** Slices through the high clouds, as long as the camera is near them. */
  veil: number;
}

/** Most steps that any setting may ask for, through clouds and through fog and rain. */
const MOST_STEPS = 160;
const MOST_MIST = 56;
/** Weight of a new ray against all the earlier ones in the same place. */
const FRESH = 0.25;
/** And that for a camera at rest, where there is time to smooth out all grain. */
const CALM = 0.08;
/** Every frame has rays for one in four pixels of the clouds, in this order. */
const TURNS = [[0, 0], [1, 1], [1, 0], [0, 1]] as const;
/** Spots within a cloud pixel that its rays take turns to pass through. */
const SPOTS = 8;
/** Farther than this the camera cannot have moved between two frames of one flight, km. */
const LEAP = 400;
/** Cloud nearer than this is thinned, km. */
const MIST = 3;
/** A camera at rest in a cloud sees this much farther than whatever it looks at. */
const BEYOND = 1.15;
/** Seconds that this takes. */
const PARTING = 2.5;
/** With the clock so fast that clouds move this far in one frame, they also change shape, km. */
const STIR = 0.1;
/** Stands for no ground in sight, km. Half floats end at 65504. */
const SKY = 60000;

const VERTEX = /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
uniform vec2 uExtent;
out vec3 vRay;
void main() {
  vec4 v = uInvProj * vec4((position.xy + 1.0) * uExtent - 1.0, 0.5, 1.0);
  // Scaled so that its length is that of one unit of depth.
  vRay = uCamRot * (v.xyz / -v.z);
  gl_Position = vec4(position.xy, 0.5, 1.0);
}`;

/** Works out for the whole picture whether the camera itself is in a cloud. */
const MARCH_VERTEX = (shared: string) => shared + /* glsl */ `
uniform mat4 uInvProj;
uniform mat3 uCamRot;
/** Inside a cloud: up to where it is thinned to mist, from where on it is whole (km), and how much
 *  of it the mist keeps. */
uniform vec3 uSight;
uniform vec2 uExtent;
uniform vec2 uShift;
out vec3 vRay;
flat out vec3 vMist;
/** Whether any rain or snow may be in sight, and the height of the clouds that it falls from, km. */
flat out vec2 vWet;
/** Where in the picture the ray passes, 0..1. */
out vec2 vSpot;
void main() {
  vec2 to = (position.xy + 1.0) * uExtent - 1.0 + uShift;
  vSpot = to * 0.5 + 0.5;
  vec4 v = uInvProj * vec4(to, 0.5, 1.0);
  vRay = uCamRot * (v.xyz / -v.z);
  gl_Position = vec4(position.xy, 0.5, 1.0);
  vec3 q = spinY(uCamUp, uCloudSpin.xy);
  vec4 map = textureLod(uCloudMap, q, 0.0);
  float z = (uCamH - cloudBase(map)) / LAYER;
  float cover = lowCover(map);
  float inside = 0.0;
  vec3 build = buildOf(map);
  if (cover > 0.004 && z > -0.1 && z < roomOf(build)) {
    vec3 bend;
    float groups = cloudGroups(q, 0.1, bend);
    inside = smoothstep(-0.12, 0.0, cover + frayOf(cover, map.b) * (groups + cloudHeaps(q * (uRg + uCamH) + bend, 0.1, 2)) - need(climb(z, build).x, z));
  }
  // Seen from outside, clouds keep their edges.
  vMist = mix(vec3(0.05, 0.4, 0.2), uSight, inside);
  vWet = vec2(0.0);
  vec3 east = normalize(abs(q.y) < 0.99 ? vec3(q.z, 0.0, -q.x) : vec3(1.0, 0.0, 0.0));
  vec3 north = cross(q, east);
  for (int k = 0; k < 49; k++) {
    vec2 o = (vec2(k % 7, k / 7) - 3.0) * 45.0 / uRg;
    vec4 there = textureLod(uCloudMap, normalize(q + east * o.x + north * o.y), 2.0);
    if (rainfall(there + 0.06) > 0.0) vWet = vec2(1.0, max(vWet.y, cloudBase(there) + 0.4));
  }
}`;

export const DEPTH_GLSL = /* glsl */ `
#define SKY ${SKY.toFixed(1)}
uniform highp sampler2D uDepth;
uniform vec2 uDepthRange;
uniform float uLogFC;
/** Distance along the view axis in km. */
float depthKm(ivec2 at) {
  float d = texelFetch(uDepth, clamp(at, ivec2(0), textureSize(uDepth, 0) - 1), 0).r;
#if defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  float z = exp2(d / (uLogFC * 0.5)) - 1.0;
#elif defined(USE_REVERSED_DEPTH_BUFFER)
  float z = uDepthRange.y / (d + uDepthRange.x);
#else
  float z = uDepthRange.y / (d * 2.0 - 1.0 + uDepthRange.x);
#endif
  return min(z * 0.001, SKY);
}
`;

const SHAPE = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
${CLOUD_GLSL}
/** Gives clouds flat feet. rise is what climb asks for at height z. */
float need(float rise, float z) { return rise + 0.5 * (1.0 - smoothstep(0.0, 0.05, z)); }
/** Nothing of the clouds reaches above this height of the layer. */
float roomOf(vec3 build) { return max(1.0, mix(1.0, build.y, step(0.001, build.z))); }
`;

const MARCH = SHAPE + SHADOW_GLSL + ALOFT_GLSL + FOG_GLSL + /* glsl */ `
uniform float uPixelAngle;
uniform int uCoarse;
uniform int uSteps;
uniform int uLightSteps;
uniform int uMistSteps;
uniform float uTurn;
${DEPTH_GLSL}
#define LO ${LOWEST_KM.toFixed(2)}
#define HI ${HIGHEST_KM.toFixed(2)}
in vec3 vRay;
flat in vec3 vMist;
flat in vec2 vWet;
in vec2 vSpot;
layout(location = 0) out vec4 outCloud;
/** Distance to where the cloud begins, to its middle, and to the ground behind it, in km. The last
 *  one is the light lost per km around the camera, if that stands in fog or rain. */
layout(location = 1) out vec4 outPlace;

/** Where the ray crosses the shell at altitude h, nearer crossing first; x > y without any. */
vec2 crossings(float h, float r, float mu) {
  float b = r * mu;
  float c = (uCamH - h) * (r + uRg + h);
  float disc = b * b - c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float q = -(b + (b < 0.0 ? -1.0 : 1.0) * sqrt(disc));
  return b < 0.0 ? vec2(c / q, q) : vec2(q, c / q);
}
/** Share of ice at height z: the anvils of thunderheads are thin and have soft edges. */
float iceOf(float z, vec3 build) { return build.z * smoothstep(0.62, 0.84, z / build.y); }
float densityOf(float excess, float ice) { return SIGMA * mix(1.0, 0.2, ice) * smoothstep(0.0, mix(0.09, 0.32, ice), excess); }

/** Fog in the valleys and whatever falls from the clouds, up to the ground. */
void marchMist(vec3 v, float mu, float ground, float dither, float cone) {
  float roof = max(uFog.x > 0.0 ? uFog.z : -1.0, vWet.x * vWet.y);
  if (roof <= 0.0) return;
  float r = uRg + uCamH;
  vec2 span = crossings(roof, r, mu);
  if (span.x > span.y || span.y <= 0.0) return;
  float t = max(0.0, span.x);
  float end = min(min(span.y, ground), t + 170.0);
  if (t >= end) return;
  vec3 eye = spinY(uCamUp, uCloudSpin.xy) * r;
  vec3 ray = spinY(v, uCloudSpin.xy);
  float texel = uRg * 0.5 * PI / float(textureSize(uCloudMap, 0).x);
  float nu = dot(v, uSunDir);
  float ahead = phaseM(nu) * 4.0 * PI;
  float broad = 0.75 + 0.5 * nu * nu + 0.35 * max(0.0, nu);
  float h0 = max(0.0, altitudeAt(uCamH, mu, t));
  float muS = dot(normalize(uCamUp * r + v * t), uSunDir);
  vec3 sun = sunTransmittance(h0 + 0.2, muS) * uSunE;
  vec3 sky = skyIrradiance(h0, muS) * uSunE + moonlight();
  float start = t, clear = 1.0, first = -1.0, sumT = 0.0, sumW = 0.0, near = 0.0;
  vec3 light = vec3(0.0);
  // Through a closed cover comes grey light, a little of it, from all sides.
  vec3 grey = vec3(dot(sky, vec3(0.25, 0.5, 0.25)) * 0.3 + dot(sun, vec3(0.3, 0.5, 0.2)) * max(0.0, muS) * 0.09) * vec3(0.97, 1.0, 1.04);
  // Fog in the shade is pale too: light wanders in from the sunny fog and the slopes around it.
  vec3 shade = mix(sky, vec3(dot(sky, vec3(0.25, 0.5, 0.25))) * vec3(0.95, 1.0, 1.08), 0.5) + sun * smoothstep(-0.02, 0.35, muS) * 0.07;
  vec4 map = vec4(0.0);
  for (int i = 0; i < ${MOST_MIST}; i++) {
    if (i >= uMistSteps || t >= end || clear < 0.02) break;
    float h = altitudeAt(uCamH, mu, t);
    // How far this step may go: farther with distance, less where fog begins or ends nearby.
    float dt = 0.025 + 0.2 * (t - start) + 0.012 * start;
    float falling = -mu - t / r;
    if (uFog.x > 0.0) {
      vec2 f = fogAt(v * t);
      float over = h - f.x - f.y;
      dt = min(dt, over > 0.0 ? max(0.02, over / max(0.04, falling + 0.1)) : max(0.02, 0.3 * f.y / max(0.05, abs(falling))));
    }
    dt = min(dt, end - t);
    float at = t + dt * (0.15 + 0.7 * dither);
    vec3 rel = v * at;
    h = altitudeAt(uCamH, mu, at);
    vec3 q = normalize(eye + ray * at);
    float px = at * cone;
    map = textureLod(uCloudMap, q, log2(max(1.0, px / texel)));
    float dense = 0.0;
    vec3 S = vec3(0.0);
    // Under thick cloud little sun is left.
    float under = mix(1.0, 0.1, smoothstep(0.3, 0.72, lowCover(map)));
    if (uFog.x > 0.0) {
      vec2 f = fogAt(rel);
      float top = f.x + f.y;
      if (f.y > 0.001 && h < top + 0.3 * f.y) {
        vec3 c = q * uRg;
        float wisps = smoke(c + 5.0 * uCloudPhase, 1.7, px) + 0.6 * smoke(c.yzx + 9.0 * uCloudPhase, 0.31, px);
        float d = uFog.x * smoothstep(-0.01, 0.07, f.y) * smoothstep(1.0, 0.45, (h - f.x) / f.y + 0.5 * wisps);
        if (d > 0.0) {
          float over = max(0.0, top - h) * uFog.x * 0.7;
          float depth = over / max(0.12, muS);
          float beam = exp(-depth) * 0.32 * min(ahead, 9.0) + exp(-0.42 * depth) * 0.62 * broad + 0.16 * broad / (1.0 + 0.3 * depth);
          float lit = under * sunShare(rel * 1000.0, max(0.0, h - f.x) * 1000.0, px * 1000.0);
          S += d * (sun * lit * beam * 0.2 + mix(grey, shade, under) / PI * (0.35 + 0.5 / (1.0 + 0.35 * over)));
          dense += d;
        }
      }
    }
    float rain = vWet.x > 0.0 ? rainfall(map) : 0.0;
    if (rain > 0.0) {
      float foot = cloudBase(map);
      // Curtains hang from the clouds and trail behind them.
      vec3 c = q * uRg + vec3(0.6, 0.0, 0.35) * max(0.0, foot - h);
      float curtains = 0.75 + 0.9 * smoke(c, 9.0, px) + 0.5 * smoke(c.yzx, 2.6, px);
      float snow = snowAt(h);
      float d = rain * clamp(curtains, 0.1, 1.6) * mix(0.32, 0.75, snow) * smoothstep(foot + 0.35, foot - 0.1, h);
      S += d * (grey / PI * mix(0.8, 1.05, snow) + sun * under * 0.02 * (1.0 + min(ahead, 6.0)));
      dense += d;
    }
    if (dense > 0.0) {
      if (i == 0) near = dense;
      if (first < 0.0) first = t;
      float through = exp(-dense * dt);
      float w = clear * (1.0 - through);
      light += w * S / dense;
      sumT += w * at;
      sumW += w;
      clear *= through;
    }
    t += dt;
  }
  if (sumW <= 0.004) return;
  float alpha = min(1.0, (1.0 - clear) / 0.98);
  light *= alpha / sumW;
  // Mist right before the eye is everywhere, so it need not follow the camera's every move.
  float middle = max(0.08, sumT / sumW);
  vec3 L, T;
  marchAir(uCamH, mu, dot(uCamUp, uSunDir), nu, middle, 4, L, T);
  vec4 mist = vec4(light * T + L * uSunE * alpha, alpha);
  // Whichever is nearer covers the other.
  vec4 cloud = outCloud;
  bool front = middle < outPlace.y;
  outCloud = front ? mist + cloud * (1.0 - mist.a) : cloud + mist * (1.0 - cloud.a);
  float share = front ? alpha / outCloud.a : 1.0 - cloud.a / outCloud.a;
  outPlace.x = min(outPlace.x, first);
  outPlace.y = cloud.a > 0.0 ? mix(outPlace.y, middle, clamp(share, 0.0, 1.0)) : middle;
  outPlace.w = near;
}

void marchClouds(vec3 v, float r, float mu, float ground, float dither, float cone);

void main() {
  vec3 v = normalize(vRay);
  float r = uRg + uCamH;
  float mu = dot(uCamUp, v);
  // Whatever stands in front is dealt with once the clouds are laid over the full picture.
  int block = uCoarse * 2;
  ivec2 at = ivec2(gl_FragCoord.xy) * block;
  float ground = 0.0;
  for (int k = 0; k < block * block; k++) ground = max(ground, depthKm(at + ivec2(k % block, k / block)));
  ground = ground >= SKY * 0.5 ? SKY : ground * length(vRay);

  outCloud = vec4(0.0);
  outPlace = vec4(SKY, SKY, ground, 0.0);
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uTurn);
  float cone = uPixelAngle * float(uCoarse);
  // Fog can be thinner than the ground's slope across a block, and the edge of a cloud is often the
  // line where it meets a slope. If all rays of a block ended at the same distance, that line would
  // climb in steps. So each one ends at its own spot, unless something else stands in front of it there.
  float own = depthKm(ivec2(vSpot * vec2(textureSize(uDepth, 0)))) * length(vRay);
  float end = own > 0.4 * ground ? own : ground;
  marchClouds(v, r, mu, end, dither, cone);
  marchMist(v, mu, end, dither, cone);
}

void marchClouds(vec3 v, float r, float mu, float ground, float dither, float cone) {
  vec2 high = crossings(HI, r, mu);
  vec2 low = crossings(LO, r, mu);
  if (high.x > high.y || high.y <= 0.0) return;
  float t = max(0.0, high.x);
  float end = min(high.y, ground);
  // The ray may dip below all clouds and come back up beyond the horizon.
  if (low.x > low.y) low = vec2(1e9, -1e9);
  if (low.x <= 0.0 && low.y > t) t = low.y;
  if (t >= end) return;

  float texel = uRg * 0.5 * PI / float(textureSize(uCloudMap, 0).x);
  vec3 eye = spinY(uCamUp, uCloudSpin.xy) * r;
  vec3 ray = spinY(v, uCloudSpin.xy);
  vec3 sunDir = spinY(uSunDir, uCloudSpin.xy);
  float nu = dot(v, uSunDir);
  // Forward glow with a silver lining, a weaker one backward, and light without direction.
  float ahead = phaseM(nu) * 4.0 * PI;
  float broad = 0.75 + 0.5 * nu * nu + 0.35 * max(0.0, nu);

  float clear = 1.0;
  vec3 light = vec3(0.0);
  float first = -1.0, sumT = 0.0, sumW = 0.0;
  float last = 0.0, hit = -1.0;
  vec3 sun = vec3(0.0), sky = vec3(0.0);
  float fine = max(0.09, t * 0.008);
  // With few steps to spend, search for clouds in longer strides, or those at the horizon go missing.
  float stride = clamp(90.0 / float(uSteps), 1.0, 2.0);
  // A ray that starts in a cloud has to make up for this first stretch.
  float missed = dither * fine;
  t += missed;
  for (int i = 0; i < ${MOST_STEPS}; i++) {
    if (i >= uSteps || t >= end) break;
    if (t > low.x && t < low.y) {
      t = low.y + dither * max(0.09, low.y * 0.008);
      last = 0.0;
      continue;
    }
    vec3 at = eye + ray * t;
    vec3 q = normalize(at);
    float h = altitudeAt(uCamH, mu, t);
    float rising = abs(dot(q, ray));
    float px = t * cone;
    fine = max(0.045, min(t * 0.012, 0.22 / max(0.02, rising)));
    // A ray that skims the clouds gets less careful as its steps run low. If it gave up on the way,
    // the rain below would show through.
    float hurry = fine * (1.0 + 4.0 * smoothstep(0.35, 0.9, float(i) / float(uSteps)));
    // Yet it must not drop past a whole layer of thin cloud in one go.
    float least = min(hurry * 2.0, 0.12 / max(0.02, rising)) * stride;

    vec4 map = textureLod(uCloudMap, q, log2(max(1.0, px / texel)));
    float foot = cloudBase(map);
    float z = (h - foot) / LAYER;
    vec3 build = buildOf(map);
    float room = roomOf(build);
    vec2 climbs = climb(max(0.0, z), build);
    float cover = lowCover(map);
    float fray = frayOf(max(0.0, cover), map.b);
    // The most that noise could add here. Far from it, take long steps.
    float most = cover < 0.004 ? 0.0 : cover + 1.15 * fray;
    // How fast the need changes along the ray, per km. It is steepest where the ray is now or lower.
    float slope = rising * climbs.y / LAYER;
    float gap = z < 0.0 ? (foot - h) / max(rising, 0.02) : z > room ? (z - room) * LAYER / max(rising, 0.02) : (climbs.x - most) / (0.06 + slope);
    if (gap > 0.0) {
      // The weather changes from place to place, so there is a limit.
      last = clamp(gap * 0.9, hurry, max(1.6, t * 0.05));
      t += last;
      continue;
    }
    vec3 bend;
    float groups = cloudGroups(q, px, bend);
    // The same question again, now that only single clouds are left to add.
    gap = (climbs.x - cover - fray * (groups + 0.7)) / (0.1 + slope);
    if (gap > 0.0) {
      last = clamp(gap * stride, least, max(1.6, t * 0.05));
      t += last;
      continue;
    }
    float needed = need(climbs.x, z);
    float excess = cover + fray * (groups + cloudHeaps(at + bend, px, 4)) - needed;
    if (excess <= 0.0) {
      last = t < hit ? fine : clamp(-excess * stride / (0.3 + slope), least, max(1.0, t * 0.04));
      t += last;
      continue;
    }
    // Jumped into a cloud: go back and find its edge.
    if (last > fine * 1.5) {
      hit = t;
      t -= last - fine * (0.2 + 0.8 * dither);
      last = fine;
      continue;
    }

    float muS = dot(q, sunDir);
    if (first < 0.0) {
      first = t;
      sun = sunTransmittance(h, muS) * uSunE;
      sky = skyIrradiance(h, muS) * uSunE + moonlight();
    }
    // Cloud between here and the sun.
    float depth = 0.0, from = 0.0, stretch = 0.11;
    for (int k = 0; k < 6; k++) {
      if (k >= uLightSteps) break;
      float s = from + stretch * 0.6;
      vec3 there = at + bend + sunDir * s;
      float zs = (altitudeAt(h, muS, s) - foot) / LAYER;
      if (zs > room || zs < 0.0) break;
      float x = cover + fray * (groups + cloudHeaps(there, max(px, s * 0.12), k < 2 ? 2 : 1)) - need(climb(zs, build).x, zs);
      depth += densityOf(x, iceOf(zs, build)) * stretch;
      from += stretch;
      stretch *= 2.3;
    }
    vec3 lit = sun * sunShareAloft(v * t * 1000.0, px * 1000.0);
    // Light that is scattered many times gets deeper into a cloud than Beer's law allows.
    float beam = exp(-depth) * 0.32 * min(ahead, 9.0) + exp(-0.42 * depth) * 0.62 * broad + 0.16 * broad / (1.0 + 0.3 * depth);
    float above = max(0.0, topOf(excess + needed, build) - z) * LAYER;
    float roof = 1.0 / (1.0 + 1.8 * above);
    // Deep below a closed cover nothing is left of the sky's blue.
    float closed = smoothstep(0.5, 0.85, cover) * max(0.0, 1.0 - z);
    vec3 glow = mix(sky, vec3(dot(sky, vec3(0.25, 0.5, 0.25)) * 0.9 + dot(lit, vec3(0.3, 0.5, 0.2)) * max(0.0, muS) * 0.12) * vec3(0.98, 1.0, 1.03), closed);
    vec3 S = lit * beam * 0.2 + glow / PI * (0.14 + 0.5 * roof);
    // Sea and land send a little light back up to the feet.
    S += (lit * max(0.0, muS) * 0.6 + sky) * 0.05 / PI * vec3(0.9, 1.0, 1.05) * max(0.0, 1.0 - z);

    float mist = smoothstep(vMist.x, vMist.y, t);
    float dense = mix(vMist.z, 1.0, mist * mist);
    // Thin mist needs no short steps. The last one ends at the ground.
    fine = min(fine * (3.0 - 2.0 * dense), end - t);
    float through = exp(-densityOf(excess, iceOf(z, build)) * dense * (i == 0 ? fine + missed : fine));
    float w = clear * (1.0 - through);
    light += w * S;
    sumT += w * t;
    sumW += w;
    clear *= through;
    if (clear < 0.03) break;
    last = fine;
    t += fine;
  }
  if (sumW <= 0.0) return;
  // What is left of the background after breaking off early would only be noise.
  float alpha = min(1.0, (1.0 - clear) / 0.97);
  light *= alpha / sumW;
  float middle = sumT / sumW;
  vec3 L, T;
  marchAir(uCamH, mu, dot(uCamUp, uSunDir), nu, middle, 4, L, T);
  outCloud = vec4(light * T + L * uSunE * alpha, alpha);
  outPlace.xy = vec2(first, middle);
}`;

/** Puts the few rays of this frame in their places among those of the frames before, which are moved
 *  along with the camera. */
const SMOOTH = /* glsl */ `
precision highp float;
#define SKY ${SKY.toFixed(1)}
uniform sampler2D uCloud, uPlace, uOldCloud, uOldPlace;
uniform mat4 uOldViewProj;
uniform vec3 uMoved;
uniform vec2 uExtent;
uniform ivec2 uSpot;
/** Weight of a new ray, and that of the picture between the new rays. */
uniform vec2 uFresh;
/** 1 while the camera travels, or when the weather itself moves visibly from frame to frame, as with
 *  the clock sped up. A pixel of clear sky cannot tell by itself. */
uniform float uStir;
in vec3 vRay;
layout(location = 0) out vec4 outCloud;
layout(location = 1) out vec4 outPlace;
/** The old picture between its pixels. A plain mean of neighbours would blur a little more with
 *  every frame that the camera moves; this curve (Catmull-Rom) keeps edges. */
vec4 before(vec2 uv, vec2 size) {
  vec2 p = uv * size;
  vec2 c = floor(p - 0.5) + 0.5;
  vec2 f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w12 = 1.0 - w0 - w3;
  vec2 a = (c - 1.0) / size, b = (c + (w12 - w1) / w12) / size, d = (c + 2.0) / size;
  // The four corners add next to nothing and are left out.
  vec4 sum = texture(uOldCloud, b) * w12.x * w12.y;
  sum += texture(uOldCloud, vec2(b.x, a.y)) * w12.x * w0.y + texture(uOldCloud, vec2(b.x, d.y)) * w12.x * w3.y;
  sum += texture(uOldCloud, vec2(a.x, b.y)) * w0.x * w12.y + texture(uOldCloud, vec2(d.x, b.y)) * w3.x * w12.y;
  return sum / (w12.x * w12.y + w12.x * (w0.y + w3.y) + w12.y * (w0.x + w3.x));
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uCloud, 0);
  vec2 grid = vec2(at - uSpot) * 0.5;
  ivec2 near = clamp(ivec2(floor(grid + 0.5)), ivec2(0), size - 1);
  vec4 now = texture(uCloud, (grid + 0.5) / vec2(size));
  vec4 place = texelFetch(uPlace, near, 0);
  // How far one can see is the same for a whole block, whichever of its pixels has the new ray.
  place.z = texelFetch(uPlace, min(at / 2, size - 1), 0).z;
  outCloud = now;
  outPlace = place;
  if (uFresh.y >= 1.0) return;
  vec4 lo = now, hi = now;
  float away = place.y;
  for (int k = 0; k < 9; k++) {
    ivec2 there = clamp(near + ivec2(k % 3 - 1, k / 3 - 1), ivec2(0), size - 1);
    vec4 c = texelFetch(uCloud, there, 0);
    lo = min(lo, c);
    hi = max(hi, c);
    away = min(away, texelFetch(uPlace, there, 0).y);
  }
  vec3 seen = normalize(vRay) * away + uMoved;
  vec4 p = uOldViewProj * vec4(seen * 1000.0, 1.0);
  vec2 uv = p.xy / p.w * 0.5 + 0.5;
  if (p.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
  uv /= uExtent;
  vec2 cells = vec2(textureSize(uOldCloud, 0));
  float moving = smoothstep(0.05, 1.5, length(uv * cells - gl_FragCoord.xy));
  // Where the old picture shows something else, as behind a ridge, it is held to what is there now.
  // At rest that would only wipe out clouds too small for each of the few new rays to meet.
  vec4 slack = (hi - lo) * 0.2;
  vec4 old = max(vec4(0.0), before(uv, cells));
  old = mix(old, clamp(old, lo - slack, hi + slack), max(moving, uStir));
  // In motion the old picture is never quite right. Between the new rays it then has to give way a
  // little too, or the rays would stand out as a pattern.
  float fresh = mix(all(equal(at & 1, uSpot)) ? uFresh.x : 0.0, 0.16, moving);
  outCloud = mix(old, now, fresh);
  outCloud.a = min(outCloud.a, 1.0);
  vec4 oldPlace = texelFetch(uOldPlace, clamp(ivec2(uv * vec2(textureSize(uOldPlace, 0))), ivec2(0), textureSize(uOldPlace, 0) - 1), 0);
  // Old distances count from where the camera was. On a fast way down, clouds would seem to lie behind
  // the ground, and the ground would show in their place.
  if (oldPlace.y < SKY) oldPlace.xy = max(vec2(0.0), oldPlace.xy + away - length(seen));
  // Distances to cloud and to empty sky must not be mixed. A new ray that missed the cloud does not
  // make the picture forget how far away it is.
  if (max(oldPlace.y, place.y) < 2.0 * min(oldPlace.y, place.y)) outPlace.xy = mix(oldPlace.xy, place.xy, fresh);
  else if (place.y >= SKY && oldPlace.y < SKY && outCloud.a > 0.004) outPlace.xy = oldPlace.xy;
}`;

/** Lays the clouds over the picture, in front of or behind whatever each pixel shows. */
const COMPOSE = /* glsl */ `
precision highp float;
${DEPTH_GLSL}
uniform sampler2D uScene, uCloud, uPlace;
uniform int uCoarse;
uniform float uAmount;
uniform float uCamH;
uniform vec3 uCamUp;
uniform vec4 uFog;
uniform vec2 uGloom;
in vec3 vRay;
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 scene = texelFetch(uScene, at, 0);
  ivec2 size = textureSize(uCloud, 0);
  vec2 f = gl_FragCoord.xy / float(uCoarse) - 0.5;
  ivec2 base = ivec2(floor(f));
  f -= vec2(base);
  float here = depthKm(at);
  here = here >= SKY * 0.5 ? SKY : here * length(vRay);
  // The most that the air up to here can hold. Blocks at the edges of leaves may remember a cloud that
  // was seen between them.
  float high = uCamH + max(0.0, dot(uCamUp, vRay) / length(vRay) * here);
  float most = 1.0 - exp(-(uFog.x + 1.3 + (high > uGloom.y - 0.3 ? 11.0 : 0.0)) * here);
  vec4 ground = vec4(0.0), sky = vec4(0.0);
  float groundW = 0.0, skyW = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    ivec2 there = clamp(base + o, ivec2(0), size - 1);
    vec4 c = texelFetch(uCloud, there, 0);
    vec4 p = texelFetch(uPlace, there, 0);
    vec2 b = mix(1.0 - f, f, vec2(o));
    float w = b.x * b.y + 1e-4;
    // Prefer rays that ended at the same distance as this pixel.
    float ws = w * (p.z >= SKY * 0.5 ? 1.0 : 0.002);
    sky += ws * c;
    skyW += ws;
    float wg = w / (0.03 + abs(log2(here / p.z)));
    float shown = here >= p.z * 0.97 && p.x < p.z ? 1.0 : smoothstep(p.x * 0.98, 2.0 * p.y - p.x + 0.05, here);
    // Around a camera in fog or rain, how much lies in front follows from the distance alone.
    if (p.w > 0.0) shown = max(shown, min(1.0, (1.0 - exp(-p.w * here)) / max(c.a, 0.001)));
    shown = min(shown, most / max(c.a, 0.001));
    ground += wg * shown * c;
    groundW += wg;
  }
  // Between leaves all rays nearby may have ended at the tree. Then look farther for one that did not.
  if (scene.a < 0.9 && skyW < 0.05) {
    for (int k = 0; k < 16; k++) {
      float a = 0.7854 * float(k) + (k < 8 ? 0.0 : 0.39);
      ivec2 there = clamp(base + ivec2(round(vec2(cos(a), sin(a)) * (k < 8 ? 3.0 : 7.0))), ivec2(0), size - 1);
      float w = texelFetch(uPlace, there, 0).z >= SKY * 0.5 ? (k < 8 ? 1.0 : 0.1) : 0.0;
      sky += w * texelFetch(uCloud, there, 0);
      skyW += w;
    }
  }
  // Pixels along a skyline hold both sky and ground; alpha tells how much of each.
  vec4 c = mix(sky / skyW, ground / groundW, scene.a) * uAmount;
  outColor = vec4(scene.rgb * (1.0 - c.a) + c.rgb, 1.0);
}`;

/** Evenly strewn numbers in 0..1. */
function halton(i: number, base: number): number {
  let r = 0;
  for (let f = 1 / base; i > 0; f /= base) {
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

export class CloudVolume {
  /** The picture with clouds in it. */
  readonly target: THREE.WebGLRenderTarget;
  /** Whether it has been drawn at all, so that its shaders are ready. */
  rehearsed = false;
  private readonly fresh: THREE.WebGLRenderTarget;
  /** Smoothed pictures: one to read and one to draw, in turns. */
  private readonly smooth: THREE.WebGLRenderTarget[];
  private now = 0;
  private turn = 0;
  private frame = 0;
  /** Frames in the smoothed picture. */
  private frames = 0;
  /** 0 while the camera moves, 1 once it has been still for a while. */
  private rest = 0;
  /** The cloud pixels cover a little more than the picture, as they come in whole blocks. This is how
   *  much more. */
  private readonly extent = { value: new THREE.Vector2(1, 1) };
  private readonly oldEye: Vec3 = [0, 0, 0];
  private readonly oldSpin = new THREE.Vector2(1, 0);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly march: THREE.ShaderMaterial;
  private readonly settle: THREE.ShaderMaterial;
  private readonly compose: THREE.ShaderMaterial;

  constructor(private readonly globals: Globals, private readonly view: ViewUniforms) {
    const make = (count: number) => new THREE.WebGLRenderTarget(4, 4, {
      count, type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.target = make(1);
    this.fresh = make(2);
    this.smooth = [make(2), make(2)];
    const uCoarse = { value: 2 };
    const depth = { uDepth: { value: null }, uDepthRange: { value: new THREE.Vector2() }, uLogFC: view.uLogFC, uCoarse };
    const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, vertexShader = VERTEX) => new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader, fragmentShader, depthTest: false, depthWrite: false,
      uniforms: { uInvProj: view.uInvProj, uCamRot: view.uCamRot, ...uniforms },
    });
    this.march = pass(MARCH, { ...globals, ...depth, uSteps: { value: 64 }, uLightSteps: { value: 4 }, uMistSteps: { value: 40 }, uTurn: { value: 0 }, uSight: { value: new THREE.Vector3() }, uShift: { value: new THREE.Vector2() }, uExtent: this.extent }, MARCH_VERTEX(SHAPE));
    this.settle = pass(SMOOTH, {
      uCloud: { value: this.fresh.textures[0] }, uPlace: { value: this.fresh.textures[1] }, uOldCloud: { value: null }, uOldPlace: { value: null },
      uOldViewProj: { value: new THREE.Matrix4() }, uMoved: { value: new THREE.Vector3() }, uFresh: { value: new THREE.Vector2() }, uStir: { value: 0 },
      uExtent: this.extent, uSpot: { value: new THREE.Vector2() },
    });
    this.compose = pass(COMPOSE, { ...depth, uScene: { value: null }, uCloud: { value: null }, uPlace: { value: null }, uAmount: { value: 1 },
      uCamH: globals.uCamH, uCamUp: globals.uCamUp, uFog: globals.uFog, uGloom: globals.uGloom });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.march);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setSize(width: number, height: number, settings: CloudSettings): void {
    const { coarse } = settings;
    const across = Math.ceil(width / coarse / 2);
    const down = Math.ceil(height / coarse / 2);
    this.target.setSize(width, height);
    this.fresh.setSize(across, down);
    for (const t of this.smooth) t.setSize(across * 2, down * 2);
    this.extent.value.set((across * 2 * coarse) / width, (down * 2 * coarse) / height);
    this.march.uniforms.uCoarse.value = coarse;
    this.march.uniforms.uSteps.value = Math.min(MOST_STEPS, settings.steps);
    this.march.uniforms.uLightSteps.value = settings.light;
    this.march.uniforms.uMistSteps.value = Math.min(MOST_MIST, Math.round(14 + 0.3 * settings.steps));
    this.frames = 0;
  }

  /** Forgets earlier frames, as after a jump. */
  reset(): void {
    this.frames = 0;
  }

  /** Draws the clouds over scene, seen from eye (metres from the planet's centre) by camera, which
   *  looks at something range metres away. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.WebGLRenderTarget, eye: Vec3, range: number, camera: THREE.PerspectiveCamera, amount: number, dt: number): void {
    const moved = sub(eye, this.oldEye);
    // Clouds part in front of a camera that has come to rest in one, and close in when it moves on.
    const resting = length(moved) < 0.05 * range * dt;
    this.rest = resting ? Math.min(1, this.rest + dt / PARTING) : Math.max(0, this.rest - (2 * dt) / PARTING);
    const open = smoothstep(0, 1, this.rest);
    const sight = MIST + (Math.max(MIST, (range / 1000) * BEYOND) - MIST) * open;
    this.march.uniforms.uSight.value.set(0.2 + (sight * 0.92 - 0.2) * open, sight, (0.15 - 0.09 * open) / sight);
    if (length(moved) > LEAP * 1000) this.frames = 0;
    const draw = (m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget) => {
      this.quad.material = m;
      renderer.setRenderTarget(to);
      renderer.render(this.scene, this.camera);
    };
    const m = this.march.uniforms;
    const e = camera.projectionMatrix.elements;
    m.uDepth.value = scene.depthTexture;
    m.uDepthRange.value.set(e[10], e[14]);
    this.turn = (this.turn + 0.61803399) % 1;
    m.uTurn.value = this.turn;
    this.frame = (this.frame + 1) % (TURNS.length * SPOTS);
    const [x, y] = TURNS[this.frame % TURNS.length];
    // Each time its turn comes, a cloud pixel has a ray through another spot, which smooths edges.
    const spot = Math.floor(this.frame / TURNS.length) + 1;
    m.uShift.value.set(x - 1 + halton(spot, 2), y - 1 + halton(spot, 3)).multiply(this.extent.value);
    m.uShift.value.x /= this.fresh.width;
    m.uShift.value.y /= this.fresh.height;
    draw(this.march, this.fresh);

    const old = this.smooth[this.now];
    this.now = 1 - this.now;
    const next = this.smooth[this.now];
    const s = this.settle.uniforms;
    s.uOldCloud.value = old.textures[0];
    s.uOldPlace.value = old.textures[1];
    // The weather turns about the planet's axis. Around the camera that is a plain shift.
    const { x: cos, y: sin } = this.globals.uCloudSpin.value;
    const turned = Math.asin(sin * this.oldSpin.x - cos * this.oldSpin.y);
    s.uMoved.value.set(moved[0] + turned * eye[2], moved[1], moved[2] - turned * eye[0]).divideScalar(1000);
    s.uStir.value = resting ? Math.min(1, (Math.abs(turned) * this.globals.uRg.value) / STIR) : 1;
    this.oldSpin.set(cos, sin);
    s.uSpot.value.set(x, y);
    // The first frame has to fill the whole picture, and at first every turn counts the same.
    const fresh = FRESH + (CALM - FRESH) * open * (1 - s.uStir.value);
    s.uFresh.value.set(Math.max(fresh, 1 / (1 + Math.floor(this.frames / TURNS.length))), this.frames === 0 ? 1 : 0);
    this.frames++;
    draw(this.settle, next);

    const c = this.compose.uniforms;
    c.uDepth.value = scene.depthTexture;
    c.uScene.value = scene.texture;
    c.uCloud.value = next.textures[0];
    c.uPlace.value = next.textures[1];
    c.uAmount.value = amount;
    draw(this.compose, this.target);

    s.uOldViewProj.value.copy(this.view.uViewProj.value);
    this.oldEye.splice(0, 3, ...eye);
    this.rehearsed = true;
  }

  dispose(): void {
    for (const t of [this.target, this.fresh, ...this.smooth]) t.dispose();
    this.quad.geometry.dispose();
    retire(this.march, this.settle, this.compose);
  }
}
