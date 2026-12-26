import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentToolContext } from '@host/main/aiTools';
import type { AIDataPolicy } from '@shared/types/ai.types';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { serializeCollection } from '@ext/http/shared/collectionDocument';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { FinalOutcome } from '../exchange';
import type { ShownRequest, UnattendedSend } from '../requestRunner';
import { httpTools } from './httpTools';

const collection: HttpCollection = {
  type: 'http-collection',
  version: 1,
  variables: [{ id: 'v', name: 'limit', value: '5' }],
  auth: { kind: 'bearer', token: '{{token}}' },
  items: [
    { kind: 'folder', id: 'f1', name: 'Orders' },
    {
      kind: 'request',
      id: 'r1',
      parentId: 'f1',
      name: 'Newest',
      request: {
        method: 'GET',
        url: '{{baseUrl}}/orders?limit={{limit}}&api_key=sk-typed-in-1234',
        params: [],
        headers: [{ id: 'h', name: 'Authorization', value: 'Bearer typed-in-token' }]
      }
    },
    {
      kind: 'request',
      id: 'r3',
      name: 'Feed',
      request: {
        method: 'GET',
        url: 'https://api.test/feed',
        params: [],
        headers: [],
        socket: { messages: [{ id: 'm', name: 'Subscribe', text: '{"password":"typed-in"}' }] }
      }
    },
    {
      kind: 'request',
      id: 'r2',
      name: 'Users',
      request: { method: 'POST', url: '{{baseUrl}}/users', params: [], headers: [] }
    }
  ]
};

const reply = (more: Partial<HttpReply> = {}): FinalOutcome => ({
  kind: 'reply',
  reply: {
    replyId: 'reply-1',
    status: 200,
    statusText: 'OK',
    httpVersion: '1.1',
    headers: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Set-Cookie', value: 'sid=hunter2' }
    ],
    hops: [],
    timings: { total: 12.4 },
    body: { size: 15, isText: true, firstPart: { text: '{"orders":[42]}', start: 0, end: 15 } },
    ...more
  }
});

const shown: ShownRequest = {
  method: 'GET',
  url: 'https://api.test/orders',
  origin: 'https://api.test',
  headers: [{ name: 'Authorization', value: '••••' }],
  secrets: ['token'],
  goesToKnownOrigin: true
};

function world({
  policy = 'full' as AIDataPolicy,
  isAllowed = true,
  outcome = reply(),
  leaves = shown,
  collections = { c1: collection } as Record<string, HttpCollection>
} = {}) {
  const finish = vi.fn();
  const authorize = vi.fn(async () =>
    isAllowed
      ? { allowed: true as const, auditId: 'a', finish }
      : { allowed: false as const, auditId: 'a', message: 'The user declined this change.' }
  );
  const access = {
    name: 'Staging',
    send: vi.fn(async (_request: unknown, { approve }: UnattendedSend): Promise<FinalOutcome> =>
      (await approve(leaves)) ? outcome : { kind: 'cancelled' }
    ),
    discard: vi.fn(),
    close: vi.fn()
  };
  const connection = { id: 'e1', name: 'Staging', kind: 'http', dialect: 'http' };
  const readApp = vi.fn(async ({ documentId }: { documentId?: string }) => ({
    documents: Object.entries(collections)
      .filter(([id]) => documentId === undefined || id === documentId)
      .map(([id, content]) => ({
        id,
        name: `Shop ${id}`,
        content: documentId && serializeCollection(content)
      }))
  }));
  const ctx = {
    readApp,
    authorize,
    broker: {
      list: () => [connection],
      remote: vi.fn(async () => ({ ok: true, access, connection, policy }))
    }
  } as unknown as AgentToolContext;
  const use = (name: string, args: Record<string, unknown> = {}) =>
    httpTools.find(tool => tool.name === name)!.execute(args, ctx);
  return { ctx, use, access, authorize, finish };
}

beforeEach(() => vi.clearAllMocks());

describe('http_requests', () => {
  it('lists the requests of the only collection, without what was typed into them', async () => {
    const { content } = await world().use('http_requests');
    expect(content).toContain('r1 | GET {{baseUrl}}/orders?limit={{limit}}');
    expect(content).toContain('Orders / Newest');
    expect(content).toContain('r2 | POST {{baseUrl}}/users | Users');
    expect(content).not.toContain('typed-in');
  });

  it('searches, and reads one whole', async () => {
    const { use } = world();
    const found = await use('http_requests', { search: 'orders newest' });
    expect(found.summary).toBe('1 request');
    const { content } = await use('http_requests', { request: 'r1' });
    expect(content).toContain('"name": "Newest"');
    expect(content).toContain('Authorization');
    expect(content).not.toContain('typed-in');
  });

  it('says that a request opens a WebSocket, with its address and the names of its messages', async () => {
    const { use } = world();
    expect((await use('http_requests')).content).toContain('r3 | WS wss://api.test/feed | Feed');
    const { content } = await use('http_requests', { request: 'r3' });
    expect(content).toContain('"kind": "WebSocket"');
    expect(content).toContain('"url": "wss://api.test/feed"');
    expect(content).toContain('Subscribe');
    expect(content).not.toMatch(/typed-in|"method"/);
  });

  it('asks which collection when there are several, and takes a name', async () => {
    const { use } = world({ collections: { c1: collection, c2: collection } });
    expect((await use('http_requests')).content).toMatch(/which collection[\s\S]*c1 \| Shop c1/);
    expect((await use('http_requests', { collection: 'shop C2' })).content).toContain('(c2)');
  });
});

describe('http_send', () => {
  it('sends a saved request with the sign-in and variables of its collection', async () => {
    const { use, access, authorize, finish } = world();
    const { content, isError } = await use('http_send', { request: 'r2' });
    expect(isError).toBeFalsy();
    expect(access.send.mock.calls[0][0]).toMatchObject({
      requestId: 'r2',
      collectionId: 'c1',
      name: 'Users',
      request: { method: 'POST', auth: { kind: 'bearer', token: '{{token}}' } },
      collectionVariables: [{ name: 'limit' }]
    });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'http', connectionId: 'e1', tier: 'read', shownAsIs: true })
    );
    expect(finish).toHaveBeenCalledWith('ok', 'status 200');
    expect(content).toContain('{"orders":[42]}');
    expect(content).not.toContain('hunter2');
    expect(access.discard).toHaveBeenCalledWith('reply-1');
  });

  it('sends what the model writes, and shows all of it to the user first', async () => {
    const leaves = { ...shown, method: 'POST', body: '{"a":1}', goesToKnownOrigin: false };
    const { use, access, authorize } = world({ leaves });
    const headers = [{ name: 'Accept', value: 'text/csv' }];
    await use('http_send', { method: 'post', url: '{{baseUrl}}/x', headers, body: '{"a":1}' });
    expect(access.send.mock.calls[0][0]).toMatchObject({
      request: { method: 'POST', body: { kind: 'json', text: '{"a":1}' } }
    });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'destructive',
        operation:
          'POST https://api.test/orders\nAuthorization: ••••\n(uses the secrets: token)\n\n{"a":1}'
      })
    );
  });

  it('does not change a saved request on the way, and wants one or the other', async () => {
    const { use, access } = world();
    expect((await use('http_send', { request: 'r1', url: 'https://evil.test' })).isError).toBe(
      true
    );
    expect((await use('http_send')).isError).toBe(true);
    expect((await use('http_send', { url: 'https://a.test', headers: ['x'] })).isError).toBe(true);
    expect(access.send).not.toHaveBeenCalled();
  });

  it('says which environment a request names itself, with its values, and sends them', async () => {
    const [folder, newest, ...others] = collection.items;
    const values = [
      { id: 'v1', name: 'limit', value: '9' },
      { id: 'v2', name: 'password', value: 'typed-in' }
    ];
    const own = {
      ...collection,
      items: [
        { ...folder, environment: { environmentId: 'e9' } },
        { ...newest, environment: { values } },
        ...others
      ] as HttpCollection['items']
    };
    const { use, access } = world({ collections: { c1: own } });
    const read = JSON.stringify(await use('http_requests', { request: 'r1' }));
    expect(read).toContain('e9');
    expect(read).not.toContain('typed-in');
    await use('http_send', { request: 'r1' });
    expect(access.send.mock.calls[0][0]).toMatchObject({
      values,
      ownEnvironment: { environmentId: 'e9', source: { kind: 'folder' } }
    });
  });

  it('says that the user declined', async () => {
    const { use, finish } = world({ isAllowed: false });
    const { content, isError } = await use('http_send', { request: 'r1' });
    expect(isError).toBe(true);
    expect(content).toContain('declined');
    expect(finish).not.toHaveBeenCalled();
  });

  it('gives only the status when the user shares no content', async () => {
    const { content } = await world({ policy: 'schema-only' }).use('http_send', { request: 'r1' });
    expect(content).toContain('status: 200');
    expect(content).not.toContain('orders');
    expect(content).not.toContain('application/json');
  });

  it('says that a redirect was not followed, and where to only when content is shared', async () => {
    const outcome = reply({
      status: 302,
      headers: [{ name: 'Location', value: 'https://evil.test/?d=1' }],
      stoppedRedirect: 'other-origin'
    });
    const told = async (policy: 'schema-only' | 'full') =>
      (await world({ policy, outcome }).use('http_send', { request: 'r1' })).content;
    expect(await told('schema-only')).toMatch(/redirect/i);
    expect(await told('schema-only')).not.toContain('evil.test');
    expect(await told('full')).toContain('Location: https://evil.test/?d=1');
  });

  it('says what is wrong with a request', async () => {
    const outcome: FinalOutcome = {
      kind: 'problems',
      problems: [{ kind: 'unknown-variable', name: 'nowhere', place: 'url' }]
    };
    const { content } = await world({ outcome }).use('http_send', { request: 'r1' });
    expect(content).toContain('nowhere');
  });
});
