/** Shareable links: the whole view lives in the URL fragment, never on a server. */
import type { CameraState } from '../nav/cameraModel';

export interface SharedView {
  seed: string;
  camera: CameraState | null;
  hours: number | null;
}

const DEG = 180 / Math.PI;

export function encodeView(seed: string, c: CameraState, hours: number): string {
  // Enough digits that rounding moves the view by less than a pixel at any range.
  const digits = Math.min(7, Math.max(2, Math.ceil(8 - Math.log10(c.range))));
  const p = new URLSearchParams();
  p.set('seed', seed);
  p.set('at', `${(c.lat * DEG).toFixed(digits)},${(c.lon * DEG).toFixed(digits)}`);
  p.set('range', c.range < 1000 ? c.range.toFixed(1) : String(Math.round(c.range)));
  if (Math.abs(c.heading) > 0.002) p.set('heading', (c.heading * DEG).toFixed(1));
  if (c.tilt > 0.002) p.set('tilt', (c.tilt * DEG).toFixed(1));
  p.set('hour', hours.toFixed(2));
  return `#${p.toString().replace(/%2C/g, ',')}`;
}

const num = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function decodeView(hash: string): SharedView | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const seed = p.get('seed');
  if (!seed) return null;
  const [la, lo] = (p.get('at') ?? '').split(',');
  const lat = num(la);
  const lon = num(lo);
  const range = num(p.get('range'));
  const camera =
    lat !== null && lon !== null && range !== null && range > 0 && Math.abs(lat) <= 90
      ? { lat: lat / DEG, lon: lon / DEG, range, heading: (num(p.get('heading')) ?? 0) / DEG, tilt: (num(p.get('tilt')) ?? 0) / DEG }
      : null;
  const h = num(p.get('hour'));
  return { seed: seed.slice(0, 64), camera, hours: h !== null && h >= 0 && h < 24.001 ? h % 24 : null };
}
