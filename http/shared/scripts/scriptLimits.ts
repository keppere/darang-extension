import { MAX_CAPTURED_BYTES } from '@ext/http/shared/checks/captureValues';

/** Every limit of a script. Lengths of texts are in characters (UTF-16 units) unless the name says bytes. */
export const SCRIPT_LIMITS = {
  timeMs: 5_000,
  /** Of the whole interpreter, a few megabytes of its own included. */
  memoryBytes: 64 * 1024 * 1024,
  /**
   * Of the interpreter's own stack: about 1 500 calls deep. A script can catch that error. With a larger one, the stack
   * of the engine around the interpreter runs out first, which ends the script without a line.
   */
  stackBytes: 256 * 1024,
  code: 256 * 1024,

  /** A body given to a script, or made by one. */
  body: 5_000_000,
  method: 40,
  url: 64 * 1024,
  headerChanges: 200,
  headerName: 200,
  headerValue: 64 * 1024,

  variableChanges: 200,
  /** What a script sets is kept like a captured value, which has this limit. */
  variableValueBytes: MAX_CAPTURED_BYTES,

  checks: 500,
  checkName: 500,
  checkMessage: 2_000,
  /** What is logged beyond these is cut, and the last entry says so. */
  logs: 1_000,
  logText: 10_000,
  allLogText: 256 * 1024,

  failureMessage: 2_000,
  randomBytes: 65_536
} as const;

/** How long main waits after the time limit before it ends the process. */
export const SCRIPT_KILL_MARGIN_MS = 2_000;
