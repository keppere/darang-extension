import { describe, expect, it } from 'vitest';
import type { BodyOperator, KnownCheck } from '../collection.types';
import { createSecretFinder, maskSecrets } from '../secretFinder';
import { createVariableScope } from '../variables';
import { evaluateChecks, type CheckedReply } from './evaluateChecks';
import { prepareChecks } from './prepareChecks';
import { readReplyJson } from './replyJson';

const SECRET = 'tok-42';
const BODY = {
  id: 'BIG',
  name: 'Ann',
  token: SECRET,
  tags: ['a', 'b', 7],
  user: { active: true, manager: null },
  users: [{ age: 30 }, { age: 41 }]
};
const reply: CheckedReply = {
  status: 201,
  timeMs: 120.4,
  headers: [
    ['Content-Type', 'application/json'],
    ['X-Trace', `for ${SECRET}`],
    ['Vary', 'Origin'],
    ['vary', 'Accept'],
    ['Set-Cookie', 'sid=abc']
  ],
  json: readReplyJson(JSON.stringify(BODY).replace('"BIG"', '9007199254740993'))
};
const findSecrets = createSecretFinder([{ name: 'token', value: SECRET }]);
const scope = createVariableScope({
  collection: { variables: [{ id: 'v', name: 'who', value: 'Ann' }] },
  environment: { baseUrl: '', variables: [], secrets: [{ id: 's', name: 'token', value: SECRET }] }
});

type Draft = KnownCheck extends infer C ? (C extends unknown ? Omit<C, 'id'> : never) : never;
const run = (draft: Draft, came = reply) =>
  evaluateChecks(prepareChecks([{ ...draft, id: 'c' }], scope), came, {
    hide: text => maskSecrets(text, findSecrets),
    matches: (pattern, text) => ({ isMatch: new RegExp(pattern).test(text) })
  })[0];
const body = (path: string, operator: BodyOperator, expected = '') =>
  run({ kind: 'body', path, operator, expected });

describe('evaluateChecks', () => {
  it.each([
    ['equals', '201', true],
    ['equals', '200', false],
    ['equals', '2xx', false],
    ['one-of', '200, 201', true],
    ['one-of', '200, 4xx', false],
    ['one-of', '200, oops', false],
    ['in-range', '2xx', true],
    ['in-range', '300-399', false],
    ['in-range', '', false]
  ] as const)('status %s %s', (operator, expected, isPassed) => {
    expect(run({ kind: 'status', operator, expected }).isPassed).toBe(isPassed);
  });

  it('says what was expected and what came', () => {
    expect(run({ kind: 'status', operator: 'equals', expected: '200' })).toEqual({
      id: 'c',
      subject: 'Status',
      demand: 'is 200',
      isPassed: false,
      actual: '201',
      problem: undefined
    });
    expect(run({ kind: 'time', expected: '100' })).toMatchObject({
      demand: 'is below 100 ms',
      isPassed: false,
      actual: '120 ms'
    });
    expect(run({ kind: 'time', expected: '121' }).isPassed).toBe(true);
    expect(run({ kind: 'time', expected: 'soon' }).problem).toContain('not a number');
  });

  it('looks at each header of a name, and shows no cookie', () => {
    const header = (name: string, operator: 'exists' | 'equals' | 'matches', expected = '') =>
      run({ kind: 'header', name, operator, expected });
    expect(header('content-type', 'exists').isPassed).toBe(true);
    expect(header('Vary', 'equals', 'Accept').isPassed).toBe(true);
    expect(header('Vary', 'matches', '^Or').isPassed).toBe(true);
    expect(header('X-None', 'exists')).toMatchObject({
      isPassed: false,
      problem: 'The reply has no such header.'
    });
    expect(header('Set-Cookie', 'equals', 'x')).toMatchObject({ actual: '••••' });
  });

  it.each([
    ['$.name', 'exists', '', true],
    ['$.user.manager', 'exists', '', true],
    ['$.nobody', 'exists', '', false],
    ['$.name', 'equals', '{{who}}', true],
    ['$.name', 'equals', 'ann', false],
    ['$.name', 'not-equals', 'Bob', true],
    ['$.nobody', 'not-equals', 'Bob', false],
    ['$.id', 'equals', '9007199254740993', true],
    ['$.id', 'equals', '9007199254740992', false],
    ['$.id', 'greater', '9007199254740992', true],
    ['$.id', 'less', '9007199254740992', false],
    ['$.name', 'greater', '1', false],
    ['$.user.active', 'equals', 'true', true],
    ['$.user.manager', 'equals', 'null', true],
    ['$.user', 'equals', '{}', false],
    ['$.name', 'contains', 'nn', true],
    ['$.tags', 'contains', 'b', true],
    ['$.tags', 'contains', '7.0', true],
    ['$.tags', 'contains', 'c', false],
    ['$.id', 'contains', '9', false],
    ['$.tags', 'length', '3', true],
    ['$.name', 'length', '3', true],
    ['$.user', 'length', '2', false],
    ['$.user', 'type', 'object', true],
    ['$.tags', 'type', 'array', true],
    ['$.id', 'type', 'string', false],
    ['$.users[*].age', 'greater', '18', false],
    ['$.users[*].age', 'exists', '', true]
  ] as const)('%s %s %s', (path, operator, expected, isPassed) => {
    const result = body(path, operator, expected);
    expect(result.isPassed).toBe(isPassed);
    if (!isPassed) expect(result.actual ?? result.problem).toBeTruthy();
  });

  it('never shows a secret, how long it is, or half of it', () => {
    const results = [
      body('$.token', 'equals', 'x'),
      body('$.token', 'equals', '{{token}}x'),
      body('$.token', 'length', '9'),
      body('$', 'contains', 'x'),
      body('$.users', 'contains', 'x'),
      run({ kind: 'header', name: 'X-Trace', operator: 'equals', expected: 'x' })
    ];
    const shown = JSON.stringify(results);
    expect(shown).not.toContain(SECRET);
    expect(results[1].demand).toBe('is ••••x');
    expect(results[2]).toMatchObject({ isPassed: false, actual: '••••' });
    // Cut after masking: the secret stands across the place of the cut.
    for (let pad = 290; pad <= 300; pad++) {
      const json = readReplyJson(JSON.stringify({ long: 'x'.repeat(pad) + SECRET }));
      const { actual } = run(
        { kind: 'body', path: '$.long', operator: 'equals', expected: '' },
        { ...reply, json }
      );
      expect(actual).not.toContain('tok');
    }
  });

  it('shows no cookie to a name with spaces around it', () => {
    const { actual } = run({
      kind: 'header',
      name: ' set-cookie ',
      operator: 'equals',
      expected: 'x'
    });
    expect(actual).toBe('••••');
  });

  it('stops at a list that is too long to look through, and says so', () => {
    const json = readReplyJson(`[${'0,'.repeat(1_600_000)}0]`);
    const checks = prepareChecks(
      [1, 2].map(id => ({
        id: `c${id}`,
        kind: 'body' as const,
        path: '$',
        operator: 'contains' as const,
        expected: 'x'
      })),
      scope
    );
    const results = evaluateChecks(
      checks,
      { ...reply, json },
      { hide: text => text, matches: () => ({ isMatch: false }) }
    );
    expect(results.map(({ isPassed }) => isPassed)).toEqual([false, false]);
    expect(results[1].problem).toBe('This path looks at too many values. Make it more specific.');
  });

  it('does not pass what it could not look at', () => {
    const check = { kind: 'body', id: 'b', path: '$.a', operator: 'exists', expected: '' } as const;
    const tools = { hide: (text: string) => text, matches: () => ({ problem: 'Too slow.' }) };
    const outcome = (checks: Parameters<typeof prepareChecks>[0], came = reply) =>
      evaluateChecks(prepareChecks(checks, scope), came, tools);
    expect(outcome([check], { ...reply, json: readReplyJson('<html>') })).toMatchObject([
      { isPassed: false, problem: 'The body is not JSON.' }
    ]);
    expect(outcome([{ ...check, path: '$[' }])).toMatchObject([
      { isPassed: false, problem: expect.stringContaining('path') }
    ]);
    expect(
      outcome([
        { kind: 'unsupported', id: 'u', original: { kind: 'later' } },
        { kind: 'time', id: 't', expected: '{{typo}}' },
        { kind: 'header', id: 'h', name: 'Vary', operator: 'matches', expected: 'x' },
        { kind: 'time', id: 'off', enabled: false, expected: '1' }
      ])
    ).toMatchObject([
      { id: 'u', isPassed: false, problem: expect.stringContaining('does not know') },
      { id: 't', isPassed: false, problem: expect.stringContaining('typo') },
      { id: 'h', isPassed: false, problem: 'Too slow.' }
    ]);
  });

  it('looks at a limited number, and says so', () => {
    const many = Array.from({ length: 103 }, (_, index) => ({
      kind: 'time' as const,
      id: `t${index}`,
      expected: '1000'
    }));
    const prepared = prepareChecks(many, scope);
    expect(prepared).toHaveLength(101);
    expect(prepared[100]).toMatchObject({ problem: expect.stringContaining('other 3') });
  });
});
