/** Shaders for trees: models close by, portraits beyond. Both are lit by the same function and
 *  hand over to each other pixel by pixel, so the change is hard to see. */
import * as THREE from 'three';
import { VARIANTS } from '../../world/trees';
import { ATMOSPHERE_GLSL } from '../atmosphere';
import { CLOUD_GLSL } from '../clouds/shape';
import type { Globals } from '../globals';
import { DAYLIGHT_GLSL } from '../light';
import { SHADOW_GLSL } from '../shadows';
import { WIND_GLSL } from '../wind';
import { FACINGS, type PlantKinds, SHAPES } from './plantKinds';
import { PITCH, SIDES, TIERS } from './portraits';
import { LEAF_LIGHT_GLSL, TREE_SHADOW_GLSL } from './treeShade';

/** Trees shrink over the last twelfth of those shown. This much more makes up for it, so that close
 *  by, where all are shown, the last ones have their full size too. */
const FULL = 1.09;

/** Number of a grove's trees to draw at a distance, those about to vanish included. */
export function drawn(total: number, distance: number, far: number): number {
  return Math.min(total, Math.ceil(total * (FULL * share(distance, far) + 0.01)));
}

/** Share of a grove's trees shown at a distance, for trees that end at `far`. */
export function share(distance: number, far: number): number {
  const t = (a: number, b: number) => {
    const x = Math.min(1, Math.max(0, (distance / far - a) / (b - a)));
    return x * x * (3 - 2 * x);
  };
  return (1 - 0.7 * t(0.08, 0.55)) * (1 - t(0.6, 1));
}

/** Kinds that have pictures. */
export const pictured = (plants: PlantKinds) => Math.min(plants.kinds, plants.lying);

/** What the pictures of trees and their shadows have in common. */
export const treeGlsl = (plants: PlantKinds) => /* glsl */ `
/** Foot of the tree and its height; tint, then kind and variant. */
in vec4 aPlace;
in vec4 aLook;
const float REACH[${plants.kinds}] = float[](${plants.reach.map((r) => r.toFixed(3)).join(', ')});
const float SWAY[${plants.kinds}] = float[](${plants.sway.map((r) => r.toFixed(3)).join(', ')});
const float NEAR[${plants.kinds}] = float[](${plants.near.map((r) => r.toFixed(3)).join(', ')});
const float PITCH = ${((PITCH * Math.PI) / 180).toFixed(5)};
float kindOf() { return floor(aLook.a * 255.0 / ${VARIANTS.toFixed(1)} + 0.001); }
/** Whether this is a fallen trunk, whose length runs along its x axis. */
bool isLying() { return kindOf() > ${(plants.lying - 0.5).toFixed(1)}; }
float shapeOf() { return floor(fract(aLook.a * 255.0 / ${VARIANTS.toFixed(1)} + 0.001) * ${SHAPES.toFixed(1)}); }
float turnOf() { return fract(aLook.a * 255.0 / ${FACINGS.toFixed(1)} + 0.001) * 6.2831853; }
float girthOf() { return mix(${plants.girth.map((g) => g.toFixed(2)).join(', ')}, fract(aPlace.w * 13.7)); }
/** The tree's own axes: east, turned. */
void axes(vec3 up, float turn, out vec3 X, out vec3 Z) {
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up));
  vec3 north = cross(up, east);
  X = east * cos(turn) + north * sin(turn);
  Z = cross(X, up);
}
/** Size of a tree at a share d of the distance where the last ones go. They shrink away one after
 *  another; shown is the share of them that is left. */
float grownSize(float d, float count, out float shown) {
  shown = (1.0 - 0.7 * smoothstep(0.08, 0.55, d)) * (1.0 - smoothstep(0.6, 1.0, d));
  return clamp((shown * ${FULL.toFixed(2)} - float(gl_InstanceID) / count) * 12.0 + 0.04, 0.0, 1.0);
}
/** The picture taken from nearest to direction to: where this corner is in the texture, and the
 *  axes the picture lies on. */
vec2 picture(vec3 to, vec3 up, vec3 X, vec3 Z, out vec3 right, out vec3 above, out float tier) {
  // Trees change to the next picture one by one as the view moves, never all at once.
  float r1 = fract(float(gl_InstanceID) * 0.618034) - 0.5;
  float r2 = fract(float(gl_InstanceID) * 0.754878) - 0.5;
  float rise = dot(to, up);
  float side = mod(floor(atan(dot(to, Z), dot(to, X)) / 6.2831853 * ${SIDES.toFixed(1)} + 0.5 + 0.8 * r1), ${SIDES.toFixed(1)});
  tier = clamp(floor(asin(clamp(rise, 0.0, 1.0)) / PITCH + 0.5 + 0.3 * r2), 0.0, ${(TIERS - 1).toFixed(1)});
  vec3 level = to - up * rise;
  level = dot(level, level) > 1e-6 ? normalize(level) : X;
  right = cross(up, level);
  above = cross(to, right);
  return (vec2(side + shapeOf() * ${SIDES.toFixed(1)}, kindOf() * ${TIERS.toFixed(1)} + tier) + 0.5 + position.xy * 0.5) / vec2(${(SIDES * SHAPES).toFixed(1)}, ${(pictured(plants) * TIERS).toFixed(1)});
}
`;

const SHARED = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
${CLOUD_GLSL}${DAYLIGHT_GLSL}
uniform vec2 uNear;
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
#define DEEP
#endif
`;

const vertexShared = (plants: PlantKinds) => ATMOSPHERE_GLSL + SHARED + SHADOW_GLSL + TREE_SHADOW_GLSL + WIND_GLSL + treeGlsl(plants) + /* glsl */ `
flat out vec3 vTint;
flat out vec3 vSun;
flat out vec3 vSky;
flat out vec3 vUp;
flat out vec4 vAir;
flat out vec3 vClear;
/** How far the tree has turned into plain ground, 0..1. */
flat out float vPlain;
/** 1 for rocks. */
flat out float vStone;
/** Share of the sun that other trees leave to the leaves, and to the trunk. */
out vec2 vLit;
out vec3 vRel;
#ifdef DEEP
out float vFragDepth;
#endif
/** Light and haze change little across a tree, so its corners share them. */
void lightTree(vec3 rel, float portrait) {
  // Each tree asks for its own spot: shadows of clouds are smaller than a tile.
  vec3 place = uCamUp * (uRg + uCamH) + rel * 0.001;
  float far = length(place);
  vec3 up = place / far;
  float altKm = max(0.0, far - uRg);
  vStone = step(${(plants.stones[0] - 0.5).toFixed(1)}, kindOf()) * step(kindOf(), ${(plants.stones[1] + 0.5).toFixed(1)});
  vTint = pow(aLook.rgb, vec3(2.2));
  vUp = up;
  float muS = dot(up, uSunDir);
  daylight(cloudShade(up, altKm, muS, 60.0), altKm, muS, vSun, vSky);
  float dist = length(rel);
  vSun *= sunShare(rel, 0.6 * aPlace.w, dist * 0.001);
  vec3 v = rel / dist;
  marchAir(uCamH, dot(uCamUp, v), dot(uCamUp, uSunDir), dot(v, uSunDir), dist * 0.001, 3, vAir.rgb, vClear);
  vAir.a = portrait;
  vPlain = 0.0;
}
/** How far the wind pushes the top of a tree, in metres. */
vec3 swayOf(vec3 foot) { return uWind * (SWAY[int(kindOf())] * aPlace.w * (0.25 + 1.5 * gust(foot))); }
void project(vec3 rel) {
  vRel = rel;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * rel, 1.0);
#ifdef DEEP
  vFragDepth = 1.0 + gl_Position.w;
#endif
}
/** 0 where the tree is a model, 1 where it is a portrait. Each changes at a distance of its own,
 *  so that few are in between at any time. The portrait appears before the model goes, or the
 *  background would show through both. */
float handover(float dist) {
  float at = mix(uNear.x, uNear.y - 3.0, fract(aPlace.w * 7.31)) * NEAR[int(kindOf())];
  return smoothstep(at, at + 3.0, dist);
}
`;

const FRAGMENT_SHARED = ATMOSPHERE_GLSL + SHARED + LEAF_LIGHT_GLSL + /* glsl */ `
#ifdef DEEP
uniform float uLogFC;
in float vFragDepth;
#endif
flat in vec3 vTint;
flat in vec3 vSun;
flat in vec3 vSky;
flat in vec3 vUp;
flat in vec4 vAir;
flat in vec3 vClear;
flat in float vPlain;
flat in float vStone;
in vec2 vLit;
in vec3 vRel;
out vec4 outColor;
float dither() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
/** Sharp outlines at any size: coverage where the picture is antialiased, a cut elsewhere. */
void cut(float a) {
#ifdef COVERAGE
  a = (a - 0.45) / max(fwidth(a), 1e-3) + 0.5;
  if (a <= 0.02) discard;
  outColor.a = min(a, 1.0);
#else
  if (a < 0.45) discard;
  outColor.a = 1.0;
#endif
}
/** look: brightness of the leaf, its yellowness up to a half or 1 for bark, and openness. */
void shade(vec3 look, vec3 n) {
  float bark = smoothstep(0.55, 0.9, look.g);
  float yellow = min(look.g, 0.5) * 2.0;
  vec3 leaf = vTint * (0.5 + 1.5 * look.r) * mix(vec3(0.88, 1.0, 1.02), vec3(1.2, 1.05, 0.82), yellow);
  leaf = mix(leaf, vec3(dot(leaf, vec3(0.3, 0.6, 0.1))), 0.14);
  vec3 albedo = mix(leaf, vec3(0.17, 0.135, 0.105) * (0.25 + 1.25 * look.r), bark);
  albedo = mix(albedo, vTint * (0.45 + look.r), vStone);
  float muS = dot(vUp, uSunDir);
  float nl = dot(n, uSunDir);
  float open = look.b;
  // The crown shades itself; leaves let some light through, most of all against the sun.
  float direct = mix(max(0.0, (nl + 0.22) / 1.22) * mix(0.12, 1.0, open * open), max(0.0, nl) * mix(0.4, 1.0, open), vStone);
  float against = pow(max(0.0, dot(normalize(vRel), uSunDir)), 4.0);
  float through = (1.0 - bark) * open * (0.1 * max(0.0, -nl) + 0.4 * against);
  vec3 sky = (vSky * 1.4 + moonlight()) * (0.4 + 0.6 * (0.5 + 0.5 * dot(n, vUp))) * mix(0.3, 1.0, open);
  float lit = mix(vLit.x, vLit.y, bark * (1.0 - vStone));
  // Sunny ground throws light on the lower side of a rock.
  sky += vStone * vTint * vSun * mix(0.45, 1.0, lit) * max(0.0, muS) * (0.65 - 0.5 * dot(n, vUp));
  sky += vSun * (1.0 - lit) * LEAF_LIGHT;
  vec3 color = albedo / PI * (vSun * lit * (direct + through) * smoothstep(-0.02, 0.05, muS + 0.03) + sky);
  // The last trees take on the look of the ground's own forest, so that the wood has no edge.
  vec3 plain = vTint * (0.8 + 0.3 * look.r) / PI * (vSun * max(0.0, muS) + vSky * 1.4 + moonlight());
  color = mix(color, plain, vPlain);
  outColor.rgb = color * clamp(vClear, 0.0, 1.0) + max(vAir.rgb, 0.0) * uSunE;
#ifdef DEEP
  gl_FragDepth = log2(vFragDepth) * uLogFC * 0.5;
#endif
}
`;

const modelVertex = (plants: PlantKinds) => vertexShared(plants) + /* glsl */ `
in float aOpen;
in vec3 aInward;
out vec2 vTwig;
out vec3 vNormal;
out float vOpen;
out vec3 vBark;
void main() {
  // The grain of the wood runs along y.
  vBark = (isLying() ? position.yxz : position) * aPlace.w;
  vec3 X, Z;
  axes(uCamUp, turnOf(), X, Z);
  vec3 foot = aPlace.xyz;
  vTwig = uv;
  vNormal = X * normal.x + uCamUp * normal.y + Z * normal.z;
  vOpen = aOpen;
  lightTree(foot, handover(length(foot)));
  // Leaves right in front of the lens would only be in the way: they draw in.
  float girth = girthOf();
  X *= girth;
  Z *= girth;
  vec3 at = position + aInward;
  vec3 middle = foot + (isLying() ? X * at.x + uCamUp * 0.2 : uCamUp * 0.5) * aPlace.w;
  at = foot + (X * at.x + uCamUp * at.y + Z * at.z) * aPlace.w;
  vLit = vec2(treeShareOn(at, middle, aPlace.w, uv.x < 0.0 && vStone < 0.5 && !isLying(), 0.0, false));
  vec3 reach = -(X * aInward.x + uCamUp * aInward.y + Z * aInward.z) * aPlace.w;
  vec3 sway = swayOf(foot);
  // The whole crown leans with the gusts, and every twig trembles on its own.
  float y = max(0.0, position.y);
  vec3 blown = sway * y * y;
  if (uv.x >= 0.0) blown += 0.35 * length(sway) * sin(uTime * 5.0 + dot(position + aInward, vec3(31.0, 47.0, 23.0)) + vec3(0.0, 2.1, 4.2)) * y;
  project(at + reach * smoothstep(${plants.lens.map((l) => l.toFixed(2)).join(', ')}, length(at)) + blown);
}`;

const MODEL_FRAGMENT = FRAGMENT_SHARED + /* glsl */ `
uniform sampler2D uTwigs;
in vec2 vTwig;
in vec3 vNormal;
in float vOpen;
in vec3 vBark;
void main() {
  if (dither() < vAir.a * 2.0 - 1.0) discard;
  vec4 t = texture(uTwigs, vTwig);
  vec3 n = normalize(vNormal);
  if (vStone > 0.5) {
    // Rough all over, with darker stains.
    vec4 coarse = texture(uNoise, vBark * 0.55) * 2.0 - 1.0;
    vec4 grain = texture(uNoise, vBark * 2.3) * 2.0 - 1.0;
    outColor.a = 1.0;
    t = vec4(clamp(0.6 + 0.45 * coarse.x + 0.4 * grain.x, 0.1, 1.2), 2.0, 0.0, 1.0);
    vec3 tilt = 0.3 * coarse.yzw + 0.35 * grain.yzw;
    n = normalize(n - (tilt - n * dot(tilt, n)));
  } else if (vTwig.x < 0.0) {
    // Furrows run along the trunk; moss and damp stain it in patches.
    vec4 furrow = texture(uNoise, vBark * vec3(1.0, 0.16, 1.0) * 0.55) * 2.0 - 1.0;
    vec4 cracks = texture(uNoise, vBark * vec3(1.0, 0.2, 1.0) * 2.7) * 2.0 - 1.0;
    furrow = vec4(furrow.x - 0.55 * max(0.0, 0.5 - 2.2 * abs(cracks.x)), furrow.yzw + 0.7 * cracks.yzw);
    float stain = texture(uNoise, vBark * 0.06).r;
    outColor.a = 1.0;
    t = vec4(clamp(0.55 + 0.9 * furrow.x + 0.5 * (stain - 0.5), 0.1, 1.0), 2.0, 0.0, 1.0);
    // Dead wood: fresh and pale where it broke, or under moss where the rain falls on it.
    t.r += 0.55 * max(0.0, -1.0 - vTwig.y);
    t.r *= 1.0 - 0.55 * max(0.0, 1.0 - abs(vTwig.y + 0.5) * 2.0);
    float moss = texture(uNoise, vBark * 0.35).r * 2.0 - 1.0;
    moss = max(0.0, vTwig.y) * smoothstep(0.1, 0.55, dot(n, vUp) + 0.75 * moss + 0.3 * furrow.x);
    t.rg = mix(t.rg, vec2(0.55 + 0.5 * furrow.x, 0.8), moss);
    n = normalize(n - 0.5 * (furrow.yzw - n * dot(furrow.yzw, n)));
  } else {
    // Smaller pictures of a twig cover less than the twig does.
    vec2 px = vTwig * vec2(textureSize(uTwigs, 0));
    cut(t.a * (1.0 + 0.25 * max(0.0, 0.5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px)))))));
  }
  shade(vec3(t.r, mix(t.g * 0.5, 1.0, t.b), vOpen), n);
}`;

const portraitVertex = (plants: PlantKinds) => vertexShared(plants) + /* glsl */ `
uniform vec3 uUp;
uniform float uCount;
uniform float uFar;
uniform float uGrown;
out vec2 vCell;
flat out vec3 vX;
flat out vec3 vZ;
void main() {
  vec3 foot = aPlace.xyz + modelMatrix[3].xyz;
  float dist = length(foot);
  float d = dist / uFar;
  // Trees that go shrink away; the rest fill out a little to make up for them.
  float share;
  float size = grownSize(d, uCount, share) * uGrown;
  float portrait = handover(dist);
  if (size <= 0.0 || portrait <= 0.0 || isLying()) {
    gl_Position = vec4(0.0, 0.0, 0.0, -1.0);
    return;
  }
  float height = aPlace.w * size;
  float radius = REACH[int(kindOf())] * height * min(1.5, inversesqrt(max(share, 0.3)));
  vec3 center = foot + uUp * height * 0.5;
  vec3 X, Z;
  axes(uUp, turnOf(), X, Z);
  vec3 to = -normalize(center);
  vec3 right, above;
  float tier;
  vCell = picture(to, uUp, X, Z, right, above, tier);
  vX = X;
  vZ = Z;
  lightTree(foot, portrait);
  vPlain = 0.85 * smoothstep(0.3, 0.85, d);
  // At four places inside the crown; the corners of the picture lie outside it.
  vLit.x = treeShareOn(center + (right * position.x * 0.45 + above * position.y * 0.55) * radius, center, height, false, dist * 0.001, dist < 400.0);
  vLit.y = treeShareOn(foot + uUp * 0.15 * height, center, height, true, dist * 0.001, false);
  float girth = girthOf();
  right *= girth;
  above *= mix(1.0, girth, clamp(dot(to, uUp), 0.0, 1.0));
  float top = 0.5 + 0.5 * position.y;
  center += swayOf(foot) * top * top;
  // Stand the picture before the crown, not through its middle, or slopes would cut it off.
  float pull = min(0.5 * dist, radius * 0.7);
  project((center + (right * position.x + above * position.y) * radius) * (1.0 - pull / dist));
}`;

const PORTRAIT_FRAGMENT = FRAGMENT_SHARED + /* glsl */ `
uniform sampler2D uPortraits;
uniform sampler2D uNormals;
in vec2 vCell;
flat in vec3 vX;
flat in vec3 vZ;
void main() {
  if (dither() >= vAir.a * 2.0) discard;
  vec4 look = texture(uPortraits, vCell);
  vec2 px = vCell * vec2(textureSize(uPortraits, 0));
  cut(look.a * (1.0 + 0.22 * max(0.0, 0.5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px)))))));
  vec3 n = texture(uNormals, vCell).xyz * 2.0 - 1.0;
  shade(look.rgb, normalize(vX * n.x + vUp * n.y + vZ * n.z));
}`;

export interface GroveUniforms {
  uUp: THREE.IUniform<THREE.Vector3>;
  uCount: THREE.IUniform<number>;
  /** Distance at which the last trees go. */
  uFar: THREE.IUniform<number>;
  /** 0..1 while a new grove appears. */
  uGrown: THREE.IUniform<number>;
}

export interface TreeTextures {
  twigs: THREE.Texture;
  portraits: THREE.WebGLRenderTarget;
}

export function createTreeMaterials(plants: PlantKinds, globals: Globals, uLogFC: THREE.IUniform<number>, art: TreeTextures, coverage: boolean) {
  const grove: GroveUniforms = {
    uUp: { value: new THREE.Vector3() }, uCount: { value: 1 }, uFar: { value: 1 }, uGrown: { value: 1 },
  };
  /** Distances between which models hand over to portraits. */
  const uNear = { value: new THREE.Vector2() };
  const common = {
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide, alphaToCoverage: coverage, defines: coverage ? { COVERAGE: 1 } : {},
    // Alpha decides how much of a pixel a leaf covers, but must not end up in the picture. There it
    // tells the clouds which share of a pixel is solid.
    ...(coverage ? { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor } : {}),
  } as const;
  const model = new THREE.ShaderMaterial({
    ...common, vertexShader: modelVertex(plants), fragmentShader: MODEL_FRAGMENT, uniforms: { ...globals, uLogFC, uNear, uTwigs: { value: art.twigs } },
  });
  const portrait = new THREE.ShaderMaterial({
    ...common, vertexShader: portraitVertex(plants), fragmentShader: PORTRAIT_FRAGMENT,
    uniforms: { ...globals, ...grove, uLogFC, uNear, uPortraits: { value: art.portraits.textures[0] }, uNormals: { value: art.portraits.textures[1] } },
  });
  return { model, portrait, grove, uNear };
}
