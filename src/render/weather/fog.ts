/** Fog as every shader sees it, and what falls from the sky at a given height. */
import { LAPSE } from '../../world/surface';

/** Needs `uRg` and `uCamUp` of the atmosphere. */
export const FOG_GLSL = /* glsl */ `
/** Height of the valley floors and depth of the fog in them, km. Heights count from uFog.y. */
uniform highp sampler2D uFogMap;
/** From km relative to the camera to -1..1 on that map. */
uniform vec4 uFogX, uFogY;
/** Light lost per km in the thick of the fog, 0 without any; the height that the map counts from; that
 *  of the highest fog, km; and how much of its full depth the fog has. */
uniform vec4 uFog;
/** Mean temperature at sea level around the camera, °C. */
uniform float uWarmth;
/** Height of the floor and depth of the fog at rel, km. */
vec2 fogAt(vec3 rel) {
  vec2 at = vec2(dot(rel, uFogX.xyz) + uFogX.w, dot(rel, uFogY.xyz) + uFogY.w);
  vec2 f = textureLod(uFogMap, at * 0.5 + 0.5, 0.0).rg;
  return vec2(f.x + uFog.y, f.y * uFog.w * (1.0 - smoothstep(0.75, 0.98, max(abs(at.x), abs(at.y)))));
}
/** Share of the sun that the fog above lets through to altitude altKm at unit direction up. */
float fogShade(vec3 up, float altKm, float muS) {
  if (uFog.x <= 0.0) return 1.0;
  vec2 f = fogAt((up - uCamUp) * uRg);
  float over = max(0.0, f.x + f.y - max(altKm, f.x)) * uFog.x * smoothstep(-0.01, 0.07, f.y);
  return mix(0.12, 1.0, exp(-0.55 * over / max(0.2, muS)));
}
/** Share of snow in what falls at altitude km: 0 rain, 1 snow. */
float snowAt(float km) { return smoothstep(1.6, -1.2, uWarmth - ${(LAPSE * 1000).toFixed(1)} * km); }
`;
