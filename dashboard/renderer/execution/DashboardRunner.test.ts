import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DashboardRunner } from './DashboardRunner';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('DashboardRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds cap of 4 with 10 tasks and starts them in FIFO order, with a freed slot starting the next', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 4 });
    const deferreds = Array.from({ length: 10 }, () => createDeferred<string>());
    const started: number[] = [];

    const promises = deferreds.map((d, i) =>
      runner.run(`w${i}`, () => {
        started.push(i);
        return d.promise;
      })
    );

    // Initial 4 tasks should have started
    expect(started).toEqual([0, 1, 2, 3]);
    expect(runner.pendingCount()).toBe(10);
    expect(runner.isBusy('w0')).toBe(true);
    expect(runner.isBusy('w4')).toBe(true);

    // Freeing slot 0 should start task 4
    deferreds[0].resolve('res0');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([0, 1, 2, 3, 4]);

    // Freeing slot 1 should start task 5
    deferreds[1].resolve('res1');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);

    // Free remaining slots in order
    for (let i = 2; i < 10; i++) {
      deferreds[i].resolve(`res${i}`);
      await vi.advanceTimersByTimeAsync(0);
    }

    const results = await Promise.all(promises);
    results.forEach((res, i) => {
      expect(res).toEqual({ status: 'ok', value: `res${i}` });
    });
    expect(runner.pendingCount()).toBe(0);
  });

  it('replaces a queued run by a newer run of the same widget (old is superseded, never executed)', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1 });
    const d0 = createDeferred<string>();
    const d1 = createDeferred<string>();
    const d1New = createDeferred<string>();
    const d2 = createDeferred<string>();

    let task1Ran = false;
    let task1NewRan = false;
    let task2Ran = false;

    // w0 occupies the single executing slot
    const p0 = runner.run('w0', () => d0.promise);

    // w1 and w2 are queued in FIFO order
    const p1Old = runner.run('w1', () => {
      task1Ran = true;
      return d1.promise;
    });
    const p2 = runner.run('w2', () => {
      task2Ran = true;
      return d2.promise;
    });

    // New run for w1 replaces w1 at its existing queue position
    const p1New = runner.run('w1', () => {
      task1NewRan = true;
      return d1New.promise;
    });

    // Old queued run should resolve immediately as superseded
    expect(await p1Old).toEqual({ status: 'superseded' });
    expect(task1Ran).toBe(false);

    // Complete w0. Because w1 was ahead of w2 in queue, w1New should execute before w2!
    d0.resolve('w0-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p0).toEqual({ status: 'ok', value: 'w0-ok' });

    expect(task1NewRan).toBe(true);
    expect(task2Ran).toBe(false);

    // Complete w1New. Now w2 should execute.
    d1New.resolve('w1-new-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p1New).toEqual({ status: 'ok', value: 'w1-new-ok' });

    expect(task2Ran).toBe(true);
    d2.resolve('w2-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p2).toEqual({ status: 'ok', value: 'w2-ok' });

    expect(task1Ran).toBe(false); // Old task was never executed
  });

  it('handles an executing run superseded by a newer one (signal aborted, old outcome superseded even if it resolves later, new run executes after, slot released exactly once, a third widget is not starved)', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1 });
    const d1 = createDeferred<string>();
    const d1New = createDeferred<string>();
    const d3 = createDeferred<string>();

    let signal1!: AbortSignal;
    let w1NewStarted = false;
    let w3Started = false;

    // w1 starts executing
    const p1 = runner.run('w1', signal => {
      signal1 = signal;
      return d1.promise;
    });

    // w3 is queued behind w1
    const p3 = runner.run('w3', () => {
      w3Started = true;
      return d3.promise;
    });

    // w1 gets a new run while executing
    const p1New = runner.run('w1', () => {
      w1NewStarted = true;
      return d1New.promise;
    });

    // 1. Signal was aborted
    expect(signal1.aborted).toBe(true);

    // 2. Slot was released at once, and w3 (the next queued widget) executes immediately without starving!
    expect(w3Started).toBe(true);
    expect(w1NewStarted).toBe(false);

    // 3. Old task resolves later; outcome is superseded
    d1.resolve('w1-late-value');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p1).toEqual({ status: 'superseded' });

    // 4. Verify slot was not released twice (w1New should still be waiting for w3 to finish)
    expect(w1NewStarted).toBe(false);

    // 5. Complete w3; now w1New executes after
    d3.resolve('w3-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p3).toEqual({ status: 'ok', value: 'w3-ok' });

    expect(w1NewStarted).toBe(true);
    d1New.resolve('w1-new-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p1New).toEqual({ status: 'ok', value: 'w1-new-ok' });
  });

  it('releases the slot on timeout and ignores the late value', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1, timeoutMs: 1_000 });
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();

    let signal1!: AbortSignal;
    let task2Ran = false;

    const p1 = runner.run('w1', signal => {
      signal1 = signal;
      return d1.promise;
    });
    const p2 = runner.run('w2', () => {
      task2Ran = true;
      return d2.promise;
    });

    // Advance 999ms: should still be running
    await vi.advanceTimersByTimeAsync(999);
    expect(signal1.aborted).toBe(false);
    expect(task2Ran).toBe(false);

    // Advance 1ms: timeout triggers at 1000ms
    await vi.advanceTimersByTimeAsync(1);
    expect(signal1.aborted).toBe(true);
    expect(await p1).toEqual({ status: 'timeout' });

    // Slot was released by timeout, so w2 starts running
    expect(task2Ran).toBe(true);

    // Late value from w1 should be safely ignored
    d1.resolve('late-value');
    await vi.advanceTimersByTimeAsync(0);

    // w2 completes normally
    d2.resolve('w2-ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(await p2).toEqual({ status: 'ok', value: 'w2-ok' });
  });

  it('does not count queue time towards execution timeout', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1, timeoutMs: 1_000 });
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();

    let signal2!: AbortSignal;

    // w1 executes for 800ms
    runner.run('w1', () => d1.promise);

    // w2 queued at t=0
    const p2 = runner.run('w2', signal => {
      signal2 = signal;
      return d2.promise;
    });

    // At t=800ms, w1 completes and w2 starts executing
    await vi.advanceTimersByTimeAsync(800);
    d1.resolve('w1-ok');
    await vi.advanceTimersByTimeAsync(0);

    // At t=1500ms (700ms of w2 execution, but 1500ms since w2 queued)
    await vi.advanceTimersByTimeAsync(700);
    expect(signal2.aborted).toBe(false);

    // At t=1800ms (exactly 1000ms of w2 execution), w2 times out
    await vi.advanceTimersByTimeAsync(300);
    expect(signal2.aborted).toBe(true);
    expect(await p2).toEqual({ status: 'timeout' });
  });

  it('handles error and non-Error rejections properly', async () => {
    const runner = new DashboardRunner();

    // Standard Error
    const p1 = runner.run('w1', async () => {
      throw new Error('Database connection failed');
    });
    const res1 = await p1;
    expect(res1.status).toBe('error');
    if (res1.status === 'error') {
      expect(res1.error).toBeInstanceOf(Error);
      expect(res1.error.message).toBe('Database connection failed');
    }

    // String rejection wrapped in Error
    const p2 = runner.run('w2', async () => {
      throw 'string error message';
    });
    const res2 = await p2;
    expect(res2.status).toBe('error');
    if (res2.status === 'error') {
      expect(res2.error).toBeInstanceOf(Error);
      expect(res2.error.message).toBe('string error message');
    }

    // Object rejection wrapped in Error
    const p3 = runner.run('w3', async () => {
      throw { code: 500 };
    });
    const res3 = await p3;
    expect(res3.status).toBe('error');
    if (res3.status === 'error') {
      expect(res3.error).toBeInstanceOf(Error);
      expect(res3.error.message).toContain('object Object');
    }
  });

  it('runIfIdle skips while queued or executing and runs when idle', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1 });
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();

    let idleTaskExecuted = false;

    // 1. Idle run executes
    const p0 = runner.runIfIdle('w0', async () => 'w0-idle-ok');
    expect(await p0).toEqual({ status: 'ok', value: 'w0-idle-ok' });

    // 2. While executing: runIfIdle skips
    runner.run('w1', () => d1.promise);
    const p1Skipped = runner.runIfIdle('w1', async () => {
      idleTaskExecuted = true;
      return 'should-not-run';
    });
    expect(await p1Skipped).toEqual({ status: 'skipped' });
    expect(idleTaskExecuted).toBe(false);

    // 3. While queued: runIfIdle skips
    runner.run('w2', () => d2.promise); // queued
    const p2Skipped = runner.runIfIdle('w2', async () => {
      idleTaskExecuted = true;
      return 'should-not-run';
    });
    expect(await p2Skipped).toEqual({ status: 'skipped' });
    expect(idleTaskExecuted).toBe(false);

    d1.resolve('done');
    d2.resolve('done');
    await vi.advanceTimersByTimeAsync(0);
  });

  it('cancels what one widget runs or waits for, and gives its slot to the next', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1 });
    const signals: AbortSignal[] = [];
    const never = (signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<string>(() => {});
    };
    const running = runner.run('a', never);
    const waiting = runner.run('b', never);
    const next = runner.run('c', async () => 'rows');

    expect(runner.cancel('b')).toBe(true);
    await expect(waiting).resolves.toEqual({ status: 'superseded' });
    expect(runner.cancel('a')).toBe(true);
    expect(signals.map(signal => signal.aborted)).toEqual([true]);
    await expect(running).resolves.toEqual({ status: 'superseded' });
    await expect(next).resolves.toEqual({ status: 'ok', value: 'rows' });
    expect(runner.cancel('a')).toBe(false);
  });

  it('dispose aborts executing tasks, supersedes queued tasks, and ignores subsequent late settlement', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 2 });
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();
    const d3 = createDeferred<string>();
    const d4 = createDeferred<string>();

    let signal1!: AbortSignal;
    let signal2!: AbortSignal;

    const p1 = runner.run('w1', signal => {
      signal1 = signal;
      return d1.promise;
    });
    const p2 = runner.run('w2', signal => {
      signal2 = signal;
      return d2.promise;
    });
    const p3 = runner.run('w3', () => d3.promise);
    const p4 = runner.run('w4', () => d4.promise);

    expect(runner.pendingCount()).toBe(4);
    expect(runner.isBusy('w1')).toBe(true);
    expect(runner.isBusy('w3')).toBe(true);

    runner.dispose();

    expect(signal1.aborted).toBe(true);
    expect(signal2.aborted).toBe(true);
    expect(await p1).toEqual({ status: 'superseded' });
    expect(await p2).toEqual({ status: 'superseded' });
    expect(await p3).toEqual({ status: 'superseded' });
    expect(await p4).toEqual({ status: 'superseded' });

    expect(runner.pendingCount()).toBe(0);
    expect(runner.isBusy('w1')).toBe(false);

    // Tasks settling after dispose are ignored
    d1.resolve('late1');
    d2.reject(new Error('late2'));
    await vi.advanceTimersByTimeAsync(0);

    // Further run / runIfIdle calls resolve superseded immediately
    expect(await runner.run('w5', async () => 'new')).toEqual({ status: 'superseded' });
    expect(await runner.runIfIdle('w5', async () => 'new')).toEqual({ status: 'superseded' });
  });

  it('runs 100 concurrent distinct widgets with at most 4 running at any instant', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 4 });
    let currentRunning = 0;
    let maxRunning = 0;

    const promises = Array.from({ length: 100 }, (_, i) =>
      runner.run(`widget-${i}`, async () => {
        currentRunning++;
        if (currentRunning > maxRunning) {
          maxRunning = currentRunning;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
        currentRunning--;
        return `val-${i}`;
      })
    );

    await vi.advanceTimersByTimeAsync(100 * 20);
    const results = await Promise.all(promises);

    expect(maxRunning).toBe(4);
    expect(currentRunning).toBe(0);
    expect(results).toHaveLength(100);
    results.forEach((res, i) => {
      expect(res).toEqual({ status: 'ok', value: `val-${i}` });
    });
    expect(runner.pendingCount()).toBe(0);
  });
});
