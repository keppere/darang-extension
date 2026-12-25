import { describe, expect, it } from 'vitest';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import {
  buildOpenApiNotes,
  moveEnvironmentSecrets,
  reconcilePlaceholderSecrets
} from './openApiPostProcess';

describe('openApiPostProcess', () => {
  it('renames colliding placeholder auth secrets without overwriting extracted literal secrets', () => {
    const collection: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      auth: { kind: 'bearer', token: '{{apiToken}}' },
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'R1',
          request: {
            method: 'GET',
            url: '{{baseUrl}}/x',
            params: [{ id: 'p1', name: 'app', value: '{{apiToken}}' }],
            headers: [{ id: 'h1', name: 'X-App', value: '{{apiToken}}' }],
            auth: { kind: 'bearer', token: '{{apiToken}}' }
          }
        }
      ]
    };
    const reconciled = reconcilePlaceholderSecrets(
      collection,
      [{ name: 'apiToken', value: 'literal-from-body' }],
      [{ name: 'apiToken', value: '' }]
    );

    expect(reconciled.collection.auth).toEqual({ kind: 'bearer', token: '{{apiToken_2}}' });
    const req = reconciled.collection.items[0];
    if (req.kind === 'request') {
      expect(req.request.auth).toEqual({ kind: 'bearer', token: '{{apiToken_2}}' });
      expect(req.request.headers[0].value).toBe('{{apiToken_2}}');
      expect(req.request.params[0].value).toBe('{{apiToken_2}}');
    }
    expect(reconciled.secrets).toEqual([
      { name: 'apiToken', value: 'literal-from-body' },
      { name: 'apiToken_2', value: '' }
    ]);
  });

  it('moves literal credentials out of environment baseUrl userinfo and variables and builds notes', () => {
    const moved = moveEnvironmentSecrets(
      [
        {
          name: 'Prod',
          baseUrl: 'https://admin:supersecret@api.example.com/v1',
          variables: [
            { id: 'v1', name: 'region', value: 'us' },
            { id: 'v2', name: 'api_key', value: 'my-env-key' }
          ]
        }
      ],
      ['region']
    );

    expect(moved.environments[0].baseUrl).toBe('https://admin:{{urlPassword}}@api.example.com/v1');
    expect(moved.environments[0].variables).toEqual([{ id: 'v1', name: 'region', value: 'us' }]);
    expect(moved.movedSecrets).toEqual([
      { name: 'urlPassword', value: 'supersecret' },
      { name: 'api_key', value: 'my-env-key' }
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
