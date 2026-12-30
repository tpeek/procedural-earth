/** Looks up in the shadow maps of the trees how much sun they leave, for the ground, the water and
 *  the trees themselves. treeShadows.ts draws the maps. */
import { DRIFT, LIFT, SQUARES, USABLE } from './treeFrames';

/** How far towards the sun from its middle a plant of height h starts to throw its shadow, in metres.
 *  With trees this is about where the crown's sunny side is. A shadow takes half a metre to set in,
 *  so low plants start theirs earlier, or the ground at their foot would stay lit. */
export const AHEAD_GLSL = /* glsl */ `
float aheadOf(float h) { return max(0.35 * h, 0.45); }
`;

/** Strength of the shadow of a tree at a share d of the distance where trees end. The last ones look
 *  like the ground, so that the wood has no edge; dark shadows would give them away. */
export const FADING_GLSL = /* glsl */ `
float shadowLeft(float d) { return 1.0 - smoothstep(0.25, 0.7, d); }
`;

export const LEAF_LIGHT_GLSL = /* glsl */ `
/** Light that comes through and off the leaves into the shade below them, as a share of the sun. */
const vec3 LEAF_LIGHT = vec3(0.05, 0.07, 0.022);
`;

export const TREE_SHADOW_GLSL = LEAF_LIGHT_GLSL + FADING_GLSL + AHEAD_GLSL + /* glsl */ `
uniform highp sampler2DArray uTreeShade;
uniform int uTreeMaps;
/** 1 / size in metres of the finest texel. */
uniform float uTreeFinest;
/** From a place relative to the camera to -1..1 across the map and along its depth. */
uniform vec4 uTreeX[${SQUARES}];
uniform vec4 uTreeY[${SQUARES}];
uniform vec4 uTreeZ[${SQUARES}];
/** Layer, how far the map has faded in, and depth over which a shadow sets in. */
uniform vec3 uTreeInfo[${SQUARES}];
/** The ground below the camera, on the map. */
uniform vec3 uTreeFoot[${SQUARES}];
vec3 treeSpot(int i, vec3 rel) {
  return vec3(dot(rel, uTreeX[i].xyz) + uTreeX[i].w, dot(rel, uTreeY[i].xyz) + uTreeY[i].w, dot(rel, uTreeZ[i].xyz) + uTreeZ[i].w);
}
float treeWeight(int i, vec3 at) {
  // Measured from the camera, so that the edge moves along with it and not with each new drawing.
  at = max(abs(at), abs(at - uTreeFoot[i]) + ${DRIFT.toFixed(2)});
  return uTreeInfo[i].y * (1.0 - smoothstep(${(USABLE - 0.16).toFixed(2)}, ${USABLE.toFixed(2)}, max(at.x, max(at.y, at.z))));
}
float treeCover(int i, vec3 at, float soft) {
  vec2 t = textureLod(uTreeShade, vec3(at.xy * 0.5 + 0.5, uTreeInfo[i].x), 0.0).rg;
  return t.r * smoothstep(0.0, max(uTreeInfo[i].z, soft * length(uTreeZ[i].xyz)), t.g / max(t.r, 1e-3) - at.z - ${LIFT.toFixed(1)});
}
/** Share of the sun that trees leave to a place, and how far the maps know it.
 *  @param soft metres behind a tree over which its shadow sets in, at least */
vec2 treeShare(vec3 rel, float px, float soft) {
  if (uTreeMaps == 0) return vec2(1.0, 0.0);
  // As with the mountains: the first map that may reach here. The next one surely does.
  vec3 at = abs(treeSpot(0, rel));
  int last = uTreeMaps - 1;
  int i = clamp(int(ceil(0.5 * log2(max(px * uTreeFinest * 0.5, max(at.x, max(at.y, at.z)) * ${(1 / (USABLE + 2 * DRIFT)).toFixed(4)})))), 0, last);
  at = treeSpot(i, rel);
  float known = treeWeight(i, at);
  float cover = known > 0.0 ? known * treeCover(i, at, soft) : 0.0;
  if (known < 1.0 && i < last) {
    at = treeSpot(i + 1, rel);
    float w = (1.0 - known) * treeWeight(i + 1, at);
    cover += w * treeCover(i + 1, at, soft);
    known += w;
  }
  return vec2(1.0 - cover, known);
}
/** Share of the sun that trees leave to a spot on a tree. A crown shades itself by the way it is
 *  lit, so for leaves only trees that stand clearly before this one count; its trunk lies in the
 *  shadow of its own crown too.
 *  @param spread looks at four places around this one, against flicker while the sun moves */
float treeShareOn(vec3 at, vec3 middle, float height, bool trunk, float px, bool spread) {
  float ahead = aheadOf(height) + (trunk ? 0.15 * height : dot(middle - at, uSunDir) + 0.1 * height);
  // Where a tree borders on one before it, the map jumps from one to the other within a texel. A
  // sharp limit there would switch the shade on and off whenever the sun moves a little.
  at += uSunDir * ahead;
  float share;
  if (spread) {
    vec3 a = normalize(cross(uSunDir, vec3(0.3, 0.9, 0.3))) * 0.09 * height;
    vec3 b = cross(a, uSunDir);
    share = 0.25 * (treeShare(at + a, px, 0.5 * height).x + treeShare(at - a, px, 0.5 * height).x + treeShare(at + b, px, 0.5 * height).x + treeShare(at - b, px, 0.5 * height).x);
  } else share = treeShare(at, px, 0.5 * height).x;
  // Between so many leaves some patches of sunlight are left everywhere.
  return mix(0.12, 1.0, share);
}
`;
