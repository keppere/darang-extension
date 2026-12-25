import { expect, it } from 'vitest';
import { readMockSettings, readMockStart } from './readMockRequest';

const example = { id: 'e', name: 'E', status: 200, statusText: 'OK', headers: [], body: 'x' };
const route = {
  requestId: 'r',
  method: 'GET',
  path: '/',
  query: [{ name: 'a', value: '1' }],
  examples: [example]
};
const start = { collectionId: 'c', port: 4000, delayMs: 5, allowsWebPages: true, routes: [route] };

it('copies what it knows and nothing else', () => {
  const read = readMockStart({ ...start, host: '0.0.0.0', routes: [{ ...route, more: 1 }] });
  expect(read).toEqual({
    ...start,
    routes: [{ ...route, exampleId: undefined }]
  });
  expect(readMockSettings({ ...start, allowsWebPages: 'yes' }).allowsWebPages).toBe(false);
});

it.each([
  ['no request', undefined],
  ['no collection', { ...start, collectionId: '' }],
  ['a port that needs rights', { ...start, port: 80 }],
  ['a port that is a text', { ...start, port: '4000' }],
  ['a port with a fraction', { ...start, port: 4000.5 }],
  ['a delay that is too long', { ...start, delayMs: 10_001 }],
  ['a delay that is no number', { ...start, delayMs: NaN }],
  ['routes that are no list', { ...start, routes: {} }],
  ['too many routes', { ...start, routes: Array(5_001).fill(route) }],
  ['a path without a slash', { ...start, routes: [{ ...route, path: 'x' }] }],
  ['a route without examples', { ...start, routes: [{ ...route, examples: [] }] }],
  [
    'more headers than anybody needs, however short',
    {
      ...start,
      routes: [
        {
          ...route,
          examples: [{ ...example, headers: Array(1_001).fill({ name: '', value: '' }) }]
        }
      ]
    }
  ],
  [
    'a status of 101',
    { ...start, routes: [{ ...route, examples: [{ ...example, status: 101 }] }] }
  ],
  [
    'a body that is no text',
    { ...start, routes: [{ ...route, examples: [{ ...example, body: 1 }] }] }
  ],
  [
    'texts that are too long',
    { ...start, routes: Array(9).fill({ ...route, path: `/${'x'.repeat(1_000_000)}` }) }
  ]
])('refuses %s', (_name, request) => {
  expect(() => readMockStart(request)).toThrow();
});
