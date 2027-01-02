/** One shader for land and water. Sharing it keeps every shoreline pixel-exact and
 *  rules out depth fighting between a separate ocean mesh and the ground. */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere';
import { CLOUD_GLSL } from './clouds/shape';
import { KEPT_GLSL } from './cover/plots';
import type { Globals } from './globals';
import { DAYLIGHT_GLSL } from './light';
import { fit, NOISE_CELLS, NOISE_SIZE, TILE_NOISE_GLSL } from './noiseTexture';
import { SHADOW_GLSL } from './shadows';
import { TREE_SHADOW_GLSL } from './trees/treeShade';
import { MIRROR_GLSL, TALLEST } from './water/mirror';
import { UNSEEN, WAVES_GLSL } from './water/waves';

const VERTEX = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uPixelAngle;
uniform float uTime;
uniform sampler2D uData;
uniform vec2 uTexMap;
${CLOUD_GLSL}${DAYLIGHT_GLSL}${TILE_NOISE_GLSL}uniform int uAirSteps;
in vec3 aMorph;
in vec2 aUv;
uniform vec3 uTileCenter;
uniform vec2 uMorphRange;
uniform float uFade;
out vec3 vRel;
out vec3 vLocal;
out vec3 vPlanet;
out vec2 vUv;
out vec3 vAirLight;
out vec3 vAirClear;
out vec4 vCloudPlace;
out vec3 vCloudRest;
out vec3 vCloudBuild;
/** How wet rain keeps the ground, 0..1, or how much snow is falling on it, 0..-1. */
out float vWet;
#ifdef WATER
/** How hard the wind mostly blows at this latitude, 0..1; see prevailingWind. */
out float vGale;
#endif
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
out float vFragDepth;
#endif
float detailPx;
vec4 detail(float lambda) { return textureLod(uNoise, noiseSpot(vLocal, lambda), 0.0) * 2.0 - 1.0; }
#ifdef WAVES
${WAVES_GLSL}
#endif
void main() {
  vec3 rel = position + modelMatrix[3].xyz;
  float m = max(smoothstep(uMorphRange.x, uMorphRange.y, length(rel)), 1.0 - uFade);
  vec3 p = position + aMorph * m;
  vLocal = p;
  vRel = p + modelMatrix[3].xyz;
  vPlanet = uTileCenter + p;
  // Haze varies smoothly and vertices sit some eight pixels apart, so integrating it
  // here looks the same as doing so for every pixel at a fraction of the cost.
  float dist = length(vRel);
  vec3 up = normalize(vPlanet);
#ifdef WATER
  float lat = degrees(asin(clamp(abs(up.y), 0.0, 1.0)));
  vec3 belt = (vec3(lat) - vec3(14.0, 47.0, 75.0)) / vec3(12.0, 13.0, 10.0);
  vGale = 0.45 + 0.55 * min(1.0, dot(exp(-belt * belt), vec3(0.85, 1.1, 0.6)));
#endif
#ifdef WAVES
  if (dist < LEVEL.y && uShoreOn.x + uShoreOn.y > 0.0) {
    float depth = -textureLod(uData, aUv * uTexMap.x + uTexMap.y, 0.0).z;
    if (depth > 0.0) {
      Shore coast = shoreAt(vRel);
      float rough = vGale * mix(1.0, smoothstep(0.2, 0.7, coast.open), coast.known);
      if (rough > 0.0 || surfHeight(coast) > 0.0) {
        float wobble = detail(${fit(180)}).x;
        depth = max(0.0, depth - ebb(coast, wobble));
        // Not below the camera's feet, where it would dip into them.
        vRel += up * lift(coast, vRel, depth, wobble, rough) * smoothstep(0.0, 0.5, depth) * smoothstep(LEVEL.y, LEVEL.x, dist) * smoothstep(3.0, 22.0, dist);
        dist = length(vRel);
      }
    }
  }
#endif
  vec3 v = vRel / dist;
  // Over a few kilometres the air hardly changes, and most of the ground in sight is that near.
  int steps = min(uAirSteps, 2 + int(dist * 0.0006));
  marchAir(uCamH, dot(uCamUp, v), dot(uCamUp, uSunDir), dot(v, uSunDir), dist * 0.001, steps, vAirLight, vAirClear);
  // So do whole groups of clouds, as long as the camera is near enough.
  vCloudPlace = vec4(0.0);
  vCloudRest = vec3(0.0);
  vCloudBuild = vec3(1.0, 1.0, 0.0);
  float muS = dot(up, uSunDir);
  if (uCloudSolid >= 1.0 && uCloudAmount > 0.0 && muS > -0.02) cloudShadeBroad(up, max(0.0, length(vPlanet) * 0.001 - uRg), muS, dist * uPixelAngle, vCloudPlace, vCloudRest, vCloudBuild);
  vWet = 0.0;
  if (uCloudSolid > 0.0) vWet = uCloudSolid * uCloudAmount * rainfall(textureLod(uCloudMap, spinY(up, uCloudSpin.xy), 0.0)) * (1.0 - 2.0 * snowAt(length(vPlanet) * 0.001 - uRg));
  vUv = aUv;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * vRel, 1.0);
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  vFragDepth = 1.0 + gl_Position.w;
#endif
}`;

const FRAGMENT = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uPixelAngle;
uniform float uTime;
${CLOUD_GLSL}${DAYLIGHT_GLSL}${SHADOW_GLSL}${TREE_SHADOW_GLSL}${KEPT_GLSL}
uniform sampler2D uColor, uData, uColorP, uDataP;
uniform vec2 uQuadrant;
uniform vec2 uTexMap;
uniform vec2 uMorphRange;
uniform float uFade;
uniform float uTexel;
uniform float uWooded;
uniform vec3 uFaceU;
${TILE_NOISE_GLSL}#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
uniform float uLogFC;
in float vFragDepth;
#endif
in vec3 vRel;
in vec3 vLocal;
in vec3 vPlanet;
in vec2 vUv;
in vec3 vAirLight;
in vec3 vAirClear;
in vec4 vCloudPlace;
in vec3 vCloudRest;
in vec3 vCloudBuild;
in float vWet;
#ifdef WATER
in float vGale;
#endif
out vec4 outColor;

/** Noise at wavelength lambda metres: value in x, gradient in yzw. */
float detailPx;
vec4 detail(float lambda) {
  // The blur level comes from distance. Screen derivatives jump at tile edges.
  vec3 spot = noiseSpot(vLocal, lambda);
  vec4 n = textureLod(uNoise, spot, log2(detailPx * ${(NOISE_SIZE / NOISE_CELLS).toFixed(1)} / lambda));
  return n * 2.0 - 1.0;
}

${WAVES_GLSL}
#ifdef WAVES
${MIRROR_GLSL}
#endif
void main() {
  float dist = length(vRel);
  float m = max(smoothstep(uMorphRange.x, uMorphRange.y, dist), 1.0 - uFade);
  vec2 uv = vUv * uTexMap.x + uTexMap.y;
  vec2 uvP = (uQuadrant + vUv) * 0.5 * uTexMap.x + uTexMap.y;
  vec4 col = texture(uColor, uv);
  vec4 dat = texture(uData, uv);
  if (m > 0.0) {
    col = mix(col, texture(uColorP, uvP), m);
    dat = mix(dat, texture(uDataP, uvP), m);
  }

  vec3 v = vRel / dist;
  vec3 up = normalize(vPlanet);
  vec3 T = normalize(uFaceU - up * dot(uFaceU, up));
  vec3 B = cross(up, T);
  float altKm = max(0.0, length(vPlanet) * 0.001 - uRg);
  float muS = dot(up, uSunDir);
  float cosV = max(0.02, -dot(v, up));
  float px = max(dist * uPixelAngle, 1e-3);

  // Procedural detail continues below the tile's own texel size.
  // A patch seen at a low angle is long but narrow. Blurred for its length it would look out of
  // focus, blurred for its width it would flicker; this lies between the two.
  detailPx = px / pow(max(cosV, 0.04), 0.3);
  float family = col.a;
  float k0 = log2(max(px * 4.0, 0.014));
  float ki = floor(k0);
  float kf = k0 - ki;
  float value = 0.0;
  vec3 grad = vec3(0.0);
  // Far tiles have texels near pixel size and stop after an octave or two. Standing on
  // the ground, seven octaves bridge the finest texel (0.6 m) and a pixel (millimetres).
  float stone = smoothstep(0.56, 0.72, family) * (1.0 - smoothstep(0.85, 0.95, family));
  int octaves = 8;
#ifdef WATER
  // Nobody sees the bed of deep water, unless it runs white.
  if (dat.z < -9.0 && dat.w >= 0.0) octaves = 0;
#endif
  for (int i = 0; i < octaves; i++) {
    float lambda = exp2(ki + float(i) + 1.0);
    if (lambda >= uTexel * 10.0) break;
    float w = (i == 0 ? 1.0 - kf : 1.0) * (1.0 - smoothstep(uTexel * 2.5, uTexel * 10.0, lambda));
    // Broad undulations belong to the terrain itself; this only adds texture.
    w *= mix(0.22, 1.0, (1.0 - smoothstep(25.0, 700.0, lambda)));
    if (w <= 0.0) continue;
    vec4 n = detail(lambda);
    // Stone breaks along creases; everything else is rounded.
    vec4 crease = vec4(0.8 - 2.4 * abs(n.x), -1.5 * sign(n.x) * n.yzw);
    n = mix(n, crease, 0.45 * stone * (1.0 - smoothstep(1.0, 3.0, lambda)));
    // Canopies are lumpiest at crown size; rock is rough at every scale.
    float canopy = smoothstep(2.0, 6.0, lambda) * (1.0 - smoothstep(14.0, 60.0, lambda)) * 1.6 + 0.4;
    float amp = family < 0.25 ? mix(canopy, 0.42, family * 4.0)
              : family < 0.5 ? mix(0.42, 0.3, family * 4.0 - 1.0)
              : family < 0.75 ? mix(0.3, 1.0, family * 4.0 - 2.0)
              : mix(1.0, 0.12, family * 4.0 - 3.0);
    value += n.x * w * amp;
    grad += n.yzw * w * amp;
  }

  float washed = 0.0;
  float shore = dat.z;
  Shore coast = Shore(500.0, vec3(0.0), 0.8, 0.0);
  float wobble = 0.0;
  // On land only the narrow strip that waves reach needs to know.
  if (uShoreOn.x + uShoreOn.y > 0.0 && (shore < 0.0 || px < 1.5)) {
    coast = shoreAt(vRel);
    if (coast.open > 0.1 && abs(coast.away) < 300.0) {
      wobble = detail(${fit(180)}).x;
      // The beach stays wet as far as the waves run up, which can be on the next tile.
      washed = smoothstep(0.1, 0.8, surfHeight(coast)) * smoothstep(-7.0, -1.0, coast.away);
      shore += ebb(coast, wobble);
    }
  }
#ifdef WATER
  // Water coverage, antialiased across the shoreline.
  float edge = max(fwidth(shore), 1e-3);
  float water = clamp(0.5 - shore / edge, 0.0, 1.0);
#else
  const float water = 0.0;
#endif

  vec3 sun, sky;
  float share = 1.0;
  if (muS > 0.0 && uCloudAmount > 0.0) share = uCloudSolid >= 1.0 ? cloudShadeFine(vCloudPlace, vCloudRest, vCloudBuild, px) : cloudShade(up, altKm, muS, px);
  daylight(share, altKm, muS, sun, sky);
  sun *= sunShare(vRel, 0.0, px);
  vec2 trees = treeShare(vRel, px, 0.0);
  vec3 throughLeaves = sun * (1.0 - trees.x) * LEAF_LIGHT;
  sun *= trees.x;
  vec3 moon = moonlight();

  vec3 color = vec3(0.0);
  if (water < 1.0) {
    vec3 n = normalize(up - T * dat.x - B * dat.y);
    // Many octaves add up close to the ground; hold their combined tilt steady.
    n = normalize(n - (grad - up * dot(grad, up)) * mix(0.62, 0.36, (1.0 - smoothstep(0.04, 0.35, px))));
    float nl = dot(n, uSunDir);
    vec3 albedo = col.rgb * max(0.35, 1.0 + 0.55 * value);
    // Where trees stand, the ground between them lies in their shade.
    float wood = 0.0;
    if (uWooded > 0.0) {
      // Only a closed wood keeps the sun out. Where trees thin out with distance, the ground shows
      // its own colour again.
      wood = smoothstep(0.21, 0.06, family);
      wood *= wood * (1.0 - smoothstep(uWooded * 0.15, uWooded * 0.75, dist)) * uFade;
    }
    vec3 sunIn = sun;
    vec3 skyIn = sky;
    if (wood > 0.0) {
      // Fallen leaves and needles, with sun only where the crowns let it through.
      albedo = mix(albedo, albedo * 0.4 + vec3(0.042, 0.03, 0.017), wood);
      trees.y *= shadowLeft(dist / uWooded);
      if (trees.y < 1.0) {
        // Where no map of their shadows reaches, or they fade out, a pattern stands in for them.
        float gap = px < 1.0 ? smoothstep(0.15, 0.75, detail(${fit(9)}).x + 0.6 * detail(${fit(2.6)}).x) : 0.25;
        sunIn *= mix(1.0, 0.06 + 0.8 * gap, wood * (1.0 - trees.y));
      }
      skyIn = (skyIn + throughLeaves * wood) * mix(1.0, 0.55, wood);
    }
    // Close up, plants vary between green and straw, and soil between dry and damp.
    float near = (1.0 - smoothstep(0.04, 0.35, px));
    if (near > 0.0) {
      float alive = (1.0 - smoothstep(0.3, 0.55, family));
      float tuft = detail(${fit(0.25)}).x + mix(0.35, 0.7, alive) * detail(${fit(1)}).x + mix(0.2, 0.5, alive) * detail(${fit(4)}).x;
      albedo *= mix(vec3(1.0), mix(vec3(1.0 + 0.2 * tuft), vec3(1.0 + 0.5 * tuft, 1.0 + 0.36 * tuft, 1.0 + 0.36 * tuft), alive), near);
    }
    // Grit on bare soil, litter below plants.
    float grit = mix(0.5, 1.0, smoothstep(0.28, 0.44, family)) * (1.0 - smoothstep(0.86, 0.94, family)) * (1.0 - smoothstep(0.004, 0.014, px));
    if (grit > 0.0) {
      vec4 coarse = detail(${fit(0.07)});
      // Too fine to be seen from farther away.
      vec4 fine = px < 0.007 ? detail(${fit(0.022)}) * (1.0 - smoothstep(0.004, 0.007, px)) : vec4(0.0);
      albedo *= 1.0 + grit * (0.34 * coarse.x + 0.42 * fine.x);
      vec3 tilt = 0.3 * coarse.yzw + 0.35 * fine.yzw;
      n = normalize(n - grit * (tilt - up * dot(tilt, up)));
      nl = dot(n, uSunDir);
    }
    // Rain darkens the ground and stands in its hollows.
    float puddle = 0.0;
    float wet = washed > 0.0 ? max(washed, vWet) : vWet;
    if (wet > 0.0) {
      if (px < 0.4 && vWet > 0.0) puddle = vWet * smoothstep(0.1, 0.3, -detail(${fit(5.3)}).x - 0.5 * detail(${fit(1.7)}).x - 6.0 * dot(dat.xy, dat.xy)) * (1.0 - smoothstep(0.12, 0.4, px)) * smoothstep(0.2, 0.4, family) * (1.0 - smoothstep(0.86, 0.94, family));
      albedo *= mix(1.0, 0.62, wet * smoothstep(0.1, 0.35, family)) * (1.0 - 0.45 * puddle);
      n = normalize(mix(n, up, 0.9 * puddle));
      nl = dot(n, uSunDir);
    } else if (wet < 0.0) {
      // Fresh snow settles where it is level, in patches at first.
      float lies = 0.75 + 0.5 * detail(${fit(5.3)}).x + 0.35 * detail(${fit(1.7)}).x + 0.3 * detail(${fit(0.31)}).x;
      albedo = mix(albedo, vec3(0.78, 0.81, 0.86), 0.85 * smoothstep(0.75, 0.2, lies + 0.9 + 1.3 * vWet - 0.6) * smoothstep(0.72, 0.9, dot(n, up)));
    }
    // The foot of the grass lies in the shade of its blades.
    if (dist < uCover) albedo *= 1.0 - 0.5 * grassy(family) * smoothstep(0.0, 0.25, kept(dist));
    // Rough ground is brighter than Lambert at low sun, darker looking into it.
    float diffuse = max(0.0, nl);
    diffuse = mix(diffuse, sqrt(diffuse) * max(0.0, muS), 0.12);
    // Slopes facing away see less sky and more shaded neighbour.
    float open = 0.55 + 0.45 * dot(n, up);
    float cavity = clamp(1.0 + 0.7 * value * step(family, 0.2), 0.45, 1.2);
    // Shaded faces are lit by the sunny ground around them as well as by the sky.
    vec3 bounce = albedo * 0.45 * max(0.0, muS) * sunIn * (1.0 - open);
    vec3 land = albedo / PI * (sunIn * diffuse * smoothstep(-0.02, 0.05, muS + 0.03) + (skyIn * 1.4 * open + bounce + moon * (0.4 + 0.6 * open)) * cavity);
    if (wet > 0.0) {
      float nv = max(0.02, dot(n, -v));
      float gloss = (0.02 + 0.98 * pow(1.0 - nv, 5.0)) * mix(max(0.16 * vWet, 0.5 * washed), 0.95, puddle);
      // Under trees their dark crowns are mirrored, not the sky.
      land = mix(land, mix(sky, skyIn * 0.2, wood) / PI * mix(1.5, 0.8, nv), gloss);
    }
    color += land * (1.0 - water);
  }
#ifdef WATER
  if (water > 0.0) {
    float depth = max(0.0, -shore);
    // Wind and open water make waves. Ponds and sheltered bays stay smooth.
    float state = vGale * mix(1.0, mix(0.2, 1.0, smoothstep(0.0, 0.6, coast.open)), coast.known);
    float calm = smoothstep(0.0, 14.0, depth) * 0.5 + 0.5;
    float rough = vGale * mix(1.0, smoothstep(0.2, 0.7, coast.open), coast.known);
    float deepEnough = smoothstep(0.0, 6.0, depth);
#ifdef WAVES
    vec3 w = chop(up, T, B, state);
    w.xy *= calm;
    Surf breakers = surf(coast, v, up, depth, wobble, px);
    vec4 rolling = swell(vRel, v, up, px, rough * breakers.swell * deepEnough);
    w.z += rolling.w;
    vec3 slope = T * w.x + B * w.y + rolling.xyz + breakers.slope;
#else
    // From high up the waves show in the glitter of the sun only.
    vec3 w = vec3(0.0, 0.0, ${UNSEEN.chop.toFixed(6)} * state * state + ${UNSEEN.swell.toFixed(6)} * rough * rough * deepEnough * deepEnough);
    vec3 slope = vec3(0.0);
#endif
    // Drops roughen the water.
    w.z += 0.012 * max(0.0, vWet);
    vec3 n = normalize(up - slope);
    float nv = max(0.02, dot(n, -v));
    float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0) * (1.0 / (1.0 + 9.0 * w.z));

    // Light absorbed on its way to the bed and back; the rest scatters off the water.
    float clarity = clamp(dat.w, 0.0, 1.0);
    // Rivers carry silt. Below zero, the water runs white.
    float silt = (1.0 - smoothstep(0.0, 0.11, clarity)) * smoothstep(0.0, 2.5, depth);
    float rapids = clamp(-dat.w, 0.0, 1.0);
    vec3 absorb = mix(vec3(0.62, 0.30, 0.34), vec3(0.36, 0.062, 0.040), clarity);
    vec3 T2 = exp(-absorb * depth * 1.25);
    vec3 deep = mix(vec3(0.010, 0.026, 0.030), vec3(0.0030, 0.0125, 0.0345), clamp(clarity * 1.1 + smoothstep(20.0, 400.0, depth) * 0.75, 0.0, 1.0));
    vec3 lagoon = vec3(0.012, 0.105, 0.125) * clarity * exp(-depth / 34.0);
    vec3 bed = col.rgb * T2 * 0.62;
    if (depth < 9.0) {
      // The bed is as uneven as dry ground, and waves gather the sunlight on it into a net.
      bed *= max(0.4, 1.0 + 0.6 * value);
#ifdef WAVES
      float clear = smoothstep(0.15, 0.5, clarity);
      if (px < 0.4 && clear > 0.0) {
        float net = abs(detail(${fit(4)}).x + detail(${fit(2.7)}).y * 0.8 + sin(uTime * 0.7 + 9.0 * wobble) * 0.12);
        bed *= 1.0 + share * clear * (1.0 - smoothstep(0.12, 0.4, px)) * smoothstep(0.1, 0.8, depth) * smoothstep(9.0, 2.0, depth) * (0.9 * smoothstep(0.24, 0.02, net) - 0.12);
      }
#endif
    }
    vec3 body = bed + (deep + lagoon + vec3(0.050, 0.046, 0.024) * silt) * (1.0 - T2);
    vec3 down = sun * max(0.0, muS) * 0.96 + sky;
    vec3 refracted = body / PI * (down + moon);

    // Sun glint from the distribution of wave slopes (Cox & Munk).
    vec3 hv = normalize(uSunDir - v);
    float ch = max(1e-3, dot(hv, n));
    float var = 0.0011 + w.z * calm * calm;
    float tan2 = (1.0 - ch * ch) / (ch * ch);
    float D = exp(-tan2 / var) / (PI * var * ch * ch * ch * ch);
    float Fh = 0.02 + 0.98 * pow(1.0 - max(0.0, dot(hv, -v)), 5.0);
    float glint = Fh * D / (4.0 * max(0.12, nv));
    // Leaves let some light through, but the sun is not seen behind them.
    vec3 spec = sun * 0.5 * min(glint, 40.0) * smoothstep(-0.02, 0.03, muS) * smoothstep(0.1, 0.6, trees.x);

    // Reflected sky: brighter toward the horizon, bluer overhead.
    vec3 rd = reflect(v, n);
    float el = clamp(dot(rd, up), 0.0, 1.0);
    vec3 skyL = sky / PI * mix(vec3(1.9, 1.75, 1.55), vec3(0.62, 0.78, 1.0), pow(el, 0.45));
    float foam = 0.0;
#ifdef WAVES
    if (F > 0.06) {
      // A ray that a wave throws below the horizon meets another wave, which throws it up again.
      vec3 ray = normalize(rd + up * max(0.0, 0.015 - dot(rd, up)));
      // The rougher the water, the less of its surroundings can be told in it. Out at sea nothing is near.
      // Beyond the maps of the shore, water at sea level is taken for the open sea and any other for a lake.
      float unrest = altKm > 0.003 ? rough * coast.known : rough;
      float tall = coast.known < 1.0 || coast.away < 490.0 ? 800.0 * unrest * unrest : ${TALLEST.toFixed(1)};
      vec4 seen = mirrored(vRel, ray, up, dist, px, (1.8 * rough + 1.2 * surfHeight(coast)) * smoothstep(LEVEL.y, LEVEL.x, dist), 1.4 * sqrt(w.z) + 0.03 * state, tall);
      // The sun has its own glitter.
      seen.a *= smoothstep(0.06, 0.12, F);
      skyL = mix(skyL, min(seen.rgb, 6.0 * max(vec3(max(skyL.r, max(skyL.g, skyL.b))), 1e-4)), seen.a);
    }
    foam = breakers.foam;
    if (washed > 0.0 && px < 1.0) foam = max(foam, washed * smoothstep(13.0, 3.0, coast.away) * smoothstep(0.09, 0.0, depth) * smoothstep(-0.3, 0.5, detail(${fit(1.3)}).x + 0.5 * detail(${fit(0.4)}).x) * (1.0 - px));
#endif
    vec3 sea = mix(refracted * (1.0 - F) + skyL * F + spec, vec3(0.75) / PI * (down + moon), foam);
    if (rapids > 0.0) {
      // White water takes its light from the slope it falls down, streaked along the way.
      vec3 fall = normalize(up - T * dat.x - B * dat.y);
      float streaks = clamp(rapids * 1.5 + 0.8 * value - 0.25, 0.0, 1.0);
      vec3 white = vec3(0.72, 0.75, 0.76) / PI * (sun * max(0.3 * max(0.0, muS), dot(fall, uSunDir)) + sky + moon);
      sea = mix(sea, white, streaks * smoothstep(0.0, 0.3, rapids));
    }
    color += sea * water;
  }
#endif

  // Seen from space, haze over the ground is thinned as a satellite mosaic would be;
  // toward the limb it returns in full.
  vec3 L = max(vAirLight, 0.0);
  vec3 Tr = clamp(vAirClear, 0.0, 1.0);
  float lift = 0.5 * smoothstep(80.0, 1500.0, uCamH) * smoothstep(0.1, 0.65, cosV);
  color = color * pow(Tr, vec3(1.0 - 0.7 * lift)) + L * uSunE * (1.0 - lift);
  outColor = vec4(color, 1.0);
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = log2(vFragDepth) * uLogFC * 0.5;
#endif
}`;

export interface TileUniforms {
  uTileCenter: THREE.IUniform<THREE.Vector3>;
  uMorphRange: THREE.IUniform<THREE.Vector2>;
  uFade: THREE.IUniform<number>;
  uColor: THREE.IUniform<THREE.Texture | null>;
  uData: THREE.IUniform<THREE.Texture | null>;
  uColorP: THREE.IUniform<THREE.Texture | null>;
  uDataP: THREE.IUniform<THREE.Texture | null>;
  uQuadrant: THREE.IUniform<THREE.Vector2>;
  uTexMap: THREE.IUniform<THREE.Vector2>;
  uTexel: THREE.IUniform<number>;
  /** Distance up to which trees stand on this tile, or 0. */
  uWooded: THREE.IUniform<number>;
  uFaceU: THREE.IUniform<THREE.Vector3>;
  uDetailOrigin: THREE.IUniform<THREE.Vector3>;
  uDetailFine: THREE.IUniform<THREE.Vector3>;
  uAirSteps: THREE.IUniform<number>;
}

export interface TerrainMaterials {
  /** For tiles with open water on them, for the same from so high up that no wave shows, and for all
   *  others. All draw the same picture. But code slows a graphics chip down even where it does not
   *  run: on dry land and from orbit everything about waves and reflections cost 1.5 to 5 ms. */
  wet: THREE.ShaderMaterial;
  far: THREE.ShaderMaterial;
  dry: THREE.ShaderMaterial;
  /** They share their uniforms. */
  tile: TileUniforms;
}

export function createTerrainMaterials(globals: Globals, uLogFC: THREE.IUniform<number>): TerrainMaterials {
  const tile: TileUniforms = {
    uTileCenter: { value: new THREE.Vector3() },
    uMorphRange: { value: new THREE.Vector2(1e20, 2e20) },
    uFade: { value: 1 },
    uColor: { value: null },
    uData: { value: null },
    uColorP: { value: null },
    uDataP: { value: null },
    uQuadrant: { value: new THREE.Vector2() },
    uTexMap: { value: new THREE.Vector2(1, 0) },
    uTexel: { value: 1 },
    uWooded: { value: 0 },
    uFaceU: { value: new THREE.Vector3() },
    uDetailOrigin: { value: new THREE.Vector3() },
    uDetailFine: { value: new THREE.Vector3() },
    uAirSteps: { value: 8 },
  };
  const make = (defines: Record<string, string>) => new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines,
    uniforms: { ...globals, ...tile, uLogFC },
  });
  return { wet: make({ WATER: '', WAVES: '' }), far: make({ WATER: '' }), dry: make({}), tile };
}
