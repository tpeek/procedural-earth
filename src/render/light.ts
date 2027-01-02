/** Daylight as it reaches the ground and whatever stands on it: sun and sky after the air above
 *  and both cloud decks. Needs the snippets of the atmosphere and of the clouds. */
import { HIGH_DECK_KM } from './clouds/shape';
import { FOG_GLSL } from './weather/fog';

export const DAYLIGHT_GLSL = FOG_GLSL + /* glsl */ `
/** Optical thickness of a deck at unit direction p. */
float cloudAbove(vec3 p, float px, int deck, int octaves) {
  vec3 q = spinY(p, deck == 0 ? uCloudSpin.xy : uCloudSpin.zw);
  float blur = px * float(textureSize(uCloudMap, 0).x) / (uRg * 0.5 * PI);
  return cloudThickness(q, textureLod(uCloudMap, q, max(0.0, log2(blur))), px, deck, octaves);
}
/** Distance toward the sun to altitude h, from r km off the planet's centre at altitude altKm. */
float sunwardTo(float h, float altKm, float r, float muS) {
  float b = r * muS;
  return -b + sqrt(max(0.0, b * b - (altKm - h) * (r + uRg + h)));
}
/** Footprint in km of shadows of clouds seen by a pixel of px metres. Their edges are never sharp. */
float cloudBlur(float px) { return max(px * 0.001, 0.12); }
float underLow(float thickness) { return mix(0.16, 1.0, exp(-thickness * 0.7)); }
float underHigh(float thickness) { return mix(0.4, 1.0, exp(-thickness * 0.6)); }
/** Peaks rise out of the clouds and leave their shadow behind little by little. */
float belowClouds(float low, float altKm) { return 1.0 - smoothstep(low - 0.8, low, altKm); }
/** Share of the sun that both decks and any fog let through to a spot of px metres at altitude altKm. muS is the
 *  sine of the sun's height. */
float cloudShade(vec3 up, float altKm, float muS, float px) {
  if (muS <= 0.0 || uCloudAmount <= 0.0) return 1.0;
  float r = uRg + altKm;
  float low = deckAltitude(textureLod(uCloudMap, spinY(up, uCloudSpin.xy), 1.0));
  float blur = cloudBlur(px);
  vec3 pos = up * r;
  float left = fogShade(up, altKm, muS) * underHigh(cloudAbove(normalize(pos + uSunDir * sunwardTo(${HIGH_DECK_KM.toFixed(1)}, altKm, r, muS)), blur * 2.0, 1, 2));
  if (altKm < low) left *= mix(1.0, underLow(cloudAbove(normalize(pos + uSunDir * sunwardTo(low, altKm, r, muS)), blur * 1.5, 0, 4)), belowClouds(low, altKm));
  return left;
}
/** The same in two parts, for clouds with firm edges. This one changes slowly from place to place:
 *  where the sun's ray meets the low clouds and how strong they are there before single clouds are
 *  told apart, then how much those matter, by noise and by height, and what the high clouds and fog
 *  leave. */
void cloudShadeBroad(vec3 up, float altKm, float muS, float px, out vec4 place, out vec3 rest, out vec3 build) {
  float r = uRg + altKm;
  float low = deckAltitude(textureLod(uCloudMap, spinY(up, uCloudSpin.xy), 1.0));
  float blur = cloudBlur(px);
  vec3 pos = up * r;
  rest.z = fogShade(up, altKm, muS) * underHigh(cloudAbove(normalize(pos + uSunDir * sunwardTo(${HIGH_DECK_KM.toFixed(1)}, altKm, r, muS)), blur * 2.0, 1, 2));
  rest.y = belowClouds(low, altKm);
  vec3 q = spinY(normalize(pos + uSunDir * sunwardTo(low, altKm, r, muS)), uCloudSpin.xy);
  vec4 map = textureLod(uCloudMap, q, 0.0);
  float cover = max(0.0, lowCover(map));
  rest.x = frayOf(cover, map.b);
  build = buildOf(map);
  vec3 bend;
  place.w = cover + rest.x * cloudGroups(q, blur * 1.5, bend);
  place.xyz = q * (uRg + low) + bend;
}
/** And this one adds the outlines of single clouds. */
float cloudShadeFine(vec4 place, vec3 rest, vec3 build, float px) {
  // Along the horizon, what corners of triangles hand over can lie far outside what any of them had.
  build = clamp(build, vec3(0.0), vec3(1.0, 2.0, 1.0));
  float strength = place.w + rest.x * cloudHeaps(place.xyz, cloudBlur(px) * 1.5, 2);
  return rest.z * mix(1.0, underLow(solidThickness(strength, build) * uCloudAmount), rest.y);
}
/** Light from the sun and from the sky at altitude altKm, where the clouds let through this share of
 *  the sun. */
void daylight(float share, float altKm, float muS, out vec3 sun, out vec3 sky) {
  vec3 clear = sunTransmittance(altKm, muS) * uSunE;
  sun = clear * share;
  sky = skyIrradiance(altKm, muS) * uSunE;
  // What cloud blocks partly returns as soft light.
  // Under single clouds little of it does: they send most light back up or past their edges.
  sky += (clear - sun) * max(0.0, muS) * mix(0.34, 0.08, uCloudSolid);
  // Light bounced between ground and haze washes out much of the sky's blue, and the
  // bright band around a low sun lights the land more than the average sky does.
  sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.55, 0.15))) * vec3(1.03, 1.0, 0.95), 0.55);
  float dusk = (1.0 - smoothstep(-0.02, 0.16, muS)) * smoothstep(-0.24, -0.05, muS);
  sky += dusk * vec3(0.0058, 0.0047, 0.0052) * uSunE;
}
`;
