import { createContext, Script } from 'node:vm';
import { errorCode } from '@shared/utils/errors';
import type { PatternResult } from '@ext/http/shared/checks/evaluateChecks';

/** For all patterns of one reply. An ordinary one takes less than a millisecond. */
const TOTAL_MS = 500;
const MAX_PATTERN_LENGTH = 1000;

const TOO_SLOW = 'The pattern takes too long to try.';

const script = new Script('new RegExp(pattern).test(text)');

/**
 * Tries patterns that someone else may have written. One such as `(a+)+$` can keep a process busy for years, and only
 * code that runs under `node:vm` can be stopped from outside. What it says never quotes the pattern: that can hold a secret.
 */
export function createPatternMatcher(): (pattern: string, text: string) => PatternResult {
  let left = TOTAL_MS;
  return (pattern, text) => {
    if (pattern.length > MAX_PATTERN_LENGTH) return { problem: 'The pattern is too long.' };
    if (left < 1) return { problem: TOO_SLOW };
    const startedAt = performance.now();
    try {
      const context = createContext({ pattern, text });
      return { isMatch: script.runInContext(context, { timeout: Math.ceil(left) }) === true };
    } catch (err) {
      return errorCode(err) === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
        ? { problem: TOO_SLOW }
        : { problem: 'The pattern is not a regular expression.' };
    } finally {
      left -= performance.now() - startedAt;
    }
  };
}
