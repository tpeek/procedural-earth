/** The surface of the water: swell that runs with the wind, chop on top of it, and breakers that turn
 *  toward the shore, spill over where it gets shallow and wash up the sand. */
import { SHORE_REACH } from '../../world/shoreMap';
import { fit, NOISE_CELLS, NOISE_SIZE } from '../noiseTexture';

/** Waves of the swell: length in metres, steepness, and how far each strays from the wind, radians. */
export const SWELL = [
  { length: 142, steep: 0.05, turn: 0.1 },
  { length: 97, steep: 0.052, turn: -0.28 },
  { length: 71, steep: 0.05, turn: 0.42 },
  { length: 49, steep: 0.05, turn: -0.12 },
  { length: 34, steep: 0.05, turn: 0.66 },
  { length: 25, steep: 0.048, turn: -0.6 },
] as const;

/** Breakers: metres from crest to crest, and seconds. The clock of the waves starts over every hour, into
 *  which whole waves have to fit, and whole rounds of WAVES different ones. */
export const SURF = { length: 36, period: 3600 / 420 } as const;
export const WAVES = 70;

/** The short waves on top: the longest in metres, its slope, how the slope changes from one to the next,
 *  half as long, and their number. */
const CHOP = { length: 16, steep: 0.092, next: 0.98, count: 5 } as const;

/** Pixels, in metres, that are too wide for any wave to show. */
export const WAVES_LOST = Math.max(...SWELL.map((w) => w.length)) / 2.5;
/** What the sun's glitter then still tells about the waves: the spread of their slopes, short and long
 *  ones, at full strength. */
export const UNSEEN = {
  chop: Array.from({ length: CHOP.count }, (_, i) => 0.55 * (CHOP.steep * CHOP.next ** i) ** 2).reduce((a, b) => a + b),
  swell: SWELL.reduce((sum, w) => sum + 0.5 * w.steep ** 2, 0),
} as const;

/** Needs the noise, the time and the function detail of the ground. */
export const WAVES_GLSL = /* glsl */ `
uniform highp sampler2DArray uShoreMap;
/** From metres relative to the camera to -1..1 on each map, and how much each counts. */
uniform vec4 uShoreX[${SHORE_REACH.length}], uShoreY[${SHORE_REACH.length}];
uniform vec2 uShoreOn;
/** Unit vector downwind. */
uniform vec3 uWind;
/** Waves of the swell: radians per metre along each axis, and the phase at the camera. */
uniform vec4 uSwell[${SWELL.length}];
const float STEEP[${SWELL.length}] = float[](${SWELL.map((w) => w.steep.toFixed(4)).join(', ')});
const float LONG[${SWELL.length}] = float[](${SWELL.map((w) => w.length.toFixed(1)).join(', ')});

/** Distances in metres between which waves lose their height. Farther off only their light shows. */
const vec2 LEVEL = vec2(200.0, 360.0);

struct Shore {
  /** Metres to the shore, below zero on land, and at most 500. */
  float away;
  /** Unit vector toward it. */
  vec3 dir;
  /** How open the water is, 0..1. */
  float open;
  /** Whether a map covers this place, 0..1. */
  float known;
};
/** One of the maps at rel metres from the camera, and in w how much it counts there. */
vec4 readShore(int i, vec3 rel, float on, out float w) {
  vec2 at = vec2(dot(rel, uShoreX[i].xyz) + uShoreX[i].w, dot(rel, uShoreY[i].xyz) + uShoreY[i].w);
  w = on * (1.0 - smoothstep(0.8, 0.97, max(abs(at.x), abs(at.y))));
  return w > 0.0 ? textureLod(uShoreMap, vec3(at * 0.5 + 0.5, float(i)), 0.0) : vec4(500.0, 0.0, 0.0, 0.8);
}
Shore shoreAt(vec3 rel) {
  float near;
  float far = 0.0;
  vec4 a = readShore(0, rel, uShoreOn.x, near);
  vec3 dir = -(uShoreX[0].xyz * a.y + uShoreY[0].xyz * a.z) * ${SHORE_REACH[0].toFixed(1)};
  // The map at hand does not see shores far beyond its edge; the other one does.
  float sure = near * smoothstep(170.0, 120.0, a.x);
  if (sure < 1.0) {
    vec4 b = readShore(1, rel, uShoreOn.y, far);
    if (far <= 0.0) sure = near;
    b = mix(vec4(500.0, 0.0, 0.0, 0.8), b, far);
    dir = mix(-(uShoreX[1].xyz * b.y + uShoreY[1].xyz * b.z) * ${SHORE_REACH[1].toFixed(1)}, dir, sure);
    a = mix(b, a, sure);
  }
  return Shore(a.x, dir / max(1e-3, length(dir)), a.w, max(near, far));
}

/** Metres that a pixel covers across the crests of a wave that runs along dir. Seen at a low angle, a
 *  pixel of px metres is that much longer than it is wide. v is the way of sight, up points up. */
float footprint(vec3 dir, vec3 v, vec3 up, float px) {
  float down = max(0.02, -dot(v, up));
  float along = dot(dir, v) / max(0.05, sqrt(1.0 - min(1.0, down * down)));
  return px * mix(1.0, 1.0 / down, along * along);
}

/** Slope of the swell at rel, toward the way it runs, and in w the variance too fine to be seen. */
vec4 swell(vec3 rel, vec3 v, vec3 up, float px, float strength) {
  vec4 s = vec4(0.0);
  if (strength <= 0.0) return s;
  // Waves come in groups, and no crest runs straight for long.
  vec4 bend = detail(${fit(420)});
  for (int i = 0; i < ${SWELL.length}; i++) {
    vec3 dir = uSwell[i].xyz * (LONG[i] / 6.2832);
    float w = smoothstep(2.5, 8.0, LONG[i] / footprint(dir, v, up, px));
    float a = STEEP[i] * strength;
    if (w > 0.0) {
      float phase = dot(uSwell[i].xyz, rel) + uSwell[i].w + 4.0 * bend[i & 3];
      float big = clamp(0.75 + 1.4 * bend[(i + 2) & 3], 0.0, 1.8);
      // Crests are narrower than the troughs between them.
      s.xyz += dir * a * w * big * (cos(phase) - 0.3 * sin(2.0 * phase));
    }
    s.w += 0.5 * a * a * (1.0 - w * w);
  }
  return s;
}

/** Slopes of short waves that run every which way, filtered to what the pixel can resolve.
 *  Returns slope along T and B, and the variance left unresolved. */
vec3 chop(vec3 up, vec3 T, vec3 B, float strength) {
  vec2 s = vec2(0.0);
  float hidden = 0.0;
  float lambda = ${CHOP.length.toFixed(1)};
  vec3 side = cross(up, uWind);
  float a = ${CHOP.steep.toFixed(4)} * strength;
  for (int i = 0; i < ${CHOP.count}; i++) {
    float w = smoothstep(1.6, 5.0, lambda / detailPx);
    float fi = float(i);
    vec3 drift = (uWind * cos(fi * 2.4) + side * sin(fi * 2.4)) * uTime * 1.25 * sqrt(lambda);
    if (w > 0.0) {
      vec3 spot = noiseSpot(vLocal, lambda) + fract(drift / (lambda * ${NOISE_CELLS.toFixed(1)}));
      vec3 g = textureLod(uNoise, spot, log2(detailPx * ${(NOISE_SIZE / NOISE_CELLS).toFixed(1)} / lambda)).yzw * 2.0 - 1.0;
      s += w * a * vec2(dot(g, T), dot(g, B));
    }
    hidden += a * a * (1.0 - w * w) * 0.55;
    lambda *= 0.5;
    a *= ${CHOP.next.toFixed(4)};
  }
  return vec3(s, hidden);
}

/** How high breakers get there, in metres: hardly at all on a pond. */
float surfHeight(Shore s) { return 1.9 * smoothstep(0.12, 0.85, s.open) * s.known; }
/** Where in its course a wave is, in whole waves. It moves toward the shore. wobble is a noise of -1..1
 *  that keeps crests from being copies of the shore. */
float surfPhase(float away, float wobble) { return away / ${SURF.length.toFixed(1)} + uTime / ${SURF.period.toFixed(6)} + 0.55 * wobble; }
/** How far the water has drawn back from its highest line, as metres of depth. */
float ebb(Shore s, float wobble) {
  float high = surfHeight(s);
  if (high <= 0.0) return 0.0;
  // The rush up the sand is quicker than the way back.
  float f = fract(surfPhase(0.0, wobble));
  float back = f < 0.3 ? 1.0 - smoothstep(0.0, 0.3, f) : smoothstep(0.3, 1.0, f);
  return 0.2 * high * back * (1.0 - smoothstep(5.0, 26.0, s.away));
}

/** One breaker: where between its crest, 0, and the next one out, 1; its height in metres; and how far
 *  it has gone from a round swell to a spilling wave, 0..1. */
struct Breaker { float f; float high; float broken; };
Breaker breakerAt(Shore s, float depth, float wobble) {
  float phase = surfPhase(s.away, wobble);
  float n = floor(phase);
  // No two waves are of one height, nor is one along its whole crest.
  float each = fract(sin(mod(n, ${WAVES.toFixed(1)}) * 12.9898) * 43758.5453);
  float along = detail(${fit(90)}).x * 1.6 + (each - 0.5) * 1.2;
  float h = surfHeight(s) * clamp(0.62 + 0.5 * along, 0.12, 1.15) * smoothstep(260.0, 110.0, s.away);
  // Farther out only the highest stretches spill over.
  float broken = smoothstep(1.7 * h, 0.75 * h, depth) * smoothstep(0.12, 0.5, h) * smoothstep(-0.1, 0.35, along + 0.9 - s.away / 110.0);
  // Once it has broken, a wave is no higher than the water it runs through is deep.
  return Breaker(phase - n, min(h, 0.1 + 0.8 * depth) * smoothstep(0.0, 0.25, depth), broken);
}
const float FRONT = 0.15;
/** Height of its surface, 0..1, and in y how fast that grows toward the shore, per wave. */
vec2 profile(Breaker b) {
  float a = 6.2832 * b.f;
  vec2 rounded = vec2(0.5 + 0.5 * cos(a), 3.1416 * sin(a));
  // A long back, and a front that it falls over.
  float back = exp(-4.0 * b.f);
  float u = clamp((b.f - 1.0 + FRONT) / FRONT, 0.0, 1.0);
  vec2 spilling = vec2(mix(back, 1.0, u * u * (3.0 - 2.0 * u)), 4.0 * back - 6.0 * u * (1.0 - u) / FRONT);
  return mix(rounded, spilling, b.broken);
}

/** Metres by which waves lift the water at rel. */
float lift(Shore s, vec3 rel, float depth, float wobble, float strength) {
  float rise = 0.0;
  vec4 bend = detail(${fit(420)});
  float open = strength * smoothstep(0.5, 8.0, depth) * mix(1.0, 0.15, smoothstep(260.0, 110.0, s.away) * s.known);
  for (int i = 0; i < 5; i++) {
    float phase = dot(uSwell[i].xyz, rel) + uSwell[i].w + 4.0 * bend[i & 3];
    float big = clamp(0.75 + 1.4 * bend[(i + 2) & 3], 0.0, 1.8);
    rise += open * STEEP[i] * LONG[i] / 6.2832 * big * (sin(phase) + 0.15 * cos(2.0 * phase));
  }
  Breaker b = breakerAt(s, depth, wobble);
  return 0.6 * rise + b.high * (profile(b).x - 0.3);
}

struct Surf {
  /** Slope as a vector along the ground, and how much of the swell is left. */
  vec3 slope;
  float swell;
  /** White water, 0..1. */
  float foam;
};
/** Breakers at a place with water depth metres deep. */
Surf surf(Shore s, vec3 v, vec3 up, float depth, float wobble, float px) {
  Surf r = Surf(vec3(0.0), 1.0, 0.0);
  float near = smoothstep(260.0, 110.0, s.away) * s.known;
  if (surfHeight(s) <= 0.02 || near <= 0.0) return r;
  Breaker b = breakerAt(s, depth, wobble);
  float foot = footprint(s.dir, v, up, px);
  float seen = smoothstep(4.0, 14.0, ${SURF.length.toFixed(1)} / foot);
  r.slope = s.dir * seen * b.high * profile(b).y / ${SURF.length.toFixed(1)};
  r.swell = 1.0 - 0.85 * near;
  if (b.broken <= 0.0) return r;
  float front = smoothstep(1.0 - FRONT, 1.0, b.f);
  float fresh = exp(-9.0 * b.f) + 0.75 * front;
  float old = 0.55 * exp(-3.4 * b.f);
  float lace = 0.0;
  float fine = smoothstep(5.0, 1.2, px);
  if (fine > 0.0) lace = fine * (0.65 * detail(${fit(5.3)}).x + 0.6 * detail(${fit(1.3)}).x);
  float much = b.broken * max(fresh, old);
  float drawn = smoothstep(0.0, 0.42, much - 0.32 + 0.45 * lace);
  r.foam = mix(b.broken * 0.2, mix(much, drawn, fine), seen);
  return r;
}
`;
