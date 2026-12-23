import type { KubeReachability } from '@ext/kubernetes/shared/types';

const CONNECTIVITY_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'worker'
]);

const CONNECTIVITY_STATUSES = new Set([502, 503, 504]);

const REACHABILITY_MESSAGES: Record<string, string> = {
  ECONNREFUSED: 'The cluster refused the connection.',
  ETIMEDOUT: 'The cluster did not answer in time.',
  ECONNRESET: 'The connection to the cluster was cut.',
  ENOTFOUND: 'The cluster address could not be found.',
  EAI_AGAIN: 'The cluster address could not be looked up.',
  EHOSTUNREACH: 'The cluster cannot be reached from this network.',
  worker: 'The process connected to this cluster stopped unexpectedly.'
};

const STATUS_MESSAGES: Record<number, string> = {
  502: 'The cluster is unavailable (502).',
  503: 'The cluster is temporarily unavailable (503).',
  504: 'The cluster did not answer in time (504).'
};

/**
 * Returns true if the error represents a failure to communicate with the cluster,
 * rather than an API answer from the cluster (like 401, 403, 404, 409, 500).
 * Matches strictly by status or reason/code, never by parsing message text.
 */
export function isConnectivityFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { status, reason, code } = err as {
    status?: number;
    reason?: string;
    code?: string;
  };
  // A real HTTP status is 100 or more; a 0 from a transport wrapper says nothing: look at the code instead.
  if (typeof status === 'number' && status >= 100) {
    return CONNECTIVITY_STATUSES.has(status);
  }
  if (reason && CONNECTIVITY_CODES.has(reason)) return true;
  if (code && CONNECTIVITY_CODES.has(code)) return true;
  return false;
}

/** Plain sentence explaining the reachability outage without sensitive URLs or credentials. */
export function describeReachabilityError(err: unknown): string {
  if (!err || typeof err !== 'object') return 'The cluster cannot be reached.';
  const { status, reason, code } = err as {
    status?: number;
    reason?: string;
    code?: string;
  };
  if (status !== undefined && STATUS_MESSAGES[status]) {
    return STATUS_MESSAGES[status];
  }
  const key = reason ?? code;
  if (key && REACHABILITY_MESSAGES[key]) {
    return REACHABILITY_MESSAGES[key];
  }
  return 'The cluster cannot be reached.';
}

/**
 * Worker methods whose name starts with `prom-` go through the API server's service proxy
 * to Prometheus; their failures reflect Prometheus health rather than cluster reachability.
 */
export function isIgnoredMethod(method?: string): boolean {
  return typeof method === 'string' && method.startsWith('prom-');
}

export type ReachabilityChangeCallback = (state: KubeReachability) => void;

interface ClusterTrackerState {
  ok: boolean;
  since: number;
  lastError?: string;
  failures: number;
  /** When the cluster last answered anything (a request still waiting is not an answer). */
  lastAnswerAt?: number;
}

export class ReachabilityTracker {
  private readonly states = new Map<string, ClusterTrackerState>();
  private readonly now: () => number;
  private readonly onChange?: ReachabilityChangeCallback;

  constructor(
    onChangeOrOptions?:
      ReachabilityChangeCallback | { onChange?: ReachabilityChangeCallback; now?: () => number },
    nowFn?: () => number
  ) {
    if (typeof onChangeOrOptions === 'function') {
      this.onChange = onChangeOrOptions;
      this.now = nowFn ?? Date.now;
    } else {
      this.onChange = onChangeOrOptions?.onChange;
      this.now = onChangeOrOptions?.now ?? nowFn ?? Date.now;
    }
  }

  get(key: string): KubeReachability {
    const state = this.states.get(key);
    if (!state) {
      return {
        id: key,
        ok: true,
        since: this.now()
      };
    }
    return {
      id: key,
      ok: state.ok,
      since: state.since,
      ...(state.ok ? {} : { error: state.lastError })
    };
  }

  record(key: string, outcome: { ok: boolean; error?: unknown } | unknown, method?: string): void {
    if (isIgnoredMethod(method)) return;

    let isSuccess = false;
    let error: unknown = undefined;

    if (outcome && typeof outcome === 'object' && 'ok' in outcome) {
      const typed = outcome as { ok: boolean; error?: unknown };
      isSuccess = typed.ok;
      error = typed.error;
    } else if (outcome instanceof Error) {
      isSuccess = false;
      error = outcome;
    } else {
      isSuccess = true;
    }

    if (!isSuccess && !isConnectivityFailure(error)) {
      // Only a real HTTP answer (401, 403, 404, 409, 500...) shows that the cluster is there. An error that
      // carries no status and is no known connectivity failure (a cancelled request, a bug) says nothing.
      const status = (error as { status?: unknown } | undefined)?.status;
      if (typeof status !== 'number' || status < 100) return;
      isSuccess = true;
      error = undefined;
    }

    let state = this.states.get(key);
    if (!state) {
      state = {
        ok: true,
        since: this.now(),
        failures: 0
      };
      this.states.set(key, state);
    }

    if (isSuccess) {
      state.lastAnswerAt = this.now();
      const previouslyOk = state.ok;
      state.failures = 0;
      state.lastError = undefined;
      if (!previouslyOk) {
        state.ok = true;
        state.since = this.now();
        this.emitChange(key, state);
      }
    } else {
      state.failures += 1;
      state.lastError = describeReachabilityError(error);
      if (state.failures >= 2 && state.ok) {
        state.ok = false;
        state.since = this.now();
        this.emitChange(key, state);
      }
    }
  }

  /** When the cluster last answered, or 0 if it never has. The heartbeat probes when this is old. */
  lastAnswerAt(key: string): number {
    return this.states.get(key)?.lastAnswerAt ?? 0;
  }

  /** One connectivity failure so far, not yet two: the heartbeat looks again soon to settle it. */
  isSuspect(key: string): boolean {
    const state = this.states.get(key);
    return !!state && state.ok && state.failures > 0;
  }

  clear(key: string): void {
    this.states.delete(key);
  }

  private emitChange(key: string, state: ClusterTrackerState): void {
    if (!this.onChange) return;
    this.onChange({
      id: key,
      ok: state.ok,
      since: state.since,
      ...(state.ok ? {} : { error: state.lastError })
    });
  }
}

export interface ReachabilityHeartbeatOptions {
  ping: (key: string) => Promise<void>;
  isNeeded: (key: string) => boolean;
  lastTraffic: (key: string) => number;
  isOk: (key: string) => boolean;
  /** True after one failure, before the second: the next probe comes after `suspectIntervalMs`. */
  isSuspect?: (key: string) => boolean;
  now?: () => number;
  okIntervalMs?: number;
  notOkIntervalMs?: number;
  suspectIntervalMs?: number;
  quietPeriodMs?: number;
}

export class ReachabilityHeartbeat {
  private readonly running = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly ping: (key: string) => Promise<void>;
  private readonly isNeeded: (key: string) => boolean;
  private readonly lastTraffic: (key: string) => number;
  private readonly isOk: (key: string) => boolean;
  private readonly isSuspect: (key: string) => boolean;
  private readonly now: () => number;
  private readonly okIntervalMs: number;
  private readonly notOkIntervalMs: number;
  private readonly suspectIntervalMs: number;
  private readonly quietPeriodMs: number;

  constructor(options: ReachabilityHeartbeatOptions) {
    this.ping = options.ping;
    this.isNeeded = options.isNeeded;
    this.lastTraffic = options.lastTraffic;
    this.isOk = options.isOk;
    this.isSuspect = options.isSuspect ?? (() => false);
    this.now = options.now ?? Date.now;
    this.okIntervalMs = options.okIntervalMs ?? 15_000;
    this.notOkIntervalMs = options.notOkIntervalMs ?? 10_000;
    this.suspectIntervalMs = options.suspectIntervalMs ?? 3_000;
    this.quietPeriodMs = options.quietPeriodMs ?? 10_000;
  }

  start(key: string): void {
    this.stop(key);
    this.running.add(key);
    this.schedule(key, this.nextDelay(key));
  }

  stop(key: string): void {
    this.running.delete(key);
    const timer = this.timers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
  }

  stopAll(): void {
    for (const key of [...this.running]) {
      this.stop(key);
    }
  }

  async tick(key: string): Promise<void> {
    if (!this.running.has(key)) return;
    const currentTime = this.now();
    if (this.isNeeded(key)) {
      const elapsed = currentTime - this.lastTraffic(key);
      // A probe that is settling a doubt (one failure so far, or already down) is never held back.
      const settling = this.isSuspect(key) || !this.isOk(key);
      if ((settling || elapsed >= this.quietPeriodMs) && !this.inFlight.has(key)) {
        this.inFlight.add(key);
        try {
          await this.ping(key);
        } catch {
          // Failure is handled through tracker.record in the manager
        } finally {
          this.inFlight.delete(key);
        }
      }
    }
    if (!this.running.has(key)) return;
    this.schedule(key, this.nextDelay(key));
  }

  private nextDelay(key: string): number {
    if (!this.isOk(key)) return this.notOkIntervalMs;
    return this.isSuspect(key) ? this.suspectIntervalMs : this.okIntervalMs;
  }

  private schedule(key: string, delayMs: number): void {
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.tick(key);
    }, delayMs);
    timer.unref?.();
    this.timers.set(key, timer);
  }
}
