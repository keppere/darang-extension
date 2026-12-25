import { expect, it } from 'vitest';
import type { RequestProblem } from '@ext/http/shared/send.types';
import { problemsIn, sectionOf } from './problemPlaces';

const problems: RequestProblem[] = [
  { place: 'url', kind: 'unknown-variable', name: 'host' },
  { place: 'url', kind: 'unknown-variable', name: 'page', fieldId: 'p1' },
  { place: 'header', kind: 'invalid-header-name', fieldId: 'h1' },
  { place: 'header', kind: 'invalid-header-value', fieldId: 'h1' },
  { place: 'header', kind: 'invalid-header-value', fieldId: 'h1' }
];

it('puts a problem where it can be put right', () => {
  expect(problems.map(sectionOf)).toEqual(['url', 'params', 'headers', 'headers', 'headers']);
  expect(problemsIn(problems, 'params').get('p1')).toBe('{{page}} has no value.');
  expect(problemsIn(problems, 'url').get(undefined)).toBe('{{host}} has no value.');
  expect(problemsIn(problems, 'headers').get('h1')).toBe(
    'A header name can hold letters, digits and hyphens, but no spaces. A header value cannot hold line breaks or characters outside Latin-1.'
  );
});
