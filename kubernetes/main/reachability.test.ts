import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { KubeApiError } from './client/errors';
import {
  isConnectivityFailure,
  describeReachabilityError,
  ReachabilityTracker,
  ReachabilityHeartbeat,
  isIgnoredMethod
} from './reachability';
import type { KubeReachability } from '@ext/kubernetes/shared/types';

describe('reachability classifier', () => {
  it('classifies network error codes as connectivity failures', () => {
    const codes = [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EHOSTUNREACH',
      'EAI_AGAIN',
      'worker'
    ];
    for (const code of codes) {
      expect(isConnectivityFailure({ code })).toBe(true);
      expect(isConnectivityFailure(new KubeApiError('err', undefined, code))).toBe(true);
      expect(isConnectivityFailure({ reason: code })).toBe(true);
    }
    expect(isConnectivityFailure({ code: 'OTHER_CODE' })).toBe(false);
  });

  it('classifies direct API HTTP statuses correctly', () => {
    // Non-connectivity HTTP answers (cluster answered)
    const reachableStatuses = [200, 401, 403, 404, 409, 500];
    for (const status of reachableStatuses) {
      expect(isConnectivityFailure({ status })).toBe(false);
      expect(isConnectivityFailure(new KubeApiError('err', status))).toBe(false);
    }

    // Connectivity failure HTTP statuses (API server unreachable / gateway failure)
    const connectivityStatuses = [502, 503, 504];
    for (const status of connectivityStatuses) {
      expect(isConnectivityFailure({ status })).toBe(true);
      expect(isConnectivityFailure(new KubeApiError('err', status))).toBe(true);
    }
  });

  it("classifies the manager's own request timeout as a connectivity failure", () => {
    const managerTimeout = new KubeApiError(
      'The cluster did not answer in time.',
      undefined,
      'ETIMEDOUT'
    );
    expect(isConnectivityFailure(managerTimeout)).toBe(true);
  });

  it('identifies prom-* methods as ignored', () => {
    expect(isIgnoredMethod('prom-range')).toBe(true);
    expect(isIgnoredMethod('prom-test')).toBe(true);
    expect(isIgnoredMethod('list')).toBe(false);
    expect(isIgnoredMethod('ping')).toBe(false);
    expect(isIgnoredMethod('connect')).toBe(false);
  });

  it('generates clean error text without stack or urls', () => {
    expect(describeReachabilityError({ code: 'ECONNREFUSED' })).toBe(
      'The cluster refused the connection.'
    );
    expect(describeReachabilityError({ code: 'ETIMEDOUT' })).toBe(
      'The cluster did not answer in time.'
    );
    expect(describeReachabilityError({ code: 'ECONNRESET' })).toBe(
      'The connection to the cluster was cut.'
    );
    expect(describeReachabilityError({ code: 'ENOTFOUND' })).toBe(
      'The cluster address could not be found.'
    );
    expect(describeReachabilityError({ code: 'EHOSTUNREACH' })).toBe(
      'The cluster cannot be reached from this network.'
    );
    expect(describeReachabilityError({ code: 'EAI_AGAIN' })).toBe(
      'The cluster address could not be looked up.'
    );
    expect(describeReachabilityError({ reason: 'worker' })).toBe(
      'The process connected to this cluster stopped unexpectedly.'
    );
    expect(describeReachabilityError({ status: 502 })).toBe('The cluster is unavailable (502).');
    expect(describeReachabilityError({ status: 503 })).toBe(
      'The cluster is temporarily unavailable (503).'
    );
    expect(describeReachabilityError({ status: 504 })).toBe(
      'The cluster did not answer in time (504).'
    );
  });
});

describe('ReachabilityTracker', () => {
  let currentTime = 1000;
  const now = () => currentTime;

  beforeEach(() => {
    currentTime = 1000;
  });

  it('returns ok: true for an unknown cluster with current time', () => {
    const tracker = new ReachabilityTracker(undefined, now);
    const state = tracker.get('cluster-1');
    expect(state).toEqual({
      id: 'cluster-1',
      ok: true,
      since: 1000
    });
  });

  it('one failure does not flip, two do, and only emits on state change', () => {
    const changes: KubeReachability[] = [];
    const tracker = new ReachabilityTracker(change => changes.push(change), now);

    currentTime = 2000;
    // 1st failure: does not flip
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    expect(tracker.get('c1')).toEqual({
      id: 'c1',
      ok: true,
      since: 2000
    });
    expect(changes).toHaveLength(0);

    currentTime = 3000;
    // 2nd failure: flips to ok: false
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('refused', undefined, 'ECONNREFUSED')
    });
    expect(tracker.get('c1')).toEqual({
      id: 'c1',
      ok: false,
      since: 3000,
      error: 'The cluster refused the connection.'
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toEqual({
      id: 'c1',
      ok: false,
      since: 3000,
      error: 'The cluster refused the connection.'
    });

    currentTime = 4000;
    // 3rd failure: stays ok: false, does not emit again
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('refused', undefined, 'ECONNREFUSED')
    });
    expect(tracker.get('c1').ok).toBe(false);
    expect(changes).toHaveLength(1);

    currentTime = 5000;
    // Success: flips back to ok: true and emits
    tracker.record('c1', { ok: true });
    expect(tracker.get('c1')).toEqual({
      id: 'c1',
      ok: true,
      since: 5000
    });
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({
      id: 'c1',
      ok: true,
      since: 5000
    });

    currentTime = 6000;
    // Further success: does not emit
    tracker.record('c1', { ok: true });
    expect(changes).toHaveLength(2);
  });

  it('a 403 resets the failure counter', () => {
    const changes: KubeReachability[] = [];
    const tracker = new ReachabilityTracker(change => changes.push(change), now);

    // 1st failure
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    expect(tracker.get('c1').ok).toBe(true);

    // 403 answer (cluster responded -> not a connectivity failure, resets counter)
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('forbidden', 403, 'Forbidden')
    });
    expect(tracker.get('c1').ok).toBe(true);

    // Another failure: counter was reset to 0, so this is failure 1 again
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    expect(tracker.get('c1').ok).toBe(true);
    expect(changes).toHaveLength(0);
  });

  it('ignores prom-* methods from recording', () => {
    const changes: KubeReachability[] = [];
    const tracker = new ReachabilityTracker(change => changes.push(change), now);

    tracker.record('c1', { ok: false, error: new KubeApiError('gateway', 502) }, 'prom-range');
    tracker.record('c1', { ok: false, error: new KubeApiError('gateway', 502) }, 'prom-test');

    expect(tracker.get('c1').ok).toBe(true);
    expect(changes).toHaveLength(0);
  });

  it('isolates state per cluster key', () => {
    const tracker = new ReachabilityTracker(undefined, now);

    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });

    expect(tracker.get('c1').ok).toBe(false);
    expect(tracker.get('c2').ok).toBe(true);
  });

  it('clear forgets a cluster', () => {
    const tracker = new ReachabilityTracker(undefined, now);
    currentTime = 2000;
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    tracker.record('c1', {
      ok: false,
      error: new KubeApiError('timeout', undefined, 'ETIMEDOUT')
    });
    expect(tracker.get('c1').ok).toBe(false);

    tracker.clear('c1');
    currentTime = 5000;
    expect(tracker.get('c1')).toEqual({
      id: 'c1',
      ok: true,
      since: 5000
    });
  });
});

describe('ReachabilityTracker.isSuspect', () => {
  it('is true after one connectivity failure and false after a success or the second failure', () => {
    const tracker = new ReachabilityTracker();
    expect(tracker.isSuspect('c1')).toBe(false);
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    expect(tracker.isSuspect('c1')).toBe(true);
    tracker.record('c1', { ok: true });
    expect(tracker.isSuspect('c1')).toBe(false);
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    expect(tracker.isSuspect('c1')).toBe(false);
  });
});

describe('ReachabilityTracker with an error that is neither an answer nor a connectivity failure', () => {
  it('changes nothing: it does not reset the failure count and is not an answer', () => {
    let now = 1000;
    const tracker = new ReachabilityTracker({ now: () => now });
    tracker.record('c1', { ok: true });
    now = 2000;
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    now = 3000;
    // e.g. a request that was cancelled, or a failure with no status and no known code
    tracker.record('c1', { ok: false, error: new Error('boom') });
    expect(tracker.lastAnswerAt('c1')).toBe(1000);
    expect(tracker.isSuspect('c1')).toBe(true);
    now = 4000;
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    expect(tracker.get('c1').ok).toBe(false);
  });
});

describe('ReachabilityTracker.lastAnswerAt', () => {
  it('moves on an answer (even a 403), not on a failure or a request still waiting', () => {
    let now = 1000;
    const tracker = new ReachabilityTracker({ now: () => now });
    expect(tracker.lastAnswerAt('c1')).toBe(0);
    tracker.record('c1', { ok: true });
    expect(tracker.lastAnswerAt('c1')).toBe(1000);
    now = 5000;
    tracker.record('c1', { ok: false, error: { reason: 'ETIMEDOUT' } });
    expect(tracker.lastAnswerAt('c1')).toBe(1000);
    now = 7000;
    tracker.record('c1', { ok: false, error: { status: 403 } });
    expect(tracker.lastAnswerAt('c1')).toBe(7000);
  });
});

describe('a status of 0 from a transport wrapper', () => {
  it('is judged by its code, not taken for an HTTP answer', () => {
    expect(isConnectivityFailure({ status: 0, code: 'ECONNREFUSED' })).toBe(true);
    const tracker = new ReachabilityTracker();
    tracker.record('c1', { ok: false, error: { status: 0, code: 'ECONNREFUSED' } });
    tracker.record('c1', { ok: false, error: { status: 0, code: 'ECONNREFUSED' } });
    expect(tracker.get('c1').ok).toBe(false);
    tracker.record('c2', { ok: false, error: { status: 0 } });
    expect(tracker.isSuspect('c2')).toBe(false);
  });
});

describe('ReachabilityHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs only for a visible or watched cluster with no recent traffic', async () => {
    const pings: string[] = [];
    let visible = false;
    const watched = false;
    let lastTrafficTime = 0;

    const heartbeat = new ReachabilityHeartbeat({
      ping: async (key: string) => {
        pings.push(key);
      },
      isNeeded: (_key: string) => visible || watched,
      lastTraffic: (_key: string) => lastTrafficTime,
      isOk: (_key: string) => true
    });

    heartbeat.start('c1');

    // 15s pass, but cluster is not needed (not visible, no watch)
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings).toHaveLength(0);

    // Now marked visible, but recent traffic was at 10s (elapsed = 5s < 10s)
    visible = true;
    lastTrafficTime = 10_000;
    await vi.advanceTimersByTimeAsync(5_000); // at 20s
    expect(pings).toHaveLength(0);

    // Advance until elapsed >= 10s: at 30s, elapsed since last traffic (10s) is 20s >= 10s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pings).toEqual(['c1']);

    heartbeat.stop('c1');
  });

  it('probes every 10 s while not ok, so a cluster that comes back is noticed soon', async () => {
    const pings: string[] = [];
    let okState = true;

    const heartbeat = new ReachabilityHeartbeat({
      ping: async (key: string) => {
        pings.push(key);
        // The first ping fails and flips okState to false
        okState = false;
      },
      isNeeded: () => true,
      lastTraffic: () => 0,
      isOk: () => okState
    });

    heartbeat.start('c1');

    // 15s: 1st ping (ok was true, but flipped to false during probe)
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings).toHaveLength(1);

    // Not ok now: the next probe is 10 s later, not 15 s
    await vi.advanceTimersByTimeAsync(9_000);
    expect(pings).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pings).toHaveLength(2);

    heartbeat.stop('c1');
  });

  it('looks again after 3 s when one probe failed, to settle it quickly', async () => {
    const pings: number[] = [];
    let suspect = false;
    const heartbeat = new ReachabilityHeartbeat({
      ping: async () => {
        pings.push(Date.now());
        suspect = true;
        throw new Error('down');
      },
      isNeeded: () => true,
      lastTraffic: () => 0,
      isOk: () => true,
      isSuspect: () => suspect
    });
    heartbeat.start('c1');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pings).toHaveLength(2);
    heartbeat.stop('c1');
  });

  it('a probe settling a doubt is not held back by the quiet period', async () => {
    const pings: number[] = [];
    const heartbeat = new ReachabilityHeartbeat({
      ping: async () => {
        pings.push(1);
      },
      isNeeded: () => true,
      // the cluster answered a moment ago, so a normal probe would wait
      lastTraffic: () => Date.now(),
      isOk: () => true,
      isSuspect: () => true
    });
    heartbeat.start('c1');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pings).toHaveLength(1);
    heartbeat.stop('c1');
  });

  it('stop cancels pending heartbeat timers', async () => {
    const pings: string[] = [];

    const heartbeat = new ReachabilityHeartbeat({
      ping: async (key: string) => {
        pings.push(key);
      },
      isNeeded: () => true,
      lastTraffic: () => 0,
      isOk: () => true
    });

    heartbeat.start('c1');
    heartbeat.stop('c1');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(pings).toHaveLength(0);
  });

  it('a closed window removes its visibility and stops heartbeat probes', async () => {
    const pings: string[] = [];
    const visibleWindows = new Set<number>();

    const heartbeat = new ReachabilityHeartbeat({
      ping: async (key: string) => {
        pings.push(key);
      },
      isNeeded: () => visibleWindows.size > 0,
      lastTraffic: () => 0,
      isOk: () => true
    });

    // Window 42 is visible
    visibleWindows.add(42);
    heartbeat.start('c1');

    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings).toHaveLength(1);

    // Window 42 closes
    visibleWindows.delete(42);

    await vi.advanceTimersByTimeAsync(30_000);
    // No more pings
    expect(pings).toHaveLength(1);

    heartbeat.stop('c1');
  });
});
