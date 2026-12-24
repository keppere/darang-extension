/** `err.code` when it is a non-empty string or a number (driver and system error codes), else undefined. */
export function errorCode(err: unknown): string | undefined {
  try {
    if (typeof err !== 'object' || err === null) return undefined;
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') return code;
    if (typeof code === 'number') return String(code);
  } catch {
    // A getter that throws or a revoked proxy: there is no code to report.
  }
  return undefined;
}

/**
 * The code of an error that only says a request was cut short because the user, or quitting, closed what it was using
 * (a cluster's worker). Nothing failed, so the IPC router does not log it as an error.
 */
export const CLOSED_ON_PURPOSE = 'DARANG_CLOSED_ON_PURPOSE';

/** An error whose message holds the user's data, with the text that may be logged in its place. */
export interface ErrorWithLogMessage extends Error {
  logMessage: string;
}

/** What may be logged of an error that says so itself; undefined when its message may be. Never throws. */
export function errorLogMessage(err: unknown): string | undefined {
  try {
    if (typeof err !== 'object' || err === null) return undefined;
    const { logMessage } = err as { logMessage?: unknown };
    return typeof logMessage === 'string' ? logMessage : undefined;
  } catch {
    return undefined;
  }
}

/** The human-readable message of anything thrown. Never throws. */
export function errorMessage(err: unknown): string {
  try {
    if (err === null || err === undefined) return 'Unknown error';
    if (typeof err === 'string') return err;
    if (err instanceof AggregateError && err.message === '') {
      const inner = err.errors.map(errorMessage).filter(message => message !== '');
      if (inner.length > 0) return inner.join('; ');
    }
    if (err instanceof Error) return err.message;
    if (typeof err === 'object') {
      const message = (err as { message?: unknown }).message;
      if (typeof message === 'string') return message;
    }
    return String(err);
  } catch {
    return 'Unknown error';
  }
}
