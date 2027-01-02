/** Shaders that grow grass and flowers and strew stones. The graphics chip does the planting itself:
 *  each blade, flower and stone finds its spot from its number, and there reads from the tile's own textures
 *  how high the ground lies, what it looks like and what grows on it. */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import type { Globals } from '../globals';
import { PROBE_GLSL } from '../lightProbe';
import { fit, TILE_NOISE_GLSL } from '../noiseTexture';
import { SHADOW_GLSL } from '../shadows';
import { TREE_SHADOW_GLSL } from '../trees/treeShade';
import { WIND_GLSL } from '../wind';
import { CLUMP, KEPT_GLSL } from './plots';

const SHARED = ATMOSPHERE_GLSL + /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uPixelAngle;
vec3 moonlight() { return vec3(0.62, 0.74, 1.0) * uSunE * 0.0042; }
`;

const PLANT = SHARED + KEPT_GLSL + PROBE_GLSL + SHADOW_GLSL + TREE_SHADOW_GLSL + WIND_GLSL + /* glsl */ `
/** Which plot of the tile, row by row. */
in float aPlot;
in float aNumber;
/** Corners of the ground's mesh relative to the tile's centre; in w how the square is split. */
uniform highp sampler2D uGround;
uniform int uSide;
uniform uint uSeed;
/** Blades or stones that a full plot has. */
uniform float uTotal;
uniform float uFade;
uniform sampler2D uColor, uData;
uniform vec2 uTexMap;
${TILE_NOISE_GLSL}#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
out float vFragDepth;
#endif
uint scramble(uint v) {
  v = v * 747796405u + 2891336453u;
  v = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (v >> 22u) ^ v;
}
float chance(inout uint s) {
  s = scramble(s);
  return float(s >> 8u) / 16777216.0;
}
/** The ground at a spot of a plot, on the very triangle that is drawn there. */
vec3 groundAt(ivec2 plot, vec2 at, out vec3 across, out vec3 down) {
  vec4 a = texelFetch(uGround, plot, 0);
  vec3 b = texelFetch(uGround, plot + ivec2(1, 0), 0).xyz;
  vec3 c = texelFetch(uGround, plot + ivec2(0, 1), 0).xyz;
  vec3 d = texelFetch(uGround, plot + ivec2(1, 1), 0).xyz;
  bool above = a.w > 0.5 ? at.x + at.y < 1.0 : at.x > at.y;
  bool left = a.w > 0.5 ? above : !above;
  across = above ? b - a.xyz : d - c;
  down = left ? c - a.xyz : d - b;
  return a.w > 0.5 && !above ? d - (1.0 - at.x) * across - (1.0 - at.y) * down : a.xyz + at.x * across + at.y * down;
}
/** Noise at a wavelength in metres, -1..1, the same as the ground's own detail has. */
float rough(vec3 local, float lambda) {
  return textureLod(uNoise, noiseSpot(local, lambda), 0.0).r * 2.0 - 1.0;
}
void project(vec3 rel) {
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * rel, 1.0);
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  vFragDepth = 1.0 + gl_Position.w;
#endif
}
void none() { gl_Position = vec4(0.0, 0.0, 0.0, -1.0); }
/** Whatever is shown stays; the last quarter shrinks away. */
float grownBy(float share) { return clamp((1.0 - (aNumber + 0.5) / uTotal / max(share, 1e-4)) * 4.0, 0.0, 1.0); }
`;

const DEPTH_OUT = /* glsl */ `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = log2(vFragDepth) * uLogFC * 0.5;
#endif
`;
const DEPTH_IN = /* glsl */ `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
uniform float uLogFC;
in float vFragDepth;
#endif
`;

const GRASS_VERTEX = PLANT + /* glsl */ `
/** Taken inside the blade: at its very edge the colour would be carried past the corners. */
centroid out vec3 vColor;
void main() {
  int n = int(aPlot + 0.5);
  ivec2 plot = ivec2(n % uSide, n / uSide);
  float clumps = uTotal / ${CLUMP.toFixed(1)};
  uint clump = scramble(scramble(uSeed + uint(n)) + uint(mod(aNumber, clumps)));
  uint own = scramble(clump ^ (uint(aNumber) * 0x9e3779b1u));
  vec2 at = vec2(chance(clump), chance(clump));
  float lush = chance(clump);
  float straw = chance(clump);
  float way = chance(clump) * 6.2831853;
  float a = chance(own) * 6.2831853;
  at += vec2(cos(a), sin(a)) * sqrt(chance(own)) * 0.055;
  vec3 across, down;
  vec3 local = groundAt(plot, at, across, down);
  vec3 root = local + modelMatrix[3].xyz;
  float dist = length(root);
  vec2 uv = (vec2(plot) + at) / float(uSide) * uTexMap.x + uTexMap.y;
  vec4 soil = textureLod(uColor, uv, 0.0);
  float family = soil.a;
  float left = kept(dist);
  // Grass grows in patches, more broken where it is dry.
  float dry = smoothstep(0.27, 0.45, family);
  float wood = 1.0 - smoothstep(0.1, 0.22, family);
  float broad = rough(local, ${fit(14)});
  float fine = rough(local, ${fit(2)});
  float grow = grassy(family) * smoothstep(0.05, 0.3, textureLod(uData, uv, 0.0).z);
  grow *= smoothstep(-0.55, 0.15, 0.5 * broad + 0.8 * fine + mix(0.45, -0.1, max(dry, wood)));
  float grown = grownBy(grow * left);
  if (grown <= 0.0) { none(); return; }

  float height = mix(0.44, 0.17, max(dry, 0.75 * wood)) * (0.6 + 0.75 * lush) * (0.9 + 0.5 * broad) * (0.65 + 0.6 * chance(own));
  // Short blades fill the gaps close to the eye.
  height *= mix(1.0, 0.5, smoothstep(0.25, 0.7, aNumber / uTotal)) * (0.35 + 0.65 * grown) * uFade;
  // Fewer blades have to cover the same ground, and none may be thinner than a pixel.
  float wide = max((0.004 + 0.005 * chance(own)) * pow(left, -0.55), 0.62 * dist * uPixelAngle) * smoothstep(0.0, 0.4, grown);
  vec3 up = uCamUp;
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up));
  vec3 north = cross(up, east);
  way += 2.6 * (chance(own) - 0.5);
  vec3 lean = east * cos(way) + north * sin(way);
  float soft = chance(own);
  float push = gust(root);
  float shiver = 0.05 * sin(uTime * (5.0 + 4.0 * soft) + way * 3.0) * (0.4 + push);
  vec3 curve = lean * (0.12 + 0.75 * soft * soft + shiver) + uWind * (0.12 + 0.62 * push * push) * (0.7 + 0.6 * soft);
  float t = position.y;
  float bent = dot(curve, curve);
  vec3 p = root + (up * (t - 0.32 * bent * t * t) + curve * t * t) * height / (1.0 + 0.25 * bent);
  vec3 v = p / max(length(p), 1e-3);
  vec3 along = up + 2.0 * t * curve;
  // A blade turns its flat side to the eye for the most part, or half of them would be lines.
  vec3 side = cross(along, v);
  side = dot(side, side) > 1e-4 ? normalize(side) : east;
  vec3 broadside = normalize(cross(along, lean) + 1e-4 * east);
  side = normalize(side + 0.5 * broadside * (dot(broadside, side) < 0.0 ? -1.0 : 1.0));
  p += side * position.x * wide * (1.0 - t * t* 0.9);

  vec3 sun, sky;
  probe(root, sun, sky);
  float px = dist * uPixelAngle;
  sun *= sunShare(root, 0.0, px);
  float share = treeShare(p, px, 0.0).x;
  vec3 through = sun * (1.0 - share) * LEAF_LIGHT;
  sun *= share;
  float muS = dot(up, uSunDir);
  float day = smoothstep(-0.02, 0.05, muS + 0.03);
  vec3 normal = normalize(up + 0.55 * lean + 0.6 * side * position.x);
  float direct = max(0.0, (dot(normal, uSunDir) + 0.25) / 1.25) * mix(0.3, 1.0, t);
  float against = 0.8 * pow(max(0.0, dot(v, uSunDir)), 5.0) * t;
  // Green and straw side by side; tips are paler than what grows below them.
  vec3 tint = mix(vec3(0.74, 0.98, 0.62), vec3(1.42, 1.24, 0.95), clamp(0.75 * straw + 0.45 * fine + 0.12, 0.0, 1.0));
  vec3 albedo = soil.rgb * tint * mix(0.62, 1.28, t);
  vec3 light = sun * (direct + against) * day + (sky * 1.4 + through + moonlight()) * mix(0.4, 1.0, t);
  // The last blades take on the look of the ground, so that the meadow has no edge.
  vec3 plain = soil.rgb * (sun * max(0.0, muS) + sky * 1.4 + moonlight());
  vColor = mix(albedo * light, plain, smoothstep(0.25, 0.95, dist / uCover)) / PI;
  project(p);
}`;

const GRASS_FRAGMENT = /* glsl */ `
precision highp float;
${DEPTH_IN}
centroid in vec3 vColor;
out vec4 outColor;
void main() {
  outColor = vec4(vColor, 1.0);
${DEPTH_OUT}}`;

/** Parts of a flower: see `flowerShape`. */
const PART = { petal: 0, heart: 1, stem: 2 } as const;

const FLOWER_VERTEX = PLANT + /* glsl */ `
/** Which part of the flower this corner belongs to. */
in float aPart;
/** How many flowers the climate allows, 0..1. */
uniform float uBloom;
centroid out vec3 vColor;
const int SORTS = 7;
/** Colour of the petals and of the heart. The first and the last sort are rare: bellflower, cornflower,
 *  yarrow, daisy, buttercup, knapweed, poppy. */
const vec3 PETALS[SORTS] = vec3[](vec3(0.30, 0.20, 0.62), vec3(0.10, 0.14, 0.62), vec3(0.74, 0.44, 0.52), vec3(0.80, 0.80, 0.76), vec3(0.78, 0.55, 0.03), vec3(0.45, 0.10, 0.40), vec3(0.70, 0.07, 0.02));
const vec3 HEARTS[SORTS] = vec3[](vec3(0.70, 0.66, 0.50), vec3(0.20, 0.10, 0.34), vec3(0.68, 0.58, 0.20), vec3(0.72, 0.45, 0.02), vec3(0.62, 0.36, 0.02), vec3(0.50, 0.20, 0.42), vec3(0.03, 0.02, 0.03));
/** Radius in centimetres, width of the petals, how far they close to a cup, and height. */
const vec4 FORM[SORTS] = vec4[](vec4(2.2, 1.00, 0.90, 0.80), vec4(2.4, 0.70, 0.30, 1.05), vec4(2.6, 1.00, 0.15, 0.85), vec4(2.5, 0.62, 0.05, 0.95), vec4(1.9, 1.10, 0.45, 1.05), vec4(1.9, 0.85, 0.80, 1.00), vec4(3.4, 1.25, 0.45, 1.15));
void main() {
  int n = int(aPlot + 0.5);
  ivec2 plot = ivec2(n % uSide, n / uSide);
  uint own = scramble(scramble(uSeed + uint(n) * 0x85ebca6bu) + uint(aNumber) * 0x9e3779b1u);
  vec2 at = vec2(chance(own), chance(own));
  vec3 across, down;
  vec3 local = groundAt(plot, at, across, down);
  vec3 root = local + modelMatrix[3].xyz;
  float dist = length(root);
  vec2 uv = (vec2(plot) + at) / float(uSide) * uTexMap.x + uTexMap.y;
  vec4 soil = textureLod(uColor, uv, 0.0);
  float family = soil.a;
  float left = kept(dist);
  float dry = smoothstep(0.27, 0.45, family);
  float wood = 1.0 - smoothstep(0.1, 0.22, family);
  // They come in drifts, with a few strays in between.
  float drift = smoothstep(-0.12, 0.38, 0.6 * rough(local, ${fit(36)}) + 0.5 * rough(local, ${fit(7)}));
  float lie = uBloom * grassy(family) * smoothstep(0.05, 0.3, textureLod(uData, uv, 0.0).z) * (0.05 + 0.95 * drift) * mix(1.0, 0.45, dry) * mix(1.0, 0.5, wood);
  float grown = grownBy(lie * left);
  if (grown <= 0.0) { none(); return; }

  // Each drift is mostly of one sort; where two meet they mix.
  float sorts = 0.5 + 0.62 * rough(local + vec3(13.0, 37.0, 5.0), ${fit(52)}) + 0.3 * rough(local + vec3(3.0, 1.0, 7.0), ${fit(11)}) + 0.34 * (chance(own) - 0.5);
  int sort = clamp(int(sorts * float(SORTS)), 0, SORTS - 1);
  vec4 form = FORM[sort];
  float tall = mix(0.48, 0.27, max(dry, 0.6 * wood)) * form.w * (0.72 + 0.5 * chance(own)) * uFade * (0.4 + 0.6 * grown);
  // Fewer have to colour the same meadow, and none may be smaller than a pixel.
  float radius = max(form.x * 0.01 * (0.8 + 0.4 * chance(own)) * pow(left, -0.35), 0.9 * dist * uPixelAngle) * grown;
  vec3 up = uCamUp;
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up));
  vec3 north = cross(up, east);
  float way = chance(own) * 6.2831853;
  vec3 lean = east * cos(way) + north * sin(way);
  float push = gust(root);
  float soft = chance(own);
  vec3 curve = lean * (0.05 + 0.3 * soft + 0.05 * sin(uTime * (4.0 + 3.0 * soft) + way * 3.0) * (0.4 + push)) + uWind * (0.08 + 0.5 * push * push);
  float bent = dot(curve, curve);
  float t = aPart > ${(PART.stem - 0.5).toFixed(1)} ? position.y : 1.0;
  vec3 p = root + (up * (t - 0.32 * bent * t * t) + curve * t * t) * tall / (1.0 + 0.25 * bent);
  vec3 v = p / max(length(p), 1e-3);

  // The flower looks up, a little to the sun and to the side it leans to.
  vec3 axis = normalize(up + 0.8 * curve + 0.45 * lean * soft + 0.3 * uSunDir);
  vec3 X = normalize(cross(axis, lean + 0.013 * up));
  vec3 Z = cross(X, axis);
  vec3 normal = axis;
  vec3 albedo;
  if (aPart > ${(PART.stem - 0.5).toFixed(1)}) {
    vec3 side = normalize(cross(up + curve, v) + 1e-4 * east);
    p += side * position.x * max(0.0012, 0.35 * dist * uPixelAngle);
    albedo = soil.rgb * vec3(0.8, 1.05, 0.65);
  } else {
    // x is the angle, y the way out from the middle, z across the petal.
    vec2 d = vec2(cos(position.x), sin(position.x));
    vec2 q = d * position.y + vec2(-d.y, d.x) * position.z * form.y;
    bool heart = aPart > ${(PART.heart - 0.5).toFixed(1)};
    float cup = form.z * position.y * position.y;
    q *= 1.0 - 0.45 * form.z * position.y;
    p += (X * q.x + Z * q.y + axis * (heart ? 0.16 : cup)) * radius;
    normal = normalize(axis - 0.9 * form.z * position.y * (X * d.x + Z * d.y));
    albedo = heart ? HEARTS[sort] : PETALS[sort] * mix(0.62, 1.0, position.y) * (0.85 + 0.3 * chance(own));
  }
  vec3 sun, sky;
  probe(root, sun, sky);
  float px = dist * uPixelAngle;
  sun *= sunShare(root, 0.0, px);
  float share = treeShare(p, px, 0.0).x;
  vec3 through = sun * (1.0 - share) * LEAF_LIGHT;
  sun *= share;
  float muS = dot(up, uSunDir);
  float day = smoothstep(-0.02, 0.05, muS + 0.03);
  float facing = dot(normal, uSunDir);
  // Petals are thin: against the light they glow.
  float direct = max(0.0, (facing + 0.3) / 1.3) + 0.35 * max(0.0, dot(v, uSunDir));
  vec3 light = sun * direct * day + (sky * 1.4 + through + moonlight()) * (0.55 + 0.45 * t);
  vec3 plain = soil.rgb * (sun * max(0.0, muS) + sky * 1.4 + moonlight());
  vColor = mix(albedo * light, plain, smoothstep(0.35, 0.97, dist / uCover)) / PI;
  project(p);
}`;

/** A flower: petals around a heart, on a stem; or for the distance just a patch of colour.
 *  Petals give x as an angle, y as the way out from the middle and z across, 1 being the radius. */
export function flowerShape(simple: boolean): { position: number[]; part: number[]; index: number[] } {
  const position: number[] = [];
  const part: number[] = [];
  const index: number[] = [];
  const corner = (x: number, y: number, z: number, of: number) => {
    position.push(x, y, z);
    part.push(of);
    return part.length - 1;
  };
  const turn = (k: number, n: number) => (k / n) * 2 * Math.PI;
  if (simple) {
    const c = Array.from({ length: 4 }, (_, k) => corner(turn(k, 4), 0.9, 0, PART.petal));
    index.push(c[0], c[1], c[2], c[0], c[2], c[3]);
    return { position, part, index };
  }
  for (let k = 0; k < 6; k++) {
    const a = turn(k, 6);
    const c = [corner(a, 0.06, 0, PART.petal), corner(a, 0.62, -0.4, PART.petal), corner(a, 0.95, -0.2, PART.petal), corner(a, 0.95, 0.2, PART.petal), corner(a, 0.62, 0.4, PART.petal)];
    for (let j = 1; j < 4; j++) index.push(c[0], c[j], c[j + 1]);
  }
  const ring = Array.from({ length: 6 }, (_, k) => corner(turn(k, 6), 0.27, 0, PART.heart));
  for (let j = 1; j < 5; j++) index.push(ring[0], ring[j], ring[j + 1]);
  const stem = [0, 0.5, 1].map((y) => [corner(-1, y, 0, PART.stem), corner(1, y, 0, PART.stem)]);
  for (let j = 0; j < 2; j++) index.push(stem[j][0], stem[j][1], stem[j + 1][0], stem[j][1], stem[j + 1][1], stem[j + 1][0]);
  return { position, part, index };
}

const STONE_VERTEX = PLANT + /* glsl */ `
/** 1 for the copy of a stone that lies flat as its shadow. */
in float aShadow;
in float aCorner;
flat out vec3 vAlbedo;
flat out vec3 vSoil;
flat out vec3 vSun;
flat out vec3 vSky;
flat out float vFlat;
out vec3 vRel;
out float vOpen;
void main() {
  int n = int(aPlot + 0.5);
  ivec2 plot = ivec2(n % uSide, n / uSide);
  uint own = scramble(scramble(uSeed ^ (uint(n) * 0x9e3779b1u)) + uint(aNumber) * 0x2545f491u);
  vec2 at = vec2(chance(own), chance(own));
  vec3 across, down;
  vec3 local = groundAt(plot, at, across, down);
  vec3 root = local + modelMatrix[3].xyz;
  float dist = length(root);
  vec2 uv = (vec2(plot) + at) / float(uSide) * uTexMap.x + uTexMap.y;
  vec4 soil = textureLod(uColor, uv, 0.0);
  float lie = stony(soil.a) * smoothstep(-0.05, 0.15, textureLod(uData, uv, 0.0).z);
  lie *= smoothstep(-0.5, 0.45, 0.6 * rough(local, ${fit(9)}) + 0.6 * rough(local, ${fit(1.6)}) + 0.25 * lie);
  float grown = grownBy(lie * kept(dist));
  float slant = dot(uCamUp, uSunDir);
  if (grown <= 0.0 || (aShadow > 0.5 && slant < 0.05)) { none(); vRel = vec3(0.0); return; }
  // The first ones are the largest, so that these are left in the distance.
  float rank = aNumber / uTotal;
  float size = (0.012 + 0.075 * pow(1.0 - rank, 9.0)) * (0.6 + 0.8 * chance(own)) * smoothstep(0.0, 0.6, grown) * uFade;
  vec3 up = uCamUp;
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up));
  float turn = chance(own) * 6.2831853;
  vec3 X = east * cos(turn) + cross(up, east) * sin(turn);
  vec3 Z = cross(X, up);
  vec3 stretch = vec3(0.8 + 0.7 * chance(own), 0.45 + 0.5 * chance(own), 0.75 + 0.4 * chance(own));
  // No two stones have the same corners.
  uint corner = scramble(own + uint(aCorner));
  vec3 q = position * stretch * (0.72 + 0.5 * chance(corner));
  vec3 p = root + (X * q.x + up * (q.y - 0.12) + Z * q.z) * size;
  probe(root, vSun, vSky);
  float px = dist * uPixelAngle;
  vSun *= sunShare(root, 0.0, px) * treeShare(root + up * size, px, 0.0).x;
  vSoil = soil.rgb;
  vec3 grey = vec3(dot(soil.rgb, vec3(0.3, 0.6, 0.1)));
  vAlbedo = mix(soil.rgb, grey, 0.4 * chance(own)) * (0.55 + 0.75 * chance(own));
  vOpen = smoothstep(-0.3, 0.45, position.y);
  vFlat = aShadow;
  if (aShadow > 0.5) {
    // Along the sun's ray to the ground, and a hair above it.
    vec3 face = normalize(cross(across, down));
    face *= sign(dot(face, up));
    // What lies in the ground throws none; it hides below the stone.
    float high = dot(p - root, face);
    p = high > 0.0 ? p - uSunDir * high / max(dot(uSunDir, face), 0.12) : root + 0.6 * (p - root - face * high);
    p += face * 0.002 - normalize(p) * dist * 0.0012;
  }
  vRel = p;
  project(p);
}`;

const STONE_FRAGMENT = SHARED + DEPTH_IN + /* glsl */ `
flat in vec3 vAlbedo;
flat in vec3 vSoil;
flat in vec3 vSun;
flat in vec3 vSky;
flat in float vFlat;
in vec3 vRel;
in float vOpen;
out vec4 outColor;
void main() {
  float sun = max(0.0, dot(uCamUp, uSunDir));
  vec3 sky = vSky * 1.4 + moonlight();
  if (vFlat > 0.5) outColor = vec4(vSoil * (sky * 0.8 + vSun * sun * 0.12) / PI, 1.0);
  else {
    // Broken faces are flat.
    vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
    if (dot(n, vRel) > 0.0) n = -n;
    float level = dot(n, uCamUp);
    vec3 light = vSun * max(0.0, dot(n, uSunDir)) + sky * (0.55 + 0.45 * level);
    // Sunny ground lights the faces turned to it.
    light += vSoil * vSun * sun * (0.85 - 0.6 * level);
    outColor = vec4(vAlbedo * light * mix(0.45, 1.0, vOpen) / PI, 1.0);
  }
${DEPTH_OUT}}`;

/** A stone: a tip over two rings, the lower one in the ground; or over one, for the distance. */
export function stoneShape(simple: boolean): { position: number[]; index: number[] } {
  const position = [0, 0.95, 0];
  const index: number[] = [];
  const rings = simple ? [{ y: -0.1, r: 1 }] : [{ y: 0.62, r: 0.68 }, { y: -0.1, r: 1 }];
  rings.forEach(({ y, r }, k) => {
    for (let i = 0; i < 5; i++) {
      const a = ((i + k * 0.5) / 5) * 2 * Math.PI;
      position.push(r * Math.cos(a), y, r * Math.sin(a));
    }
  });
  for (let i = 0; i < 5; i++) {
    const j = (i + 1) % 5;
    index.push(0, 1 + j, 1 + i);
    if (!simple) index.push(1 + i, 1 + j, 6 + i, 6 + i, 1 + j, 6 + j);
  }
  return { position, index };
}

export interface CoverUniforms {
  uGround: THREE.IUniform<THREE.Texture | null>;
  uSide: THREE.IUniform<number>;
  uSeed: THREE.IUniform<number>;
  uFade: THREE.IUniform<number>;
  uBloom: THREE.IUniform<number>;
  uColor: THREE.IUniform<THREE.Texture | null>;
  uData: THREE.IUniform<THREE.Texture | null>;
  uTexMap: THREE.IUniform<THREE.Vector2>;
  uDetailOrigin: THREE.IUniform<THREE.Vector3>;
  uDetailFine: THREE.IUniform<THREE.Vector3>;
}

export function createCoverMaterials(globals: Globals, uLogFC: THREE.IUniform<number>) {
  const tile: CoverUniforms = {
    uGround: { value: null }, uSide: { value: 1 }, uSeed: { value: 0 }, uFade: { value: 1 }, uBloom: { value: 0 }, uColor: { value: null }, uData: { value: null },
    uTexMap: { value: new THREE.Vector2(1, 0) }, uDetailOrigin: { value: new THREE.Vector3() }, uDetailFine: { value: new THREE.Vector3() },
  };
  const make = (vertexShader: string, fragmentShader: string, side: THREE.Side) => {
    const uTotal = { value: 1 };
    const material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, side, uniforms: { ...globals, ...tile, uTotal, uLogFC } });
    return Object.assign(material, { uTotal });
  };
  return { tile, grass: make(GRASS_VERTEX, GRASS_FRAGMENT, THREE.DoubleSide), flowers: make(FLOWER_VERTEX, GRASS_FRAGMENT, THREE.DoubleSide), stones: make(STONE_VERTEX, STONE_FRAGMENT, THREE.DoubleSide) };
}
