import { expect, it } from 'vitest';
import type { HttpCheck } from '../collection.types';
import { reportParts, xmlText, type EndedRun } from './exportRun';

const NASTY = '</testcase>]]>&"\'\u0000\u001b\ud800\uffff\n\t';
const typed: HttpCheck = {
  id: 'typed',
  kind: 'body',
  path: '$.token',
  operator: 'equals',
  expected: 'typed-credential'
};

const run: EndedRun = {
  info: {
    collectionId: 'c',
    name: `API ${NASTY}`,
    folderName: 'Users',
    requests: [
      { id: '1', name: `Log in ${NASTY}`, path: ['Deep'], method: 'POST' },
      { id: '2', name: 'Me', path: [], method: 'GET' }
    ],
    iterations: 2,
    startedAt: 0
  },
  state: 'finished',
  endedAt: 5000,
  totals: { planned: 4, passed: 2, failed: 2, checksPassed: 0, checksFailed: 2 },
  checks: [[typed], []],
  entries: [
    {
      iteration: 1,
      request: 0,
      status: 200,
      timeMs: 1234.5,
      checksPassed: 0,
      checksFailed: 2,
      failure: {
        kind: 'checks',
        url: 'https://a.test/••••',
        checks: [
          {
            id: 'typed',
            subject: '$.token',
            demand: 'is typed-credential',
            isPassed: false,
            actual: 'from-the-body'
          },
          { id: 'x', subject: 'Status', demand: 'is 201', isPassed: false, actual: '200' }
        ],
        hasReply: true
      }
    },
    { iteration: 1, request: 1, status: 200, timeMs: 1 },
    { iteration: 2, request: 0, status: 200, timeMs: 2 },
    { iteration: 2, request: 1, failure: { kind: 'no-reply', message: `Broken ${NASTY}` } }
  ]
};
const text = (format: 'json' | 'junit', ended = run) => [...reportParts(ended, format)].join('');

it('writes JSON that can be read back, without what a reply held', () => {
  const json = text('json');
  const report = JSON.parse(json) as { requests: Record<string, unknown>[] } & object;
  expect(report).toMatchObject({
    collection: run.info.name,
    folder: 'Users',
    result: 'finished',
    totals: run.totals
  });
  expect(report.requests).toHaveLength(4);
  expect(report.requests[0]).toMatchObject({
    name: run.info.requests[0].name,
    isPassed: false,
    timeMs: 1235,
    failure: { checks: [{ subject: '$.token', demand: 'is ••••' }, { demand: 'is 201' }] }
  });
  for (const hidden of ['from-the-body', 'typed-credential']) expect(json).not.toContain(hidden);
  expect(JSON.parse(text('json', { ...run, entries: [] }))).toMatchObject({ requests: [] });
});

it('writes JUnit XML with a suite per iteration, without what a reply held', () => {
  const xml = text('junit');
  for (const hidden of ['from-the-body', 'typed-credential']) expect(xml).not.toContain(hidden);
  expect(xml.match(/<testsuite /g)).toHaveLength(2);
  expect(xml.match(/<testcase /g)).toHaveLength(4);
  expect(xml).toContain('tests="4" failures="1" errors="1"');
  expect(xml).toContain('message="2 checks failed" type="checks"');
  expect(xml).toContain('time="1.234"');
  // Once each: nothing in a name opened or closed an element.
  expect(xml.match(/<\/testcase>/g)).toHaveLength(4);
  // eslint-disable-next-line no-control-regex -- these are what XML cannot hold
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u);
});

it('keeps whole pairs, and escapes what a reader would change', () => {
  expect(xmlText('a\u{1F600}\ud83d<&"\'\r\n\t')).toBe(
    'a\u{1F600}\uFFFD&lt;&amp;&quot;&apos;&#13;&#10;&#9;'
  );
});
