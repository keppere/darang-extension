import { describe, expect, it } from 'vitest';
import {
  chooseExample,
  compileRoutes,
  findRoute,
  loggedPath,
  type WantedExample
} from './matchRequest';
import type { MockRoute } from './mock.types';
import { compileText, matchesText } from './pathPattern';

/** `GET /users?page=1`, whose id is that text. */
function route(text: string): MockRoute {
  const method = text.slice(0, text.indexOf(' '));
  const target = text.slice(method.length + 1);
  const [path, query = ''] = target.split('?');
  return {
    requestId: text,
    method,
    path,
    query: query
      .split('&')
      .filter(pair => pair !== '')
      .map(pair => ({ name: pair.split('=')[0], value: pair.split('=')[1] })),
    examples: [{ id: 'e', name: 'e', status: 200, statusText: '', headers: [] }]
  };
}
const find = (routes: string[], method: string, target: string) =>
  findRoute(compileRoutes(routes.map(route)), method, target)?.requestId;

describe('matchesText', () => {
  it.each([
    ['users', 'users', true],
    ['users', 'Users', false],
    ['{{id}}', '7', true],
    ['{{id}}', '', false],
    ['user-{{id}}', 'user-7', true],
    ['user-{{id}}', 'user-', false],
    ['{{id}}.json', '7.json', true],
    ['{{id}}.json', '.json', false],
    ['a{{x}}a', 'a', false],
    ['a{{x}}a', 'aa', false],
    ['a{{x}}a', 'aba', true],
    ['{{a}}-{{b}}', '1-2', true],
    ['{{a}}-{{b}}', '--', false],
    ['{{a}}-{{b}}', '---', true],
    ['{{a}}{{b}}', '1', true],
    ['{{a}}-{{b}}.json', '1-2-3.json', true],
    ['x{{a}}(+){{b}}', 'x1(+)2', true]
  ])('%s and %s: %s', (template, text, isMatch) => {
    expect(matchesText(compileText(template), text)).toBe(isMatch);
  });

  it('takes no time over a pattern that would keep a regular expression busy', () => {
    const pattern = compileText(`${'{{x}}a'.repeat(300)}b`);
    const before = performance.now();
    expect(matchesText(pattern, 'a'.repeat(15_000))).toBe(false);
    expect(performance.now() - before).toBeLessThan(500);
  });
});

describe('findRoute', () => {
  it('prefers fixed text to a variable, from the left', () => {
    const routes = [
      'GET /{{a}}/list',
      'GET /{{a}}/{{b}}',
      'GET /users/{{id}}',
      'GET /users/me',
      'GET /users/u-{{id}}'
    ];
    expect(find(routes, 'GET', '/users/me')).toBe('GET /users/me');
    expect(find(routes, 'GET', '/users/u-7')).toBe('GET /users/u-{{id}}');
    expect(find(routes, 'GET', '/users/7')).toBe('GET /users/{{id}}');
    expect(find(routes, 'GET', '/users/list')).toBe('GET /users/{{id}}');
    expect(find(routes, 'GET', '/shops/list')).toBe('GET /{{a}}/list');
    expect(find(routes, 'GET', '/shops/7')).toBe('GET /{{a}}/{{b}}');
  });

  it('matches whole paths and the method', () => {
    const routes = ['GET /users/{{id}}', 'GET /'];
    expect(find(routes, 'GET', '/users')).toBeUndefined();
    expect(find(routes, 'GET', '/users/')).toBeUndefined();
    expect(find(routes, 'GET', '/users/7/posts')).toBeUndefined();
    expect(find(routes, 'POST', '/users/7')).toBeUndefined();
    expect(find(routes, 'GET', '/')).toBe('GET /');
    expect(find(routes, 'GET', '/?a=1')).toBe('GET /');
    expect(find(routes, 'OPTIONS', '*')).toBeUndefined();
  });

  it('compares decoded segments, where an encoded slash cuts nothing', () => {
    const routes = ['GET /caf%C3%A9/{{id}}', 'GET /a b'];
    expect(find(routes, 'GET', '/café/7')).toBe(routes[0]);
    expect(find(routes, 'GET', '/caf%c3%a9/a%2Fb')).toBe(routes[0]);
    expect(find(routes, 'GET', '/a%20b')).toBe(routes[1]);
  });

  it('takes a malformed escape as text', () => {
    expect(find(['GET /{{id}}'], 'GET', '/%E0%A4%A')).toBe('GET /{{id}}');
    expect(find(['GET /%zz'], 'GET', '/%zz?q=%E0%A4%A&%=')).toBe('GET /%zz');
  });

  it('decides between routes of one path by their parameters, and requires none', () => {
    const routes = [
      'GET /s?page=1&sort=up',
      'GET /s?page={{n}}',
      'GET /s?page=2&sort=up',
      'GET /s'
    ];
    expect(find(routes, 'GET', '/s?page=1&sort=up')).toBe(routes[0]);
    expect(find(routes, 'GET', '/s?sort=up&page=2')).toBe(routes[2]);
    expect(find(routes, 'GET', '/s?page=9')).toBe(routes[1]);
    expect(find(routes, 'GET', '/s')).toBe(routes[3]);
    expect(find(routes.slice(0, 1), 'GET', '/s')).toBe(routes[0]);
  });

  it('answers HEAD like GET, unless there is a request for it', () => {
    expect(find(['GET /a'], 'HEAD', '/a')).toBe('GET /a');
    expect(find(['GET /a', 'HEAD /a'], 'HEAD', '/a')).toBe('HEAD /a');
  });
});

describe('chooseExample', () => {
  const examples = [
    { id: '1', name: 'Found', status: 200 },
    { id: '2', name: 'Größe', status: 200 },
    { id: '3', name: 'Gone', status: 404 }
  ].map(example => ({ ...example, statusText: '', headers: [] }));
  const choose = (wanted: WantedExample = {}, exampleId?: string) =>
    chooseExample({ ...route('GET /'), examples, exampleId }, wanted)?.id;

  it('takes the chosen one, else the first', () => {
    expect(choose()).toBe('1');
    expect(choose({}, '3')).toBe('3');
    expect(choose({}, 'deleted')).toBe('1');
  });

  it('does what the caller asks for, or nothing', () => {
    expect(choose({ name: 'Gone' })).toBe('3');
    expect(choose({ name: 'Gr%C3%B6%C3%9Fe' })).toBe('2');
    expect(choose({ status: '404' })).toBe('3');
    expect(choose({ status: '200' }, '2')).toBe('2');
    expect(choose({ name: 'Found', status: '404' })).toBeUndefined();
    expect(choose({ status: '500' })).toBeUndefined();
  });
});

it('logs a path with the names of its query and no value', () => {
  expect(loggedPath('/users')).toBe('/users');
  expect(loggedPath('/users?token=s3cret&a=b=c&bare#x')).toBe('/users?token=…&a=…&…');
  expect(loggedPath(`/${'x'.repeat(5000)}`)).toHaveLength(501);
});
