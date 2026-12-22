import { describe, it, expect, vi } from 'vitest';
import type { AIProviderConnection, AISettings } from '@shared/types/ai.types';

import {
  call,
  createConnectionBroker,
  fakeDb,
  registerAiTools,
  runChatTurn,
  scriptedProvider,
  type ChatTurnRequest,
  type LLMProvider,
  type ResolvedProvider
} from '@host/main/testing/aiHarness';
import { sshTools } from './sshTools';

// The SSH tools, registered as the extension's activate does.
registerAiTools('ssh', sshTools);

const connection = (over: Partial<AIProviderConnection> = {}): AIProviderConnection => ({
  id: 'p1',
  name: 'My provider',
  provider: 'lmstudio',
  ...over
});

/** One chat turn of the real harness, with the SSH tools offered. */
function turn(
  provider: LLMProvider,
  over: Partial<ChatTurnRequest> = {},
  opts: { conn?: Partial<AIProviderConnection>; settings?: Partial<AISettings> } = {}
) {
  const conn = connection(opts.conn);
  const settings: AISettings = { connections: [conn], ...opts.settings };
  const resolved: ResolvedProvider = {
    provider,
    connection: conn,
    model: 'm',
    toolMode: 'native'
  };
  const promise = runChatTurn(
    {
      messages: [{ role: 'user', content: 'what is on the host?' }],
      schema: [],
      dialect: 'postgresql',
      connectionId: 'db1',
      database: 'shop',
      db: fakeDb(),
      ...over
    },
    { settings, resolveProvider: () => resolved, onToolsUnsupported: vi.fn() }
  );
  return { promise };
}

const firstUser = (p: ReturnType<typeof scriptedProvider>) =>
  p.requests[0].messages.filter(m => m.role === 'user').at(-1)!.content;

describe('a chat turn with an SSH host', () => {
  const fakeHost = () => ({
    hostId: 'h1',
    name: 'web-1',
    environment: undefined,
    read: vi.fn(async (path: string) => ({
      path,
      content: 'hello\n',
      bytesRead: 6,
      truncated: false
    })),
    close: vi.fn()
  });
  const makeBroker = (access: ReturnType<typeof fakeHost>) =>
    createConnectionBroker({
      offered: [{ id: 'h1', name: 'web-1', dialect: 'ssh', kind: 'ssh' }],
      getConfig: () => undefined,
      ensureAdapter: async () => {},
      releaseImplicit: async () => {},
      buildDb: () => undefined,
      policyFor: () => 'schema-only',
      openRemote: async () => ({ ok: true, access })
    });
  const allow: NonNullable<ChatTurnRequest['createAuthorize']> = () => async () => ({
    allowed: true,
    auditId: 'a',
    finish: () => {}
  });
  const READ = { toolCalls: [call('ssh_read', { connection: 'web-1', path: '/etc/motd' })] };
  const cloud = { provider: 'anthropic' as const };

  it('a cloud model reads a file only after the user raised THAT host (no provider default applies)', async () => {
    const raised = fakeHost();
    const p1 = scriptedProvider([READ, { content: 'done' }]);
    await turn(
      p1,
      {
        broker: makeBroker(raised),
        createAuthorize: allow,
        db: undefined,
        connectionId: undefined
      },
      {
        conn: cloud,
        settings: { dataPolicy: { byProvider: { p1: { byConnection: { h1: 'schema+samples' } } } } }
      }
    ).promise;
    expect(raised.read).toHaveBeenCalled();
    expect(JSON.stringify(p1.requests[1].messages)).toContain('hello');
    expect(raised.close).toHaveBeenCalledTimes(1);

    const plain = fakeHost();
    const p2 = scriptedProvider([READ, { content: 'done' }]);
    await turn(
      p2,
      { broker: makeBroker(plain), createAuthorize: allow, db: undefined, connectionId: undefined },
      { conn: cloud }
    ).promise;
    expect(plain.read).not.toHaveBeenCalled();
    expect(JSON.stringify(p2.requests[1].messages)).toContain('Permissions & privacy');
    expect(plain.close).toHaveBeenCalledTimes(1);
  });

  it('a local model still needs the raise, and a database policy does not raise a host', async () => {
    const host = fakeHost();
    const p = scriptedProvider([READ, { content: 'done' }]);
    await turn(
      p,
      { broker: makeBroker(host), createAuthorize: allow, db: undefined, connectionId: undefined },
      {
        conn: { provider: 'ollama' },
        settings: { dataPolicy: { default: 'full', byConnection: { db1: 'full' } } }
      }
    ).promise;
    expect(host.read).not.toHaveBeenCalled();
  });

  it('the connections block lists the host with its kind, and a host switched off is not there', async () => {
    const p = scriptedProvider([{ content: 'ok' }]);
    await turn(p, { broker: makeBroker(fakeHost()) }, { conn: cloud }).promise;
    expect(firstUser(p)).toContain('h1 | web-1 | ssh | - | untagged | opens on demand');
    expect(p.requests[0].tools?.map(t => t.name)).toContain('ssh_list');

    const off = scriptedProvider([{ content: 'ok' }]);
    await turn(
      off,
      { broker: makeBroker(fakeHost()) },
      { conn: cloud, settings: { connectionAccess: { h1: 'off' } } }
    ).promise;
    expect(firstUser(off)).not.toContain('web-1');
    expect(off.requests[0].tools?.map(t => t.name)).not.toContain('ssh_list');
  });
});
