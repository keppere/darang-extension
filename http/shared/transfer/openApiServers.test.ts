import { describe, expect, it } from 'vitest';
import { readTopLevelServers, resolveOperationServerOverride } from './openApiServers';

describe('openApiServers', () => {
  it('creates environments from servers, filling default vars and keeping enum vars', () => {
    let id = 1;
    const makeId = (p: string): string => `${p}_${id++}`;
    const result = readTopLevelServers(
      [
        {
          url: 'https://{region}.api.example.com:{port}/v1/',
          description: 'Production',
          variables: {
            region: { default: 'us', enum: ['us', 'eu'], description: 'Region' },
            port: { default: '8443' }
          }
        },
        { url: 'https://staging.example.com/v1' },
        { url: 'https://staging.example.com/v2' },
        { url: '/v1' }
      ],
      makeId
    );

    expect(result.relativeServerCount).toBe(1);
    expect(result.environments).toEqual([
      {
        name: 'Production',
        baseUrl: 'https://{{region}}.api.example.com:8443/v1',
        variables: [{ id: 'var_1', name: 'region', value: 'us', description: 'Region' }]
      },
      {
        name: 'staging.example.com',
        baseUrl: 'https://staging.example.com/v1',
        variables: []
      },
      {
        name: 'staging.example.com (2)',
        baseUrl: 'https://staging.example.com/v2',
        variables: []
      }
    ]);
  });

  it('detects operation and path server overrides and neutralizes accidental braces', () => {
    const top = readTopLevelServers([{ url: 'https://api.example.com/v1' }], p => p);

    expect(resolveOperationServerOverride(undefined, undefined, top.topServerSignature)).toEqual({
      kind: 'top'
    });

    expect(
      resolveOperationServerOverride(
        [{ url: 'https://api.example.com/v1/' }],
        undefined,
        top.topServerSignature
      )
    ).toEqual({ kind: 'top' });

    expect(
      resolveOperationServerOverride(
        [{ url: 'https://uploads.example.com/{ver}', variables: { ver: { default: 'v2' } } }],
        undefined,
        top.topServerSignature
      )
    ).toEqual({ kind: 'override', baseUrl: 'https://uploads.example.com/v2' });

    expect(
      resolveOperationServerOverride(undefined, [{ url: '/relative' }], top.topServerSignature)
    ).toEqual({ kind: 'relative' });

    const braced = readTopLevelServers(
      [
        {
          url: 'https://api.example.com/{{notVar}}/{baseUrl}',
          variables: { baseUrl: { default: 'v1', enum: ['v1', 'v2'] } }
        }
      ],
      p => `${p}_1`
    );
    expect(braced.environments[0].baseUrl).toBe(
      'https://api.example.com/%7B%7BnotVar%7D%7D/{{baseUrl_2}}'
    );

    const manyServers = Array.from({ length: 65 }, (_, i) => ({
      url: `https://s${i}.example.com`,
      description: 'Same'
    }));
    const capped = readTopLevelServers(manyServers, p => p);
    expect(capped.environments).toHaveLength(50);
    expect(capped.serversSkipped).toBe(15);
    expect(capped.environments[0].name).toBe('Same');
    expect(capped.environments[49].name).toBe('Same (50)');
  });
});
