import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PreviewRunTracker } from './previewRun';

describe('PreviewRunTracker', () => {
  const cancel = vi.fn(async () => true);
  beforeEach(() => {
    vi.useFakeTimers();
    cancel.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('cancels the run on the server when the drawer closes while it is still going', () => {
    const t = new PreviewRunTracker({ cancel });
    t.start('c1', 'r1', vi.fn());
    t.cancelActive();
    expect(cancel).toHaveBeenCalledWith('c1', 'r1');
    expect(t.isCurrent('r1')).toBe(false);
  });

  it('cancels the older run when a newer one starts', () => {
    const t = new PreviewRunTracker({ cancel });
    t.start('c1', 'r1', vi.fn());
    t.start('c1', 'r2', vi.fn());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith('c1', 'r1');
    expect(t.isCurrent('r2')).toBe(true);
    expect(t.isCurrent('r1')).toBe(false);
  });

  it('cancels at the two-minute limit and reports it', () => {
    const t = new PreviewRunTracker({ cancel });
    const onTimeout = vi.fn();
    t.start('c1', 'r1', onTimeout);
    vi.advanceTimersByTime(119_999);
    expect(cancel).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(cancel).toHaveBeenCalledWith('c1', 'r1');
    expect(onTimeout).toHaveBeenCalledWith(120);
  });

  it('leaves a finished run alone: no cancel on close, no timeout later', () => {
    const t = new PreviewRunTracker({ cancel });
    const onTimeout = vi.fn();
    t.start('c1', 'r1', onTimeout);
    t.finish('r1');
    t.cancelActive();
    vi.advanceTimersByTime(300_000);
    expect(cancel).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('ignores finish() of a run that was already replaced', () => {
    const t = new PreviewRunTracker({ cancel });
    t.start('c1', 'r1', vi.fn());
    t.start('c1', 'r2', vi.fn());
    t.finish('r1');
    expect(t.isCurrent('r2')).toBe(true);
  });

  it('reports whether a run is in flight', () => {
    const t = new PreviewRunTracker({ cancel });
    expect(t.hasActive()).toBe(false);
    t.start('c1', 'r1', vi.fn());
    expect(t.hasActive()).toBe(true);
    t.finish('r1');
    expect(t.hasActive()).toBe(false);
  });

  it('survives a cancel call that throws before it returns a promise', () => {
    const t = new PreviewRunTracker({
      cancel: () => {
        throw new Error('bridge not ready');
      }
    });
    t.start('c1', 'r1', vi.fn());
    expect(() => t.cancelActive()).not.toThrow();
    expect(t.hasActive()).toBe(false);
  });

  it('survives a cancel call that rejects', () => {
    const t = new PreviewRunTracker({ cancel: vi.fn(async () => Promise.reject(new Error('x'))) });
    t.start('c1', 'r1', vi.fn());
    expect(() => t.cancelActive()).not.toThrow();
  });
});
