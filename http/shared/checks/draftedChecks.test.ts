import { describe, expect, it } from 'vitest';
import { draftedEntries, draftProblems } from './draftedChecks';

describe('drafted checks', () => {
  it('become checks and captures as a document has them', () => {
    const { checks, captures } = draftedEntries({
      checks: [
        { kind: 'status', operator: 'in-range', expected: '2xx' },
        { kind: 'body', path: '$.id', operator: 'exists' },
        {
          kind: 'database',
          connectionId: 'db',
          query: 'SELECT 1',
          measure: 'row-count',
          operator: 'equals',
          expected: '1',
          waitMs: 900_000
        }
      ],
      captures: [{ kind: 'body', path: '$.token', variable: 'session' }]
    });
    expect(checks).toMatchObject([
      { kind: 'status', operator: 'in-range', expected: '2xx' },
      { kind: 'body', path: '$.id', operator: 'exists', expected: '' },
      { kind: 'database', query: { text: 'SELECT 1' }, waitMs: 60_000 }
    ]);
    expect(new Set(checks.map(({ id }) => id)).size).toBe(3);
    expect(captures).toMatchObject([{ kind: 'body', path: '$.token', variable: 'session' }]);
  });

  it.each([
    [{}, 'at least one'],
    [{ checks: [{ kind: 'status', operator: 'contains', expected: '2' }] }, 'checks[0].operator'],
    [{ checks: [{ kind: 'header', operator: 'exists' }] }, 'checks[0].name: required'],
    [{ checks: [{ kind: 'header', name: 'A', operator: 'equals' }] }, 'checks[0].expected'],
    [{ checks: [{ kind: 'time', expected: '9', path: '$.a' }] }, 'checks[0].path: not a field'],
    [{ checks: [{ kind: 'time', expected: '9', enabled: false }] }, 'enabled: not a field'],
    [{ captures: [{ kind: 'header', variable: 'a' }] }, 'captures[0].name: required']
  ])('are refused with what is wrong: %o', (draft, message) => {
    expect(draftProblems(draft).join('\n')).toContain(message);
  });
});
