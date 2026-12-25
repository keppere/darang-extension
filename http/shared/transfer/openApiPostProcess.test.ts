import { describe, expect, it } from 'vitest';
import { buildOpenApiNotes, moveEnvironmentSecrets } from './openApiPostProcess';

describe('openApiPostProcess', () => {
  it('moves literal credentials out of environment baseUrl userinfo and variables including arbitrary userinfo var names', () => {
    const moved = moveEnvironmentSecrets(
      [
        {
          name: 'Prod',
          baseUrl: 'https://admin:supersecret@api.example.com/v1',
          variables: [
            { id: 'v1', name: 'region', value: 'us' },
            { id: 'v2', name: 'api_key', value: 'my-env-key' }
          ]
        },
        {
          name: 'UserinfoVars',
          baseUrl: 'https://{{u}}:{{p}}@api.example.com/v2',
          variables: [
            { id: 'v3', name: 'u', value: 'svc-user' },
            { id: 'v4', name: 'p', value: 'hunter2' },
            { id: 'v5', name: 'stage', value: 'beta' }
          ]
        }
      ],
      ['region']
    );

    expect(moved.environments[0].baseUrl).toBe('https://admin:{{urlPassword}}@api.example.com/v1');
    expect(moved.environments[0].variables).toEqual([{ id: 'v1', name: 'region', value: 'us' }]);
    expect(moved.environments[1].baseUrl).toBe('https://{{u}}:{{p}}@api.example.com/v2');
    expect(moved.environments[1].variables).toEqual([{ id: 'v5', name: 'stage', value: 'beta' }]);
    expect(moved.movedSecrets).toEqual([
      { name: 'urlPassword', value: 'supersecret' },
      { name: 'api_key', value: 'my-env-key' },
      { name: 'u', value: 'svc-user' },
      { name: 'p', value: 'hunter2' }
    ]);

    const notes = buildOpenApiNotes({
      movedSecretsCount: 2,
      credentialsInBody: 1,
      remoteRefs: 3,
      relativeServers: 1,
      serversSkipped: 10,
      serverOverrides: 2,
      cookieParams: 1,
      skippedParams: 0,
      bodiesLeftEmpty: 5,
      unsupportedSchemes: new Map([
        ['openIdConnect', 1],
        ['apiKey (cookie)', 2]
      ]),
      droppedSchemes: new Map([['secondAuth', 2]])
    });
    expect(notes).toEqual([
      { kind: 'secrets-moved', count: 2 },
      { kind: 'credentials-in-body', count: 1 },
      { kind: 'remote-reference', count: 3 },
      { kind: 'relative-server-url', count: 1 },
      { kind: 'servers-skipped', count: 10 },
      { kind: 'server-override', count: 2 },
      { kind: 'cookie-parameter', count: 1 },
      { kind: 'bodies-left-empty', count: 5 },
      { kind: 'unsupported-security-scheme', name: 'openIdConnect' },
      { kind: 'unsupported-security-scheme', name: 'apiKey (cookie)', count: 2 },
      { kind: 'security-scheme-dropped', name: 'secondAuth', count: 2 }
    ]);
  });
});
