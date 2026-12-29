/** Daylight as it reaches the ground and whatever stands on it: sun and sky after the air above
 *  and both cloud decks. Needs the snippets of the atmosphere and of the clouds. */
import { HIGH_DECK_KM, LOW_DECK_KM } from './clouds';

export const DAYLIGHT_GLSL = /* glsl */ `
/** Light from the sun and from the sky at altitude altKm, where muS is the sine of the sun's
 *  height. px is the size of the spot in metres. */
void daylight(vec3 up, float altKm, float muS, float px, out vec3 sun, out vec3 sky) {
  sun = sunTransmittance(altKm, muS) * uSunE;
  sky = skyIrradiance(altKm, muS) * uSunE;
  // Shadows cast by both cloud decks. What cloud blocks partly returns as soft light.
  vec3 clear = sun;
  if (muS > 0.0 && uCloudAmount > 0.0) {
    float r = uRg + altKm;
    float b = r * muS;
    float c1 = (altKm - ${LOW_DECK_KM.toFixed(1)}) * (r + uRg + ${LOW_DECK_KM.toFixed(1)});
    float c2 = (altKm - ${HIGH_DECK_KM.toFixed(1)}) * (r + uRg + ${HIGH_DECK_KM.toFixed(1)});
    float pk = max(px * 0.001, 0.12);
    vec3 pos = up * r;
    if (c1 < 0.0) {
      float t = -b + sqrt(b * b - c1);
      sun *= mix(0.16, 1.0, exp(-cloudThickness(normalize(pos + uSunDir * t), pk * 1.5, 0, 3) * 0.7));
    }
    float t2 = -b + sqrt(max(0.0, b * b - c2));
    sun *= mix(0.4, 1.0, exp(-cloudThickness(normalize(pos + uSunDir * t2), pk * 2.0, 1, 2) * 0.6));
  }

  sky += (clear - sun) * max(0.0, muS) * 0.34;
  // Light bounced between ground and haze washes out much of the sky's blue, and the
  // bright band around a low sun lights the land more than the average sky does.
  sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.55, 0.15))) * vec3(1.03, 1.0, 0.95), 0.55);
  float dusk = (1.0 - smoothstep(-0.02, 0.16, muS)) * smoothstep(-0.24, -0.05, muS);
  sky += dusk * vec3(0.0058, 0.0047, 0.0052) * uSunE;
}
vec3 moonlight() { return vec3(0.62, 0.74, 1.0) * uSunE * 0.0042; }
`;
