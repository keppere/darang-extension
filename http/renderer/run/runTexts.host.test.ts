import { expect, it } from 'vitest';
import type { HttpCheckResult } from '@ext/http/shared/send.types';
import { failureText } from './runTexts';

const failed = (check: Partial<HttpCheckResult>, checksFailed = 1) =>
  failureText({
    iteration: 1,
    request: 0,
    checksFailed,
    failure: {
      kind: 'checks',
      checks: [{ id: 'k', subject: 'Status', demand: 'is 200', isPassed: false, ...check }]
    }
  });

it('says what a failed check expected and what it found', () => {
  expect(failed({ actual: '503' })).toBe('Expected: Status is 200. It was 503.');
  expect(failed({ actual: '' }, 2)).toBe(
    'Expected: Status is 200. It was empty. 1 more check failed.'
  );
  expect(failed({ problem: 'The path finds nothing.' }, 3)).toBe(
    'Expected: Status is 200. The path finds nothing. 2 more checks failed.'
  );
});
