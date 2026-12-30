import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A graphics chip that works through its queue only when told to. */
class Chip {
  readonly SYNC_GPU_COMMANDS_COMPLETE = 1;
  readonly SYNC_STATUS = 2;
  readonly SIGNALED = 3;
  markers: { passed: boolean }[] = [];
  lost = false;
  isContextLost = () => this.lost;
  /** Chrome hands out markers even when the chip is gone, and never says that one was passed. */
  fenceSync = () => {
    const m = { passed: false };
    this.markers.push(m);
    return m;
  };
  getSyncParameter = (m: { passed: boolean }) => (m.passed ? this.SIGNALED : 0);
  deleteSync = (m: { passed: boolean }) => void this.markers.splice(this.markers.indexOf(m), 1);
  catchUp = () => this.markers.forEach((m) => (m.passed = true));
}

describe('deleting shaders', () => {
  let retire: typeof import('../src/render/retire').retire;
  let clear: (now: number) => void;
  let chip: Chip;
  const material = () => ({ dispose: vi.fn() });

  beforeEach(async () => {
    vi.resetModules();
    const m = await import('../src/render/retire');
    chip = new Chip();
    retire = m.retire;
    clear = (now) => m.clearRetired(chip as unknown as WebGL2RenderingContext, now);
  });

  it('waits for the chip, however long it takes', () => {
    const a = material();
    retire(a);
    for (let t = 0; t < 60_000; t += 500) clear(t);
    expect(a.dispose).not.toHaveBeenCalled();
    chip.catchUp();
    clear(60_000);
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(chip.markers).toHaveLength(0);
  });

  it('keeps them a few seconds for the next world, even when the chip is quick', () => {
    const a = material();
    retire(a);
    clear(1000);
    chip.catchUp();
    clear(5900);
    expect(a.dispose).not.toHaveBeenCalled();
    clear(6000);
    expect(a.dispose).toHaveBeenCalledTimes(1);
  });

  it('deletes each once, in the order they were retired, with one marker a frame', () => {
    const [a, b, c] = [material(), material(), material()];
    retire(a, [b]);
    clear(0);
    expect(chip.markers).toHaveLength(1);
    chip.catchUp();
    retire(c);
    clear(3000);
    expect(chip.markers).toHaveLength(2);
    clear(5000);
    expect([a, b, c].map((m) => m.dispose.mock.calls.length)).toEqual([1, 1, 0]);
    clear(9000);
    expect(c.dispose).not.toHaveBeenCalled();
    chip.catchUp();
    clear(9001);
    clear(20_000);
    expect([a, b, c].map((m) => m.dispose.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('holds on to nothing when the graphics device is lost', () => {
    const [a, b] = [material(), material()];
    retire(a);
    clear(0);
    chip.lost = true;
    retire(b);
    clear(1);
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(b.dispose).toHaveBeenCalledTimes(1);
    expect(chip.markers).toHaveLength(0);
  });
});
