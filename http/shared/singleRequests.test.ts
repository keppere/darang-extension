import { describe, expect, it } from 'vitest';
import type { HttpRequestItem } from './collection.types';
import { emptyCollection, parseCollection, serializeCollection } from './collectionDocument';
import { addRequest, findRequest } from './collectionEdits';
import {
  emptyDefaultCollection,
  isFilledIn,
  newRequestItem,
  placeRequest,
  valuesWithVariables
} from './singleRequests';

const field = (name: string, value = 'v') => ({ id: name, name, value });

describe('placeRequest', () => {
  it('takes everything a request has along, at the top level and under a free name', () => {
    const example = { id: 'e', name: 'E', status: 200, statusText: '', headers: [], body: 'x' };
    const item = {
      ...newRequestItem('r', { name: 'Orders', environmentId: 'e1', values: [field('page')] }),
      parentId: 'folder-of-elsewhere',
      checks: [{ kind: 'time' as const, id: 'k', expected: '1' }],
      examples: [example],
      ofLater: 'kept'
    } as HttpRequestItem;
    const target = addRequest(emptyCollection(), { id: 'x', name: 'Orders' });
    const placed = findRequest(placeRequest(target, item), 'r');
    expect(placed).toEqual({ ...item, name: 'Orders 2', parentId: undefined });
  });

  it('changes nothing when the request is there already', () => {
    const target = placeRequest(emptyCollection(), newRequestItem('r', { name: 'A' }));
    expect(placeRequest(target, newRequestItem('r', { name: 'B' }))).toBe(target);
  });
});

describe('valuesWithVariables', () => {
  const variables = [
    field('page', '1'),
    field('host', 'a.test'),
    field('token', 'old'),
    field('id')
  ];

  it('leaves out what something else gave another value, so that no address changes', () => {
    const item = {
      environment: { values: [field('page', '2')] },
      captures: [{ kind: 'header' as const, id: 'c', variable: 'id', name: 'X' }]
    };
    const environment = {
      baseUrl: 'https://{{host}}',
      variables: [{ name: ' host ' }],
      secrets: [{ name: 'token' }]
    };
    expect(valuesWithVariables(item, variables, environment)).toEqual([field('page', '2')]);
    expect(valuesWithVariables({}, [field('baseUrl'), field('other')], environment)).toEqual([
      field('other')
    ]);
  });

  it('takes along what something that is off only seems to replace', () => {
    const off = { enabled: false };
    const item = {
      environment: { values: [{ ...field('page', '2'), ...off }] },
      captures: [{ kind: 'header' as const, id: 'c', variable: 'id', name: 'X', ...off }]
    };
    const environment = { baseUrl: ' ', variables: [{ name: 'host', ...off }], secrets: [] };
    const all = [...variables, field('baseUrl')];
    expect(valuesWithVariables(item, all, environment)).toEqual([
      ...item.environment.values,
      ...all
    ]);
    const captures = [{ ...item.captures[0], variable: ' id ', enabled: true }];
    expect(valuesWithVariables({ captures }, [field('id')], undefined)).toEqual([]);
  });

  it('takes all of them along without an environment', () => {
    expect(valuesWithVariables({}, variables, undefined)).toEqual(variables);
  });
});

it('knows a request nothing was put into', () => {
  expect(isFilledIn(newRequestItem('r'))).toBe(false);
  expect(isFilledIn(newRequestItem('r', { name: 'New request 3' }))).toBe(false);
  expect(isFilledIn(newRequestItem('r', { name: 'Orders' }))).toBe(true);
  expect(isFilledIn(newRequestItem('r', { request: { url: '/x' } }))).toBe(true);
  expect(isFilledIn(newRequestItem('r', { environmentId: 'e' }))).toBe(true);
  expect(isFilledIn(newRequestItem('r', { docs: { markdown: 'x' } }))).toBe(true);
});

it('keeps the mark of the default collection when it is read and written', () => {
  const parsed = parseCollection(serializeCollection(emptyDefaultCollection()));
  expect(parsed.ok && parsed.collection.isDefault).toBe(true);
});
