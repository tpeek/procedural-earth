/** Seeded 3D gradient noise with analytic derivatives.
 *
 *  Results come back through module-level registers (`N`) instead of objects:
 *  a terrain tile evaluates noise around half a million times and must not allocate.
 *  Lattice points are hashed rather than looked up in a permutation table, so the
 *  field has no short period even at metre-scale frequencies. */

export const N = { v: 0, x: 0, y: 0, z: 0 };

const GX = new Float64Array(16);
const GY = new Float64Array(16);
const GZ = new Float64Array(16);
{
  const g = [
    [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
    [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
    [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
    [1, 1, 0], [-1, 1, 0], [0, -1, 1], [0, -1, -1],
  ];
  g.forEach(([x, y, z], i) => {
    GX[i] = x;
    GY[i] = y;
    GZ[i] = z;
  });
}

const HX = 0x27d4eb2d;
const HY = 0x165667b1;
const HZ = 0x1b873593;

function hash3(x: number, y: number, z: number): number {
  let h = x ^ y ^ z;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return h ^ (h >>> 15);
}

/** Gradient noise in roughly [-1, 1]; gradient written to N.x/y/z. */
export function gnoise(x: number, y: number, z: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  const px = x - fx;
  const py = y - fy;
  const pz = z - fz;
  const x0 = Math.imul(fx, HX) ^ seed;
  const x1 = Math.imul(fx + 1, HX) ^ seed;
  const y0 = Math.imul(fy, HY);
  const y1 = Math.imul(fy + 1, HY);
  const z0 = Math.imul(fz, HZ);
  const z1 = Math.imul(fz + 1, HZ);

  const a = hash3(x0, y0, z0) & 15;
  const b = hash3(x1, y0, z0) & 15;
  const c = hash3(x0, y1, z0) & 15;
  const d = hash3(x1, y1, z0) & 15;
  const e = hash3(x0, y0, z1) & 15;
  const f = hash3(x1, y0, z1) & 15;
  const g = hash3(x0, y1, z1) & 15;
  const h = hash3(x1, y1, z1) & 15;

  const qx = px - 1;
  const qy = py - 1;
  const qz = pz - 1;
  const va = GX[a] * px + GY[a] * py + GZ[a] * pz;
  const vb = GX[b] * qx + GY[b] * py + GZ[b] * pz;
  const vc = GX[c] * px + GY[c] * qy + GZ[c] * pz;
  const vd = GX[d] * qx + GY[d] * qy + GZ[d] * pz;
  const ve = GX[e] * px + GY[e] * py + GZ[e] * qz;
  const vf = GX[f] * qx + GY[f] * py + GZ[f] * qz;
  const vg = GX[g] * px + GY[g] * qy + GZ[g] * qz;
  const vh = GX[h] * qx + GY[h] * qy + GZ[h] * qz;

  const ux = px * px * px * (px * (px * 6 - 15) + 10);
  const uy = py * py * py * (py * (py * 6 - 15) + 10);
  const uz = pz * pz * pz * (pz * (pz * 6 - 15) + 10);
  const dx = 30 * px * px * (px * (px - 2) + 1);
  const dy = 30 * py * py * (py * (py - 2) + 1);
  const dz = 30 * pz * pz * (pz * (pz - 2) + 1);

  const wx0 = 1 - ux;
  const wy0 = 1 - uy;
  const wz0 = 1 - uz;
  const w00 = wy0 * wz0;
  const w10 = uy * wz0;
  const w01 = wy0 * uz;
  const w11 = uy * uz;

  const l00 = va + ux * (vb - va);
  const l10 = vc + ux * (vd - vc);
  const l01 = ve + ux * (vf - ve);
  const l11 = vg + ux * (vh - vg);

  N.x =
    dx * ((vb - va) * w00 + (vd - vc) * w10 + (vf - ve) * w01 + (vh - vg) * w11) +
    w00 * (GX[a] * wx0 + GX[b] * ux) + w10 * (GX[c] * wx0 + GX[d] * ux) +
    w01 * (GX[e] * wx0 + GX[f] * ux) + w11 * (GX[g] * wx0 + GX[h] * ux);
  N.y =
    dy * ((l10 - l00) * wz0 + (l11 - l01) * uz) +
    w00 * (GY[a] * wx0 + GY[b] * ux) + w10 * (GY[c] * wx0 + GY[d] * ux) +
    w01 * (GY[e] * wx0 + GY[f] * ux) + w11 * (GY[g] * wx0 + GY[h] * ux);
  N.z =
    dz * ((l01 - l00) * wy0 + (l11 - l10) * uy) +
    w00 * (GZ[a] * wx0 + GZ[b] * ux) + w10 * (GZ[c] * wx0 + GZ[d] * ux) +
    w01 * (GZ[e] * wx0 + GZ[f] * ux) + w11 * (GZ[g] * wx0 + GZ[h] * ux);
  N.v = l00 * w00 + l10 * w10 + l01 * w01 + l11 * w11;
  return N.v;
}

/** Result of `stripes`: cosine and sine of the local phase. */
export const STRIPE = { c: 0, s: 0 };

/** sin(2πt) to ~0.1 %, several times faster than Math.sin. */
function sinTurn(t: number): number {
  t -= Math.floor(t + 0.5);
  const y = 8 * t - 16 * t * Math.abs(t);
  return 0.225 * (y * Math.abs(y) - y) + y;
}

/** Oriented stripe noise. Stripes vary along unit vector `s`, so choosing `s` across
 *  the slope makes them run downhill. Phases are blended between lattice corners.
 *  Corner phases are 0 or ½ turn only, which keeps the pattern identical when `s`
 *  flips sign across a ridge crest. `F` is the number of stripes across a lattice cell. */
export function stripes(x: number, y: number, z: number, sx: number, sy: number, sz: number, F: number, seed: number): void {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  const px = x - fx;
  const py = y - fy;
  const pz = z - fz;
  const ux = px * px * (3 - 2 * px);
  const uy = py * py * (3 - 2 * py);
  const uz = pz * pz * (3 - 2 * pz);
  // Corner phases differ by fixed steps per axis, so eight sines reduce to four
  // complex factors multiplied together.
  const p0 = (px * sx + py * sy + pz * sz) * F;
  const c0 = sinTurn(p0 + 0.25);
  const s0 = sinTurn(p0);
  const cxr = sinTurn(sx * F + 0.25);
  const cxi = -sinTurn(sx * F);
  const cyr = sinTurn(sy * F + 0.25);
  const cyi = -sinTurn(sy * F);
  const czr = sinTurn(sz * F + 0.25);
  const czi = -sinTurn(sz * F);
  let c = 0;
  let s = 0;
  for (let l = 0; l < 2; l++) {
    const zr = l ? c0 * czr - s0 * czi : c0;
    const zi = l ? c0 * czi + s0 * czr : s0;
    const wz = l ? uz : 1 - uz;
    const hz = Math.imul(fz + l, 0x1b873593) ^ seed;
    for (let j = 0; j < 2; j++) {
      const yr = j ? zr * cyr - zi * cyi : zr;
      const yi = j ? zr * cyi + zi * cyr : zi;
      const wy = wz * (j ? uy : 1 - uy);
      const hy = Math.imul(fy + j, 0x165667b1) ^ hz;
      for (let i = 0; i < 2; i++) {
        let h = Math.imul(fx + i, 0x27d4eb2d) ^ hy;
        h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
        h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
        const w = wy * (i ? ux : 1 - ux) * (h & 256 ? -1 : 1);
        c += w * (i ? yr * cxr - yi * cxi : yr);
        s += w * (i ? yr * cxi + yi * cxr : yi);
      }
    }
  }
  // Where corner phases disagree the sum shrinks; restore most of the contrast.
  const m = 1 / (0.45 + 0.55 * Math.sqrt(c * c + s * s));
  STRIPE.c = c * m;
  STRIPE.s = s * m;
}

/** Fixed rotation applied between octaves to break up lattice alignment. */
export const ROT = [0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64] as const;

/** Plain fractal sum. Returns the value only; about [-1, 1] after normalisation. */
export function fbm(
  x: number, y: number, z: number, freq: number, octaves: number, gain: number, seed: number,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  x *= freq;
  y *= freq;
  z *= freq;
  for (let i = 0; i < octaves; i++) {
    sum += amp * gnoise(x, y, z, (seed + i * 1013) | 0);
    norm += amp;
    amp *= gain;
    const rx = ROT[0] * x + ROT[1] * y + ROT[2] * z;
    const ry = ROT[3] * x + ROT[4] * y + ROT[5] * z;
    const rz = ROT[6] * x + ROT[7] * y + ROT[8] * z;
    x = rx * 2.03;
    y = ry * 2.03;
    z = rz * 2.03;
  }
  return sum / norm;
}

/** Ridged fractal sum in [0, 1], sharp crests at 1. */
export function ridged(
  x: number, y: number, z: number, freq: number, octaves: number, gain: number, seed: number,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let weight = 1;
  x *= freq;
  y *= freq;
  z *= freq;
  for (let i = 0; i < octaves; i++) {
    let r = 1 - Math.abs(gnoise(x, y, z, (seed + i * 2027) | 0)) * 1.6;
    if (r < 0) r = 0;
    r *= r;
    sum += amp * r * weight;
    norm += amp;
    weight = Math.min(1, r * 1.8);
    amp *= gain;
    const rx = ROT[0] * x + ROT[1] * y + ROT[2] * z;
    const ry = ROT[3] * x + ROT[4] * y + ROT[5] * z;
    const rz = ROT[6] * x + ROT[7] * y + ROT[8] * z;
    x = rx * 2.03;
    y = ry * 2.03;
    z = rz * 2.03;
  }
  return sum / norm;
}

/** Displaces a point by three decorrelated fractal fields. */
export function warp3(
  p: ArrayLike<number>, freq: number, octaves: number, amp: number, seed: number, out: number[],
): void {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  out[0] = x + amp * fbm(x, y, z, freq, octaves, 0.5, seed);
  out[1] = y + amp * fbm(x + 17.3, y - 9.1, z + 4.7, freq, octaves, 0.5, seed ^ 0x51f3);
  out[2] = z + amp * fbm(x - 6.4, y + 23.9, z - 13.2, freq, octaves, 0.5, seed ^ 0x2ac7);
}
