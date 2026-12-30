/** Ambient exploration: drift in orbit, pick somewhere interesting, visit, return. */
import { dirToLatLon, latLonToDir, wrapAngle } from '../core/geo';
import { angleBetween, clamp } from '../core/math';
import type { PoiKind, PointOfInterest } from '../world/atlas/format';
import { ORBIT_RANGE, type CameraState } from './cameraModel';
import type { Navigator } from './navigator';

interface Framing {
  range: [number, number];
  tilt: [number, number];
}

/** Viewing distance and angle that flatter each kind of place. Degrees and metres. */
const FRAMING: Record<PoiKind, Framing> = {
  summit: { range: [16_000, 42_000], tilt: [62, 74] },
  volcano: { range: [18_000, 40_000], tilt: [58, 70] },
  island: { range: [60_000, 150_000], tilt: [40, 60] },
  coast: { range: [20_000, 70_000], tilt: [52, 70] },
  canyon: { range: [9_000, 26_000], tilt: [56, 70] },
  lake: { range: [35_000, 110_000], tilt: [40, 62] },
  delta: { range: [40_000, 130_000], tilt: [25, 52] },
  desert: { range: [7_000, 30_000], tilt: [58, 72] },
  glacier: { range: [16_000, 50_000], tilt: [58, 72] },
  forest: { range: [6_000, 24_000], tilt: [58, 72] },
};

/** A small island is seen from this many times its own size, but from no nearer than CLOSE metres. */
const ISLAND: [number, number] = [2.5, 5];
const CLOSE = 2_500;
/** How far a view over a lake may turn from the way straight across, in radians. */
const ASIDE = 0.9;

const RAD = Math.PI / 180;
const pick = (r: [number, number], t: number) => r[0] + (r[1] - r[0]) * t;

/** Camera placement for a place, varied by a random number source. */
export function frameDestination(poi: PointOfInterest, rnd: () => number): CameraState {
  const { lat, lon } = dirToLatLon(poi.dir);
  const f = FRAMING[poi.kind];
  const turn = rnd() * 2 - 1;
  const tilt = pick(f.tilt, rnd()) * RAD;
  const far = rnd();
  const range = f.range[0] * Math.pow(f.range[1] / f.range[0], far);
  return {
    lat: clamp(lat, -1.5, 1.5), lon, tilt,
    heading: poi.facing === undefined ? turn * Math.PI : wrapAngle(poi.facing + turn * ASIDE),
    range: poi.size === undefined ? range : Math.max(CLOSE, Math.min(range, poi.size * pick(ISLAND, far))),
  };
}

type Phase = 'orbit' | 'outbound' | 'linger' | 'return';

export class Discovery {
  active = false;
  private phase: Phase = 'orbit';
  private clock = 0;
  private hold = 0;
  private drift = 1;
  private stops = 0;
  private readonly recent: PointOfInterest[] = [];

  constructor(
    private readonly nav: Navigator, private readonly pois: PointOfInterest[],
    private readonly rnd: () => number, private readonly onDepart: (to: CameraState) => void,
  ) {}

  start(): void {
    this.active = true;
    this.stops = 0;
    this.clock = 0;
    if (this.nav.state.range > 5e6) this.enter('orbit', 7);
    else this.depart();
  }

  stop(): void {
    this.active = false;
  }

  private enter(phase: Phase, hold = 0): void {
    this.phase = phase;
    this.clock = 0;
    this.hold = hold;
    this.drift = this.rnd() < 0.5 ? -1 : 1;
  }

  /** Prefers high-scoring places, avoiding recent ones and huge detours mid-tour. */
  next(): PointOfInterest {
    const here = this.nav.state;
    const eye = latLonToDir(here.lat, here.lon);
    let best = this.pois[0];
    let bestScore = -Infinity;
    for (const p of this.pois) {
      if (this.recent.includes(p)) continue;
      const far = angleBetween(eye, p.dir);
      const sameKind = this.recent.length && this.recent[this.recent.length - 1].kind === p.kind ? 0.5 : 0;
      const s = 0.5 * p.score + this.rnd() * 1.1 - 0.22 * far - sameKind;
      if (s > bestScore) {
        bestScore = s;
        best = p;
      }
    }
    this.recent.push(best);
    if (this.recent.length > Math.min(24, this.pois.length / 2)) this.recent.shift();
    return best;
  }

  private depart(): void {
    const to = frameDestination(this.next(), this.rnd);
    this.onDepart(to);
    this.nav.flyTo(to, 0.62);
    this.stops++;
    this.enter('outbound');
  }

  update(dt: number): void {
    if (!this.active) return;
    this.clock += dt;
    // Ease drifting in and out so motion never starts or stops abruptly.
    const ease = Math.min(1, this.clock / 3) * Math.min(1, Math.max(0, (this.hold - this.clock) / 2.5));
    switch (this.phase) {
      case 'orbit':
        this.nav.nudge(0, 0, 0, 0.022 * dt * ease);
        if (this.clock > this.hold) this.depart();
        break;
      case 'outbound':
        if (!this.nav.flight) this.enter('linger', 20 + this.rnd() * 14);
        break;
      case 'linger':
        this.nav.nudge(this.drift * 0.034 * dt * ease, -0.008 * dt * ease, 0, 0);
        if (this.clock > this.hold) {
          if (this.stops >= 3) {
            this.stops = 0;
            const s = this.nav.state;
            this.nav.flyTo({ lat: s.lat * 0.5, lon: s.lon, heading: 0, tilt: 0, range: ORBIT_RANGE }, 0.7);
            this.enter('return');
          } else this.depart();
        }
        break;
      case 'return':
        if (!this.nav.flight) this.enter('orbit', 14);
        break;
    }
  }
}
