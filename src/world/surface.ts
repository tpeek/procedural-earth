/** Turns terrain samples into what the ground looks like: climate → biome → colour.
 *  `texelsWasm.ts` repeats this arithmetic for whole tiles; change the two together. */
import { pow, sin } from '../core/exact';
import { lerp, saturate, smoothstep } from '../core/math';
import { humidityIndex } from './atlas/climate';
import type { TerrainSample } from './terrain';

export const LAPSE = 0.0062;

export type RGB = readonly [number, number, number];
const lin = (r: number, g: number, b: number): RGB => {
  const f = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
  };
  return [f(r), f(g), f(b)];
};

// Reference values are eyeballed from surface-reflectance satellite mosaics.
export const COLORS = {
  rainforest: lin(46, 66, 34),
  rainforestLight: lin(64, 84, 44),
  broadleaf: lin(66, 80, 46),
  broadleafDry: lin(92, 97, 60),
  boreal: lin(58, 68, 50),
  borealDark: lin(46, 56, 43),
  grass: lin(112, 116, 74),
  savanna: lin(134, 124, 76),
  steppe: lin(164, 146, 104),
  sand: lin(204, 178, 138),
  sandPale: lin(216, 198, 164),
  sandRed: lin(188, 144, 104),
  gravel: lin(146, 120, 94),
  gravelDark: lin(104, 88, 74),
  tundra: lin(118, 110, 82),
  tundraDark: lin(88, 84, 66),
  rock: lin(122, 111, 97),
  rockDark: lin(86, 79, 70),
  rockWarm: lin(150, 116, 88),
  lava: lin(48, 45, 44),
  beach: lin(216, 200, 164),
  snow: lin(240, 244, 248),
  ice: lin(212, 228, 240),
  mud: lin(120, 104, 76),
  wetland: lin(62, 74, 40),
  river: lin(74, 82, 70),
  seabed: lin(196, 186, 150),
  salt: lin(224, 218, 206),
  playa: lin(178, 160, 134),
  crust: lin(240, 237, 230),
} as const;
const C = COLORS;

/** Colour in linear RGB plus the two scalars the terrain shader needs. */
export interface SurfaceSample {
  r: number;
  g: number;
  b: number;
  /** Detail texture family on a continuum: 0 canopy, ¼ grass, ½ soil or sand, ¾ rock, 1 snow. */
  texture: number;
  /** Water clarity, 0 silty … 1 tropical blue. */
  clarity: number;
  frozenSea: boolean;
}

export const surfaceOut: SurfaceSample = { r: 0, g: 0, b: 0, texture: 0, clarity: 0, frozenSea: false };

/** The colour being mixed, and its texture family. A typed array, because a module-level
 *  number would be allocated anew on every change. */
const mix = new Float64Array(4);
function blend(c: RGB, tex: number, t: number): void {
  if (!(t > 0)) return;
  if (t > 1) t = 1;
  mix[0] += (c[0] - mix[0]) * t;
  mix[1] += (c[1] - mix[1]) * t;
  mix[2] += (c[2] - mix[2]) * t;
  mix[3] += (tex - mix[3]) * t;
}
function start(c: RGB, tex: number): void {
  mix[0] = c[0];
  mix[1] = c[1];
  mix[2] = c[2];
  mix[3] = tex;
}

/** Permanent sea ice where the surface ocean is cold enough; ragged at the margin. */
export function isSeaIce(s: TerrainSample): boolean {
  return s.temperature + 3.2 * s.varMid + 2.4 * s.varHigh + 1.5 * s.varLow < -11.5;
}

/** What the stages below share about the sample at hand. */
const f = new Float64Array(14);
const H = 0, T = 1, JITTER = 2, VALE = 3, HUM = 4, WARM = 5, COLD = 6, SUMMER = 7, TREES = 8, ARID = 9, SLOPE = 10, LOW = 11, MID = 12, HIGH = 13;

/** Smoothsteps that depend on sample spacing alone, kept from one sample to the next. */
const at = { spacing: 0, salt: 0, hidden: 0, band: 0, strand: 0, bed: 0 };
export function prepare(spacing: number): Readonly<typeof at> {
  at.spacing = spacing;
  at.salt = smoothstep(9000, 1500, spacing);
  at.hidden = 0.3 * smoothstep(60, 6000, spacing);
  at.band = smoothstep(400, 60, spacing);
  at.strand = smoothstep(500, 90, spacing);
  at.bed = smoothstep(2500, 250, spacing);
  return at;
}

/** Colours one sample. The work is split into stages because browsers stop inlining small
 *  helpers in very long functions, and this one runs for every texel.
 *  @param slope rise over run at this sample spacing
 *  @param spacing metres between samples; slopes finer than this are unresolved */
export function shadeSurface(s: TerrainSample, slope: number, spacing: number): SurfaceSample {
  const o = surfaceOut;
  if (at.spacing !== spacing) prepare(spacing);
  f[SLOPE] = slope;
  f[LOW] = s.varLow;
  f[MID] = s.varMid;
  f[HIGH] = s.varHigh;
  climate(s);
  o.frozenSea = false;
  o.clarity = saturate(smoothstep(8, 26, s.temperature) * (0.72 + 0.5 * s.varLow) + 0.12 - 0.5 * s.riparian);
  // Inland water carries silt; rivers most of all.
  if (s.waterLevel > 0.5) o.clarity *= 0.6 - 0.45 * s.riparian;
  // White water is stored as clarity below zero.
  if (s.wet) o.clarity -= s.strand * (1 + o.clarity);
  if (s.wet && isSeaIce(s) && s.waterLevel < 1) {
    o.frozenSea = true;
    start(C.snow, 1);
    blend(C.ice, 0.95, smoothstep(0, 0.6, f[JITTER]) * 0.8);
  } else {
    bareGround(s);
    grassland();
    woodland();
    wetland(s);
    saltFlat(s);
    stone(s);
    shore(s);
    bars(s);
    ice(s);
    if (s.wet) waterBed(s);
  }
  o.r = mix[0];
  o.g = mix[1];
  o.b = mix[2];
  o.texture = mix[3];
  return o;
}

function climate(s: TerrainSample): void {
  const h = Math.max(0, s.surface);
  const t = s.temperature - LAPSE * h;
  // Runoff gathers along gully floors: greener where dry, stonier on the spurs between.
  const vale = Math.max(-1, Math.min(1, s.vale));
  const oasis = s.riparian * smoothstep(3, 14, t);
  f[H] = h;
  f[T] = t;
  f[JITTER] = 0.55 * f[MID] + 0.45 * f[HIGH];
  f[VALE] = vale;
  f[HUM] = saturate(humidityIndex(s.precipitation, t) + 0.09 * f[MID] + 0.05 * f[HIGH] + 0.06 * f[LOW] + 0.42 * oasis + 0.07 * vale);
  f[WARM] = smoothstep(9, 21, t);
  f[COLD] = smoothstep(7, 0, t);
  // Trees and tundra answer to summer warmth. Mean temperature hides that: near the
  // equator there is no summer, so the treeline sits where the mean is far milder.
  f[SUMMER] = t - 8 * smoothstep(6, 24, s.temperature);
}

/** Bare ground first; life grows over it. */
function bareGround(s: TerrainSample): void {
  const low = f[LOW];
  const mid = f[MID];
  const high = f[HIGH];
  const vale = f[VALE];
  const redness = 0.8 * smoothstep(-0.2, 0.7, low + 0.12 * mid);
  const stony = smoothstep(-0.5, 0.7, 0.3 * mid + 0.8 * s.mountain - 0.3 * low - 0.8 * vale);
  start(C.sand, 0.5);
  mix[0] = lerp(C.sand[0], C.sandRed[0], redness);
  mix[1] = lerp(C.sand[1], C.sandRed[1], redness);
  mix[2] = lerp(C.sand[2], C.sandRed[2], redness);
  blend(C.gravel, 0.6, stony * 0.55 * (1 - s.dunes));
  blend(C.gravelDark, 0.68, smoothstep(0.05, 0.9, 0.35 * mid + 0.5 * high - 0.8 * vale) * 0.55 * (1 - s.dunes));
  if (s.dunes > 0) blend(C.sandPale, 0.5, s.dunes * smoothstep(0.3, -0.3, high) * 0.45);
  if (mid < -0.45 && f[HUM] < 0.25) blend(C.salt, 0.52, smoothstep(-0.45, -0.8, mid) * smoothstep(0.12, 0.02, f[SLOPE]) * smoothstep(0.25, 0.1, f[HUM]) * at.salt * smoothstep(-0.1, -0.5, low) * 0.5);
}

function grassland(): void {
  const hum = f[HUM];
  if (hum + Math.max(0, 0.08 * f[JITTER]) <= 0.1) return;
  blend(C.steppe, 0.4, smoothstep(0.1, 0.24, hum));
  const grassy = smoothstep(0.2, 0.42, hum) * 0.9;
  blend(C.grass, 0.28, grassy);
  blend(C.savanna, 0.28, grassy * f[WARM]);
  blend(C.grass, 0.25, smoothstep(0.36, 0.56, hum + 0.08 * f[JITTER]));
}

/** Woodland thickens in patches before closing into forest. Then the cold, treeless ground. */
function woodland(): void {
  const hum = f[HUM];
  const high = f[HIGH];
  const warm = f[WARM];
  const cold = f[COLD];
  const patch = 0.2 * f[MID] + 0.22 * high;
  let trees = smoothstep(0.44, 0.7, hum + patch);
  if (trees > 0) trees = trees * smoothstep(-5.5, 1.5, f[SUMMER] + 2.2 * high + 1.5 * f[VALE]) * smoothstep(0.95, 0.6, f[SLOPE]);
  f[TREES] = trees;
  if (trees > 0) {
    blend(C.broadleafDry, 0.08, trees * 0.75);
    blend(C.boreal, 0.08, trees * 0.75 * cold);
    const dense = smoothstep(0.58, 0.88, hum + 0.8 * patch) * trees;
    if (dense > 0) {
      const vary = saturate(0.5 + 0.8 * high + 0.4 * f[MID]);
      blend(C.broadleaf, 0.02, dense * (1 - cold));
      blend(C.borealDark, 0.02, dense * cold);
      blend(C.boreal, 0.02, dense * cold * vary * 0.6);
      blend(C.rainforest, 0, dense * warm);
      blend(C.rainforestLight, 0, dense * warm * vary * 0.5);
    }
  }
  const tundra = smoothstep(1.5, -5, f[SUMMER]);
  if (tundra > 0) {
    blend(C.tundra, 0.35, tundra * 0.9 * (1 - 0.6 * trees));
    blend(C.tundraDark, 0.4, tundra * smoothstep(-0.2, 0.5, f[JITTER]) * 0.6);
  }
}

/** Wet lowlands beside rivers and lakes. */
function wetland(s: TerrainSample): void {
  if (!(s.riparian > 0)) return;
  const flat = smoothstep(0.05, 0.008, f[SLOPE]);
  blend(C.wetland, 0.15, s.riparian * flat * smoothstep(0.35, 0.65, f[HUM]) * smoothstep(0, 8, f[T]) * 0.65);
}

/** Where a lake has dried: pale clay at the rim, then a crust of salt that closes toward the
 *  lowest ground. */
function saltFlat(s: TerrainSample): void {
  if (!(s.salt > 0)) return;
  blend(C.playa, 0.5, s.salt * 1.6);
  blend(C.crust, 0.97, smoothstep(0.35, 0.8, s.salt + 0.22 * f[MID] + 0.16 * f[HIGH]) * s.salt * 0.96);
}

/** Rock breaks through where slopes are steep. Coarse samples cannot see steep slopes, so
 *  the threshold widens to the fraction expected inside the footprint. */
function stone(s: TerrainSample): void {
  const hum = f[HUM];
  const jitter = f[JITTER];
  const hidden = at.hidden * saturate(s.mountain * 1.3);
  const seen = f[SLOPE] + hidden * (0.75 + 0.5 * jitter);
  const hold = 0.42 * hum * smoothstep(-4, 4, f[SUMMER]);
  const rock = smoothstep(0.5 + hold, 0.85 + hold, seen + 0.42 * f[HIGH] + 0.08 * f[MID]);
  const alpine = smoothstep(2, -3, f[T]) * smoothstep(0.15, 0.5, s.mountain);
  const aridRock = smoothstep(0.35, 0.1, hum);
  const rockAmount = Math.max(rock, alpine * 0.7);
  f[ARID] = aridRock;
  if (rockAmount > 0) {
    blend(C.rock, 0.78, rockAmount);
    blend(C.rockWarm, 0.76, rockAmount * aridRock * 0.85);
    blend(C.rockDark, 0.8, rockAmount * smoothstep(-0.1, 0.6, jitter) * 0.55);
    if (aridRock > 0 && rockAmount > 0.05 && at.spacing < 400) {
      // Sedimentary bedding shows as level bands on arid faces.
      const band = sin(f[H] * 0.105 + 2.2 * f[LOW]) * 0.6 + sin(f[H] * 0.29 + 1.3) * 0.4;
      const k = 1 + 0.17 * band * rockAmount * aridRock * at.band;
      mix[0] *= k;
      mix[1] *= k * (1 - 0.02 * band);
      mix[2] *= k * (1 - 0.05 * band);
    }
  }
  if (s.lava > 0) blend(C.lava, 0.72, s.lava * (0.55 + 0.45 * smoothstep(-0.2, 0.3, jitter)) * smoothstep(0.95, 0.45, hum) * 0.85);
}

/** Beaches exist only where the sampling can resolve them. */
function shore(s: TerrainSample): void {
  if (at.spacing >= 500 || s.wet) return;
  const above = s.height - s.waterLevel;
  // Grass and mangroves hold the low land that rivers build.
  const sandy = s.waterLevel <= 0.01 ? 1 - 0.85 * s.riparian : 1;
  const near = smoothstep(9 * sandy, 2.5 * sandy, above + 3 * sandy * f[HIGH]);
  if (near <= 0) return;
  const strand = near * smoothstep(0.32, 0.1, f[SLOPE]) * at.strand;
  if (s.waterLevel <= 0.01) blend(C.beach, 0.5, strand * smoothstep(-4, 4, f[T]));
  else blend(C.mud, 0.5, strand * 0.35 * (1 - s.salt) * (1 - s.riparian));
}

/** What rivers leave on the inside of bends and between their channels: gravel in cold country,
 *  sand in warm. */
function bars(s: TerrainSample): void {
  if (!(s.strand > 0) || s.wet) return;
  const cover = s.strand * (0.8 + 0.4 * f[JITTER]);
  blend(C.gravel, 0.6, cover);
  blend(C.beach, 0.5, cover * (0.25 + 0.4 * f[WARM]));
}

function ice(s: TerrainSample): void {
  const slope = f[SLOPE];
  const firn = f[T] + 2.6 * f[MID] + 2.2 * f[HIGH] + 9 * Math.max(0, slope - 0.55);
  // Colder than this on every count, or there is no snow at all.
  if (firn < -3.5) {
    const snow = smoothstep(-7, -10.5, firn + 2.2 * f[ARID]);
    const dust = smoothstep(-3.5, -9, firn) * 0.42;
    blend(C.snow, 1, Math.max(snow, dust) * smoothstep(1.25, 0.75, slope));
    blend(C.ice, 0.96, snow * smoothstep(0.1, 0.5, -f[MID]) * 0.5);
  }
  if (s.riverCover > 0) blend(C.river, 0.3, s.riverCover * smoothstep(-6, -2, f[T]) * 0.92);
}

/** A coarse sample blends with dry neighbours, and a pale bed there would ring every coast
 *  in white. The land's own colour stands in until beds resolve. */
function waterBed(s: TerrainSample): void {
  blend(C.seabed, 0.5, at.bed);
  mix[3] = 0.5;
  if (at.spacing < 2500) blend(C.mud, 0.5, smoothstep(0.1, 0.5, f[MID]) * 0.5 + (s.waterLevel > 0.01 ? 0.5 : 0));
  // Brine lies on salt.
  if (s.salt > 0) blend(C.crust, 0.5, s.salt * at.bed * 0.7);
}

export function biomeName(s: TerrainSample): string {
  const h = Math.max(0, s.surface);
  const t = s.temperature - LAPSE * h;
  if (s.wet) {
    if (s.waterLevel > 0.01) return s.riparian > 0.9 && s.waterLevel - s.height < 40 ? 'River' : s.salt > 0.5 ? 'Salt lake' : 'Lake';
    if (isSeaIce(s)) return 'Sea ice';
    const d = -s.height;
    if (d < 40) return s.temperature > 21 ? 'Tropical shallows' : 'Coastal shallows';
    if (d < 260) return 'Continental shelf';
    return d > 6200 ? 'Ocean trench' : 'Open ocean';
  }
  const hum = humidityIndex(s.precipitation, t);
  if (t < -7) return s.mountain > 0.35 ? 'Glaciated peaks' : 'Ice sheet';
  if (s.lava > 0.5) return 'Volcanic slopes';
  if (s.mountain > 0.4 && t < 1) return 'Alpine';
  if (t < 0) return 'Tundra';
  if (s.salt > 0.4) return 'Salt flat';
  if (s.dunes > 0.4) return 'Sand sea';
  if (hum < 0.13) return s.riparian > 0.5 ? 'River oasis' : 'Desert';
  if (hum < 0.26) return t > 18 ? 'Semi-desert' : 'Cold steppe';
  if (s.riparian > 0.75 && hum > 0.55) return 'Wetland';
  if (hum < 0.52) return t > 18 ? 'Savanna' : 'Grassland';
  if (t < 6) return 'Boreal forest';
  if (t < 19) return hum > 0.8 ? 'Temperate rainforest' : 'Temperate forest';
  return hum > 0.72 ? 'Tropical rainforest' : 'Dry tropical forest';
}
