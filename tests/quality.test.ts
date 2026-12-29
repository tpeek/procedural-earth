import { describe, expect, it } from 'vitest';
import { FrameGovernor, QUALITY, samplesFor } from '../src/app/quality';

/** Runs a pretend display: frames wait for the next refresh once the GPU misses one. */
function play(g: FrameGovernor, frames: number, gpuMs: (scale: number, i: number) => number, refresh = 16.7): { scales: number[]; changes: number } {
  const scales: number[] = [];
  let changes = 0;
  for (let i = 0; i < frames; i++) {
    if (g.tick(Math.ceil(gpuMs(g.renderScale, i) / refresh) * refresh)) changes++;
    scales.push(g.renderScale);
  }
  return { scales, changes };
}

describe('frame governor', () => {
  it('leaves a fast machine at full resolution', () => {
    expect(play(new FrameGovernor(), 2000, () => 8).changes).toBe(0);
  });

  it('regains full resolution within 15 seconds of a busy spell', () => {
    const g = new FrameGovernor();
    const { scales } = play(g, 400 + 15 * 60, (_, i) => (i < 400 ? 30 : 9));
    expect(Math.min(...scales)).toBeLessThan(0.7);
    expect(g.renderScale).toBeGreaterThan(0.99);
  });

  it('settles just below what the machine can hold instead of bouncing', () => {
    const g = new FrameGovernor();
    // Holds 60 fps up to a scale of about 0.8.
    const { scales, changes } = play(g, 60 * 180, (s) => 26 * s * s);
    const late = scales.slice(-60 * 60);
    expect(late.reduce((a, b) => a + b) / late.length).toBeGreaterThan(0.7);
    expect(Math.max(...late)).toBeLessThan(0.86);
    expect(changes).toBeLessThan(40);
  });

  it('keeps full quality on a display capped at 30 fps, once it has seen it idle', () => {
    const g = new FrameGovernor();
    for (let i = 0; i < 60; i++) g.observeIdle(i % 9 ? 33.3 : 60);
    expect(play(g, 3000, () => 9, 33.3).changes).toBe(0);
  });

  it('works out a cap that begins later, and recovers when it ends', () => {
    const g = new FrameGovernor();
    play(g, 600, () => 9);
    play(g, 1500, () => 9, 33.3);
    expect(g.renderScale).toBe(1);
    expect(g.detailScale).toBeGreaterThan(0.99);
    play(g, 600, () => 9);
    // Back at 60 fps, real overload must be noticed again rather than excused.
    play(g, 400, (s) => 40 * s * s);
    expect(g.renderScale).toBeLessThan(0.8);
  });

  it('stays at low resolution on a machine that needs it', () => {
    const g = new FrameGovernor();
    const { scales } = play(g, 6000, (s) => 100 * s * s);
    expect(scales.slice(-1500).reduce((a, b) => a + b) / 1500).toBeLessThan(0.6);
  });
});

describe('edge smoothing', () => {
  it('uses fewer samples on dense screens only, and never adds any', () => {
    expect([1, 1.25, 1.49].map((d) => samplesFor(4, d))).toEqual([4, 4, 4]);
    expect([1.5, 2, 3].map((d) => samplesFor(4, d))).toEqual([2, 2, 2]);
    expect(samplesFor(QUALITY.low.msaa, 3)).toBe(0);
  });
});
