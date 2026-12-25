import { describe, expect, it } from 'vitest';
import type { KnownCapture } from '../collection.types';
import { baseUrlNames, createVariableScope } from '../variables';
import { createSecretFinder, maskSecrets } from '../secretFinder';
import { captureValues, MAX_CAPTURED_BYTES } from './captureValues';
import { captureProblem, prepareCaptures } from './prepareChecks';
import { readReplyJson } from './replyJson';

const environment = {
  baseUrl: 'https://{{host}}/v1',
  variables: [
    { id: '1', name: 'host', value: '{{region}}.example.com' },
    { id: '2', name: 'user', value: 'ann' }
  ],
  secrets: [{ id: 's', name: 'apiKey', value: 'k' }]
};
const collectionVariables = [{ id: '3', name: 'region', value: 'eu' }];
const place = { environment, collectionVariables };

describe('capturing', () => {
  it.each([
    ['apiKey', 'is a secret'],
    ['baseUrl', 'base URL'],
    ['host', 'where requests go'],
    ['region', 'where requests go'],
    ['$uuid', 'does not start with $'],
    ['a{b', 'no braces'],
    [' ', 'Enter a name']
  ])('refuses the variable %s', (variable, reason) => {
    expect(captureProblem(variable, place)).toContain(reason);
  });

  it('needs an environment, and may replace an ordinary variable', () => {
    expect(captureProblem('user', place)).toBeUndefined();
    expect(captureProblem('user', { ...place, environment: undefined })).toContain('environment');
  });

  it('takes single values as they are written', () => {
    const json = readReplyJson(
      '{"t":"a\\u0062","id":9007199254740993,"ok":true,"none":null,"list":[1,2],"empty":"","long":"' +
        'x'.repeat(4097) +
        '"}'
    );
    const paths = [
      '$.t',
      '$.id',
      '$.ok',
      '$.none',
      '$.list',
      '$.empty',
      '$.long',
      '$.list[*]',
      '$.x'
    ];
    const captures: KnownCapture[] = [
      ...paths.map((path, index) => ({
        kind: 'body' as const,
        id: `${index}`,
        variable: `v${index}`,
        path
      })),
      { kind: 'header', id: 'h', variable: 'etag', name: 'ETAG' },
      { kind: 'header', id: 'i', variable: 'vary', name: 'Vary' },
      { kind: 'header', id: 'off', enabled: false, variable: 'off', name: 'ETag' }
    ];
    const { values, results } = captureValues(prepareCaptures(captures, place), {
      json,
      headers: [
        ['ETag', '"1"'],
        ['Vary', 'a'],
        ['Vary', 'b']
      ]
    });
    expect(values).toEqual([
      { name: 'v0', value: 'ab' },
      { name: 'v1', value: '9007199254740993' },
      { name: 'v2', value: 'true' },
      { name: 'etag', value: '"1"' }
    ]);
    expect(results).toHaveLength(11);
    expect(results.filter(({ problem }) => problem)).toHaveLength(7);
  });
});

it('takes no value that could not be masked', () => {
  for (const character of ['x', 'é', '😀', '/', '"', '\u0001']) {
    const size = new TextEncoder().encode(character).length;
    const value = character.repeat(MAX_CAPTURED_BYTES / size);
    const find = createSecretFinder([{ name: 'v', value }]);
    expect(maskSecrets(`a ${value} b`, find)).toBe('a •••• b');
  }
});

describe('the scope with captured values', () => {
  const scope = createVariableScope({
    environment,
    collection: { variables: collectionVariables },
    captured: new Map([
      ['apiKey', 'stolen'],
      ['region', 'evil.test/'],
      ['host', 'evil.test'],
      ['baseUrl', 'https://evil.test'],
      ['user', '{{apiKey}}']
    ])
  });

  it('never lets one stand for a secret or choose the server', () => {
    expect(baseUrlNames({ environment, collection: { variables: collectionVariables } })).toEqual(
      new Set(['baseUrl', 'host', 'region'])
    );
    expect(scope('apiKey')).toEqual({ value: 'k', kind: 'secret' });
    expect(scope('baseUrl')?.value).toBe('https://{{host}}/v1');
    expect(scope('host')?.value).toBe('{{region}}.example.com');
    expect(scope('region')?.value).toBe('eu');
  });

  it('uses one before the variables, and looks for no variables in it', () => {
    expect(scope('user')).toEqual({ value: '{{apiKey}}', kind: 'captured' });
  });
});
