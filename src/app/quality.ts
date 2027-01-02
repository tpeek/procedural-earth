/** Quality presets and the governor that trades resolution for frame time. */
import type { CloudSettings } from '../render/clouds/volume';
import type { CoverSettings } from '../render/cover/plots';
import type { ShadowSettings } from '../render/shadows';
import type { PlantSettings, TreeSettings } from '../render/trees/forest';

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  label: string;
  /** Tile texture and mesh resolution. */
  texels: number;
  quads: number;
  /** Tiles refine when one texel would span more than this many CSS pixels. */
  texelPixels: number;
  /** Tiles kept loaded. The view keeps what it needs even beyond this, but then no room is left
   *  to load the end of a flight early. Low needs many because its tiles are small, at about a
   *  third of the memory of the others. */
  cacheSize: number;
  maxPixelRatio: number;
  msaa: number;
  airSteps: number;
  cloudMap: number;
  anisotropy: number;
  trees: TreeSettings;
  /** Shrubs, ferns and rocks. */
  undergrowth: PlantSettings;
  shadows: ShadowSettings;
  cover: CoverSettings;
  clouds: CloudSettings;
  /** Raindrops around the camera. */
  drops: number;
  /** Steps along a ray that water reflects, or 0 where it mirrors nothing but an even sky. */
  mirror: number;
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  low: { label: 'Low', texels: 64, quads: 32, texelPixels: 3.2, cacheSize: 720, maxPixelRatio: 1, msaa: 0, airSteps: 5, cloudMap: 512, anisotropy: 2, trees: { reach: 0.5, near: 30, portrait: 64, shade: 512 }, shadows: { texels: 256, maps: 8 }, undergrowth: { reach: 0.45, near: 12, portrait: 48 }, cover: { range: 32, blades: 70, stones: 5, flowers: 8 }, clouds: { coarse: 3, steps: 60, light: 3, veil: 3 }, drops: 2500, mirror: 0 },
  medium: { label: 'Medium', texels: 128, quads: 32, texelPixels: 2.7, cacheSize: 380, maxPixelRatio: 1.25, msaa: 4, airSteps: 6, cloudMap: 1024, anisotropy: 4, trees: { reach: 0.8, near: 60, portrait: 128, shade: 1024 }, shadows: { texels: 512, maps: 8 }, undergrowth: { reach: 0.7, near: 20, portrait: 64 }, cover: { range: 55, blades: 130, stones: 9, flowers: 14 }, clouds: { coarse: 2, steps: 64, light: 4, veil: 4 }, drops: 5000, mirror: 6 },
  high: { label: 'High', texels: 128, quads: 32, texelPixels: 2, cacheSize: 560, maxPixelRatio: 1.5, msaa: 4, airSteps: 8, cloudMap: 1024, anisotropy: 4, trees: { reach: 1, near: 90, portrait: 128, shade: 1024 }, shadows: { texels: 512, maps: 9 }, undergrowth: { reach: 0.85, near: 30, portrait: 96 }, cover: { range: 80, blades: 220, stones: 14, flowers: 22 }, clouds: { coarse: 2, steps: 90, light: 4, veil: 6 }, drops: 8000, mirror: 8 },
  ultra: { label: 'Ultra', texels: 128, quads: 64, texelPixels: 1.4, cacheSize: 900, maxPixelRatio: 2, msaa: 4, airSteps: 10, cloudMap: 2048, anisotropy: 8, trees: { reach: 1, near: 130, portrait: 128, shade: 2048 }, shadows: { texels: 1024, maps: 9 }, undergrowth: { reach: 1, near: 45, portrait: 96 }, cover: { range: 110, blades: 300, stones: 20, flowers: 28 }, clouds: { coarse: 2, steps: 120, light: 5, veil: 9 }, drops: 12000, mirror: 14 },
};

export function suggestQuality(): QualityLevel {
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
  if (phone || cores <= 2 || memory <= 2) return 'low';
  if (cores <= 4 || memory <= 4) return 'medium';
  return 'high';
}

/** Samples per pixel for smooth edges. On a dense screen a step along an edge is so small that
 *  two look like four, and cost a sixth less per frame. One is too few even there. */
export function samplesFor(msaa: number, density: number): number {
  return density >= 1.5 ? Math.min(msaa, 2) : msaa;
}

/** Splitting distance in tile widths that yields the requested texel size on screen. */
export function splitFactorFor(texels: number, texelPixels: number, viewportHeight: number, tanHalfFov: number): number {
  return Math.min(9, Math.max(1.6, viewportHeight / (2 * tanHalfFov * texels * texelPixels)));
}

const SMOOTH = 1000 / 60;

/** Watches frame time and lowers render scale, then detail, when it runs long. */
export class FrameGovernor {
  /** Multiplies pixel ratio, 0.55..1. */
  renderScale = 1;
  /** Multiplies split distance, 0.65..1. */
  detailScale = 1;
  enabled = true;
  /** Smoothed milliseconds between frames. */
  frameMs = SMOOTH;
  /** Frame time to aim for. Some browsers never go faster than 30 frames a second, as
   *  Safari does in Low Power Mode, and no drop in quality would change that. */
  private target = SMOOTH;
  private slow = 0;
  private fast = 0;
  /** Highest scale worth trying, after a higher one proved too slow. */
  private ceiling = 1;
  private hold = 0;
  private patience = 900;
  private sinceRaise = Infinity;
  private readonly idle: number[] = [];
  /** While testing whether low resolution helps at all: frames left, and the time to beat. */
  private trial = 0;
  private trialMs = 0;
  private trialWait = 0;
  private trialGap = 1800;

  /** Learns the display's own pace from frames in which nothing was drawn. */
  observeIdle(ms: number): void {
    if (ms <= 0 || ms > 250) return;
    this.idle.push(ms);
    if (this.idle.length > 90) this.idle.shift();
    if (this.idle.length < 20) return;
    const middle = [...this.idle].sort((a, b) => a - b)[this.idle.length >> 1];
    this.frameMs = this.target = Math.max(SMOOTH, middle);
  }

  /** Returns true when the render scale changed. */
  tick(ms: number): boolean {
    // Ignore gaps from hidden tabs and one-off hitches.
    if (ms > 250) return false;
    this.frameMs += (ms - this.frameMs) * 0.05;
    if (!this.enabled) {
      this.trial = 0;
      return false;
    }
    // The cap was lifted, for example by plugging in.
    if (this.frameMs < this.target * 0.8) this.target = Math.max(SMOOTH, this.frameMs);
    if (this.trial > 0) return this.finishTrial();
    if (this.trialWait > 0) this.trialWait--;
    this.sinceRaise++;
    if (this.hold > 0 && --this.hold === 0) this.ceiling = 1;
    if (this.frameMs > this.target * 1.29) {
      this.slow++;
      this.fast = 0;
    } else if (this.frameMs < this.target * 1.055) {
      this.fast++;
      this.slow = 0;
    } else this.slow = this.fast = 0;
    if (this.slow > 45) {
      this.slow = 0;
      if (this.renderScale > 0.56) {
        // Slowing down right after a raise means that step was one too many. Stay below
        // it, and wait longer each time before trying again.
        if (this.sinceRaise < 240) {
          this.ceiling = this.renderScale - 0.05;
          this.hold = this.patience;
          this.patience = Math.min(14_400, this.patience * 2);
          this.renderScale = Math.max(0.55, this.ceiling);
        } else this.renderScale = Math.max(0.55, this.renderScale - 0.1);
        this.sinceRaise = Infinity;
        return true;
      }
      if (this.trialWait === 0) {
        // Still slow at the lowest resolution. Was giving it up worth anything?
        this.trial = 90;
        this.trialMs = this.frameMs;
        this.renderScale = 1;
        return true;
      }
      this.detailScale = Math.max(0.65, this.detailScale - 0.08);
    } else if (this.fast > 55) {
      // Loading tiles slows frames for a moment; sharpness should return soon after.
      this.fast = 0;
      if (this.detailScale < 1) this.detailScale = Math.min(1, this.detailScale + 0.08);
      else if (this.renderScale + 0.049 < this.ceiling) {
        this.renderScale = Math.min(1, this.renderScale + 0.05);
        this.sinceRaise = 0;
        return true;
      }
    }
    return false;
  }

  private finishTrial(): boolean {
    if (--this.trial > 0) return false;
    if (this.frameMs < this.trialMs * 1.08) {
      // Full resolution costs nothing, so something else sets the pace. Accept it.
      this.target = Math.max(SMOOTH, this.frameMs);
      this.ceiling = 1;
      this.hold = 0;
      return false;
    }
    this.renderScale = 0.55;
    this.trialWait = this.trialGap;
    this.trialGap = Math.min(28_800, this.trialGap * 2);
    return true;
  }
}
