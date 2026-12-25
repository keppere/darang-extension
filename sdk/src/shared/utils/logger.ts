import { errorCode, errorLogMessage, errorMessage } from './errors';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  time: number;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
  error?: { message: string; code?: string; stack?: string };
  /** The user action this entry belongs to (`shared/utils/trace.ts`), when one is in progress. */
  traceId?: string;
}

/** Where entries end up. The two sinks (main process, renderer) live outside `shared/`. */
export interface LogSink {
  write(entry: LogEntry): void;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  /** The second argument is the caught error or a meta object; with an error, meta goes third. */
  warn(message: string, errOrMeta?: unknown, meta?: Record<string, unknown>): void;
  error(message: string, err?: unknown, meta?: Record<string, unknown>): void;
  /** `createLogger('main').child('sync')` logs under the scope `main:sync`. */
  child(scope: string): Logger;
}

/** Takes a `traceId` the caller put in meta (the renderer has no async context to read it from) out of it. */
function splitTraceId(meta: Record<string, unknown> | undefined): {
  traceId?: string;
  rest?: Record<string, unknown>;
} {
  if (meta === undefined) return {};
  const { traceId, ...rest } = meta;
  if (typeof traceId !== 'string') return { rest: meta };
  return { traceId, rest: Object.keys(rest).length > 0 ? rest : undefined };
}

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** A plain `{…}` object with no Error shape: the caller passed meta, not a caught error. */
function isMetaObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || value instanceof Error) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    typeof (value as { message?: unknown }).message !== 'string'
  );
}

/** JSON for a log line; never throws. */
export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '[unserializable]';
  }
}

function describeError(err: unknown, withStack: boolean): LogEntry['error'] {
  const logMessage = errorLogMessage(err);
  const described: NonNullable<LogEntry['error']> = { message: logMessage ?? errorMessage(err) };
  const code = errorCode(err);
  if (code !== undefined) described.code = code;
  // A stack begins with the message.
  if (withStack && logMessage === undefined && err instanceof Error && err.stack) {
    described.stack = err.stack;
  }
  return described;
}

/**
 * A logger that writes to `sink` every entry at or above `minLevel`. Callers pass the raw `err`.
 * `currentTraceId` stamps each entry with the trace in progress (main and workers read it from async context).
 */
export function createLogger(
  scope: string,
  sink: LogSink,
  minLevel: LogLevel,
  currentTraceId?: () => string | undefined
): Logger {
  const enabled = (level: LogLevel) => ORDER[level] >= ORDER[minLevel];

  const emit = (
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    error?: LogEntry['error']
  ) => {
    const entry: LogEntry = { time: Date.now(), level, scope, message };
    const { traceId: metaTraceId, rest } = splitTraceId(meta);
    if (rest !== undefined) entry.meta = rest;
    if (error !== undefined) entry.error = error;
    const traceId = currentTraceId?.() ?? metaTraceId;
    if (traceId !== undefined) entry.traceId = traceId;
    sink.write(entry);
  };

  return {
    debug(message, meta) {
      if (enabled('debug')) emit('debug', message, meta);
    },
    info(message, meta) {
      if (enabled('info')) emit('info', message, meta);
    },
    warn(message, second, third) {
      if (!enabled('warn')) return;
      if (second === undefined) emit('warn', message, third);
      else if (isMetaObject(second)) emit('warn', message, second);
      else emit('warn', message, third, describeError(second, false));
    },
    error(message, err, meta) {
      if (!enabled('error')) return;
      emit('error', message, meta, err === undefined ? undefined : describeError(err, true));
    },
    child(childScope) {
      return createLogger(`${scope}:${childScope}`, sink, minLevel, currentTraceId);
    }
  };
}
