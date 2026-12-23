import { describe, it, expect, vi } from 'vitest';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { collectOneShot, type OneShotHandle } from './oneShot';

const data = (text: string, channel?: 'stdout' | 'stderr'): KubeStreamEvent => ({
  id: 'c1',
  streamId: 's1',
  kind: 'data',
  data: text,
  ...(channel ? { channel } : {})
});
const end = (extra: { exitCode?: number; reason?: string } = {}): KubeStreamEvent => ({
  id: 'c1',
  streamId: 's1',
  kind: 'end',
  ...extra
});

/** A stream that the test drives: `emit` after `start` has been called. */
function driven() {
  const stop = vi.fn();
  let sink: (event: KubeStreamEvent) => void = () => undefined;
  const start = vi.fn(async (onEvent: (event: KubeStreamEvent) => void): Promise<OneShotHandle> => {
    sink = onEvent;
    return { stop };
  });
  return { start, stop, emit: (event: KubeStreamEvent) => sink(event) };
}

describe('collectOneShot', () => {
  it('collects until the stream ends and returns the exit code', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 1000, keep: 'head', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(data('out\n', 'stdout'));
    s.emit(data('warn\n', 'stderr'));
    s.emit(data('more\n'));
    s.emit(end({ exitCode: 3 }));
    const result = await run;
    expect(result).toMatchObject({
      stdout: 'out\nmore\n',
      stderr: 'warn\n',
      exitCode: 3,
      endedBy: 'completed',
      truncated: { stdout: false, stderr: false }
    });
    expect(s.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps events that arrive before start has resolved', async () => {
    const stop = vi.fn();
    const result = await collectOneShot(
      async onEvent => {
        onEvent(data('early\n'));
        onEvent(end({ exitCode: 0 }));
        return { stop };
      },
      { maxBytes: 1000, keep: 'head', timeoutMs: 5000 }
    );
    expect(result).toMatchObject({ stdout: 'early\n', exitCode: 0, endedBy: 'completed' });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('ends on the deadline and stops the stream', async () => {
    vi.useFakeTimers();
    try {
      const s = driven();
      const run = collectOneShot(s.start, { maxBytes: 1000, keep: 'head', timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(0);
      s.emit(data('partial'));
      await vi.advanceTimersByTimeAsync(1000);
      const result = await run;
      expect(result).toMatchObject({ endedBy: 'timeout', stdout: 'partial' });
      expect(result.exitCode).toBeUndefined();
      expect(s.stop).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends when aborted, and at once when already aborted', async () => {
    const s = driven();
    const controller = new AbortController();
    const run = collectOneShot(s.start, {
      maxBytes: 1000,
      keep: 'head',
      timeoutMs: 5000,
      signal: controller.signal
    });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    controller.abort();
    expect(await run).toMatchObject({ endedBy: 'aborted' });
    expect(s.stop).toHaveBeenCalledTimes(1);

    const late = driven();
    const result = await collectOneShot(late.start, {
      maxBytes: 1000,
      keep: 'head',
      timeoutMs: 5000,
      signal: controller.signal
    });
    expect(result.endedBy).toBe('aborted');
    expect(late.stop).toHaveBeenCalledTimes(1);
  });

  it('stops reading at the cap and says the output was cut', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 10, keep: 'head', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(data('12345'));
    s.emit(data('6789012345'));
    // Anything after the cap is ignored.
    s.emit(data('ignored'));
    const result = await run;
    expect(result).toMatchObject({
      stdout: '1234567890',
      endedBy: 'cap',
      truncated: { stdout: true, stderr: false }
    });
    expect(s.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps the newest bytes in tail mode and still flags the cut', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 8, keep: 'tail', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(data('aaaa\nbbbb\n'));
    s.emit(data('cccc\n'));
    s.emit(end());
    const result = await run;
    expect(result.stdout).toBe('bbb\ncccc\n'.slice(-8));
    expect(result.truncated.stdout).toBe(true);
    expect(result.endedBy).toBe('completed');
  });

  it('caps stdout and stderr on their own', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 4, keep: 'head', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(data('ab', 'stderr'));
    s.emit(data('abcdefgh', 'stdout'));
    const result = await run;
    expect(result).toMatchObject({
      stdout: 'abcd',
      stderr: 'ab',
      truncated: { stdout: true, stderr: false },
      endedBy: 'cap'
    });
  });

  it('reports an end with a reason and no exit code as an error', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 100, keep: 'head', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(end({ reason: 'The connection to this cluster was closed.' }));
    expect(await run).toMatchObject({
      endedBy: 'error',
      error: 'The connection to this cluster was closed.'
    });
    expect(s.stop).toHaveBeenCalledTimes(1);
  });

  it('does not treat a non-zero exit as an error', async () => {
    const s = driven();
    const run = collectOneShot(s.start, { maxBytes: 100, keep: 'head', timeoutMs: 5000 });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    s.emit(end({ exitCode: 1, reason: 'command terminated with exit code 1' }));
    expect(await run).toMatchObject({ endedBy: 'completed', exitCode: 1 });
  });

  it('rejects when the stream cannot start, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    try {
      await expect(
        collectOneShot(
          async () => {
            throw new Error('pod not found');
          },
          { maxBytes: 100, keep: 'head', timeoutMs: 60_000 }
        )
      ).rejects.toThrow('pod not found');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
