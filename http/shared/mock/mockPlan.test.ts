import { describe, expect, it } from 'vitest';
import type { HttpExample, HttpRequestTemplate } from '../collection.types';
import { emptyCollection } from '../collectionDocument';
import { addFolder, addRequest, editRequest, editRequestItem } from '../collectionEdits';
import { pathTemplateOf, planMock, routesOf } from './mockPlan';

const example = (id: string, status = 200, more: Partial<HttpExample> = {}): HttpExample => ({
  id,
  name: id,
  status,
  statusText: 'OK',
  headers: [],
  ...more
});

function collectionWith(
  requests: Record<string, { request?: Partial<HttpRequestTemplate>; examples?: HttpExample[] }>
) {
  let collection = emptyCollection();
  for (const [id, { request, examples }] of Object.entries(requests)) {
    collection = addRequest(collection, { id, name: id });
    collection = editRequest(collection, id, before => ({ ...before, ...request }));
    collection = editRequestItem(collection, id, item => ({ ...item, examples }));
  }
  return collection;
}

it.each([
  ['{{baseUrl}}/users', '/users'],
  ['{{baseUrl}}', '/'],
  ['{{baseUrl}}/', '/'],
  ['{{baseUrl}}/users/', '/users/'],
  ['{{baseUrl}}users', '/users'],
  ['{{baseUrl}}{{path}}', '/{{path}}'],
  ['{{baseUrl}}/users/{{ id }}?a={{b}}#top', '/users/{{id}}'],
  ['https://api.test/v1/users', '/v1/users'],
  ['https://api.test:8443', '/'],
  ['https://api.test?a=/b', '/'],
  ['https://{{host}}:{{port}}/v1/{{id}}', '/v1/{{id}}'],
  ['{{scheme}}://{{host}}/users', '/users'],
  ['{{host}}:8080/users', '/users'],
  ['{{tenant}}.example.com/users', '/users'],
  ['localhost:3000/users', '/users'],
  ['/users/{{id}}', '/users/{{id}}'],
  ['{{baseUrl}}/a/{{x?y/z#w}}/b', '/a/{{x?y_z#w}}/b'],
  ['  {{baseUrl}}/users ', '/users'],
  ['', '/']
])('takes the path of %j', (url, path) => {
  expect(pathTemplateOf(url)).toBe(path);
});

describe('planMock', () => {
  it('has every request in its order, and says which have no example to serve', () => {
    let collection = collectionWith({
      one: { request: { method: 'post', url: '{{baseUrl}}/one' }, examples: [example('a')] },
      none: {},
      interim: { examples: [example('b', 103), example('c', 0)] }
    });
    collection = addFolder(collection, { id: 'f', name: 'F' });
    const plan = planMock(collection, {});
    expect(plan.map(({ item }) => item.id)).toEqual(['one', 'none', 'interim']);
    expect(plan[0].route).toMatchObject({ requestId: 'one', method: 'POST', path: '/one' });
    expect(plan[1].route).toBeUndefined();
    expect(plan[1].hasOnlyOtherStatuses).toBeUndefined();
    expect(plan[2].hasOnlyOtherStatuses).toBe(true);
    expect(routesOf(plan)).toHaveLength(1);
  });

  it('passes on what is sent, and the example that was chosen', () => {
    const headers = [
      { id: '1', name: 'X-On', value: 'yes' },
      { id: '2', name: 'X-Off', value: 'no', enabled: false }
    ];
    const collection = collectionWith({
      one: { examples: [example('a'), example('b', 404, { headers, body: '{}' })] }
    });
    const [{ route }] = planMock(collection, { one: 'b' });
    expect(route?.exampleId).toBe('b');
    expect(route?.examples[1]).toEqual({
      id: 'b',
      name: 'b',
      status: 404,
      statusText: 'OK',
      headers: [{ name: 'X-On', value: 'yes' }],
      body: '{}'
    });
  });

  it('reads the parameters of the URL and of the table, without those that are off', () => {
    const collection = collectionWith({
      one: {
        request: {
          url: '{{baseUrl}}/s?q=a+b%26c&flag&v={{v}}',
          params: [
            { id: '1', name: 'page', value: '50%25' },
            { id: '2', name: 'off', value: '1', enabled: false },
            { id: '3', name: '', value: '' }
          ]
        },
        examples: [example('a')]
      }
    });
    expect(planMock(collection, {})[0].route?.query).toEqual([
      { name: 'q', value: 'a b&c' },
      { name: 'flag', value: '' },
      { name: 'v', value: '{{v}}' },
      { name: 'page', value: '50%25' }
    ]);
  });
});

it('knows no choice for a request that is named like something every object has', () => {
  const plan = planMock(collectionWith({ toString: { examples: [example('a')] } }), {});
  expect(routesOf(plan)[0].exampleId).toBeUndefined();
});
