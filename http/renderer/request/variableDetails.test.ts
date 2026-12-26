import { describe, expect, it } from 'vitest';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { referenceAt, variableDetail, type VariablePlaces } from './variableDetails';

const environment = {
  name: 'Staging',
  baseUrl: 'https://s.test/',
  variables: [{ id: '1', name: 'user', value: '7' }],
  secrets: [{ id: '2', name: 'token' }]
} as HttpEnvironmentSummary;
const places: VariablePlaces = {
  environment,
  collectionVariables: [
    { id: '3', name: 'user', value: 'of the collection' },
    { id: '4', name: 'page', value: '' }
  ],
  captured: [{ name: 'order' }],
  values: [
    { id: '5', name: 'limit', value: '10' },
    { id: '6', name: 'off', value: 'x', enabled: false }
  ],
  held: {}
};
const of = (name: string, over: Partial<VariablePlaces> = {}) => {
  const { origin, text } = variableDetail(name, { ...places, ...over });
  return `${origin}: ${text}`;
};

it('says the value and where it comes from', () => {
  expect(of('baseUrl')).toBe('environment: https://s.test');
  expect(of('user')).toBe('environment: 7');
  expect(of('user', { environment: undefined })).toBe('collection: of the collection');
  expect(of('page')).toBe('collection: Empty');
  expect(of('limit')).toBe('request: 10');
  expect(of('order')).toBe('reply: A value captured from a reply');
  expect(of('$uuid')).toMatch(/^built-in: A new value for each request/);
  expect(of('off')).toBe('nowhere: It has no value');
  // The request's own value goes before the environment's.
  expect(of('baseUrl', { values: [{ id: '7', name: 'baseUrl', value: 'http://a.test' }] })).toBe(
    'request: http://a.test'
  );
});

it('shows no secret, and nothing that is one as plain text', () => {
  expect(of('token')).toBe('environment: A secret');
  const values = [{ id: '7', name: 'token', value: 'hunter2' }];
  expect(of('token', { values })).toBe('request: A credential, not shown');
  expect(of('password', { collectionVariables: [{ ...values[0], name: 'password' }] })).toBe(
    'collection: A credential, not shown'
  );
  expect(of('token', { values: [{ ...values[0], value: '{{other}}' }] })).toBe(
    'request: {{other}}'
  );
  // One that was typed and is not saved yet.
  const typed = [{ id: '8', name: 'pin', value: '' }];
  expect(of('pin', { values: typed, held: { 'value:8': 'x' } })).toBe(
    'request: A credential, not shown'
  );
});

describe('the variable under the pointer', () => {
  const widthOf = (text: string) => text.length * 10;
  it('is found between its braces, and only there', () => {
    const at = (x: number) => referenceAt('a{{ b }}c{{d}}', x, widthOf)?.name;
    expect([5, 10, 79, 85, 90, 139, 140].map(at)).toEqual([
      undefined,
      'b',
      'b',
      undefined,
      'd',
      'd',
      undefined
    ]);
  });
});
