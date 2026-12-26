import { expect, it } from 'vitest';
import type { HttpCheckResult } from '@ext/http/shared/send.types';
import { failureText, runStateText } from './runTexts';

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

it('says that a run ended because its environment was deleted', () => {
  const report = {
    state: 'cancelled',
    totals: { planned: 18, passed: 2, failed: 1, checksPassed: 0, checksFailed: 0 },
    info: { collectionId: 'c', name: 'C', requests: [], iterations: 1, startedAt: 1000 },
    endedAt: 3000
  } as const;
  expect(runStateText({ ...report, info: { ...report.info, requests: [] } })).toMatch(
    /^Cancelled, 3 of 18 in /
  );
  expect(
    runStateText({
      ...report,
      info: { ...report.info, requests: [] },
      deletedEnvironment: 'Dev'
    })
  ).toMatch(/^Cancelled because the environment “Dev” was deleted, 3 of 18 in /);
});
