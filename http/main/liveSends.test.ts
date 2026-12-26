import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import type { HttpRequestTemplate } from '../shared/collection.types';
import { parseEnvironment } from '../shared/environment';
import type { HttpLiveChange } from '../shared/live.types';
import type { HttpSendRequest } from '../shared/send.types';
import { CapturedValues } from './capturedValues';
import { OutdatedValues } from './run/outdatedValues';
import { closeServers, listen, startEngine } from './engine/testing/engineHarness';
import { createExchange } from './exchange';
import { LiveSends } from './liveSends';
import { createRequestRunner } from './requestRunner';
import { runner as interpreter } from './scripts/testing/runScript';

let harness: Awaited<ReturnType<typeof startEngine>>;
const changes: HttpLiveChange[] = [];
let liveSends: LiveSends;
beforeEach(async () => {
  changes.length = 0;
  liveSends = new LiveSends(change => changes.push(change));
  harness = await startEngine({ onLive: notice => liveSends.notice(notice) });
});
afterEach(async () => {
  closeServers();
  await harness.stop();
});

const SECRET = 'hidden-value';

async function setUp({ allowsServer = true } = {}) {
  const received = vi.fn((_text: string, _url?: string) => undefined);
  const server = http.createServer();
  new WebSocketServer({ server }).on('connection', (peer, { url }) => {
    peer.on('message', data => {
      received((data as Buffer).toString(), url);
      peer.send(`got ${(data as Buffer).toString()}`);
    });
  });
  const origin = `http://127.0.0.1:${await listen(server)}`;
  const parsed = parseEnvironment({
    baseUrl: allowsServer ? origin : 'http://elsewhere.example',
    variables: [{ id: 'v', name: 'room', value: 'lobby' }],
    secrets: [{ id: 's', name: 'key', value: SECRET }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const engine = {
    call: harness.call,
    cancel: (sendId: string) => void harness.handle({ type: 'cancel', sendId }),
    discard: (replyIds: string[]) => void harness.handle({ type: 'discard', replyIds })
  };
  const captured = new CapturedValues(() => undefined);
  const rememberOrigin = vi.fn(async () => undefined);
  const runScript = vi.fn(interpreter);
  const runner = createRequestRunner({
    onAsking() {},
    engine,
    liveSends,
    captured,
    history: { start: () => async () => undefined },
    sendThroughEngine: createExchange({
      engine,
      captured,
      userAgent: 'Darang/test',
      rememberOrigin
    }),
    signIns: { accessToken: async () => expect.fail('no token was expected') },
    openEnvironment: async () => parsed.environment,
    runQuery: async () => expect.fail('no query was expected'),
    scripts: { clientOf: () => ({ run: input => runScript(input) }), isAllowed: () => true },
    grantedFiles: { ofRequest: () => [], ofEnvironment: () => [] }
  });
  const request: HttpRequestTemplate = {
    method: 'POST',
    url: `${origin.replace('http:', 'ws:')}/{{room}}`,
    params: [],
    headers: [],
    // Of the request it was before. Nobody picked this file.
    body: { kind: 'file', path: '/etc/passwd' },
    socket: {}
  };
  const sending = (more: Partial<HttpSendRequest> = {}): HttpSendRequest => ({
    sendId: 'window-1',
    environmentId: 'e',
    request,
    collectionVariables: [],
    ...more
  });
  return {
    origin,
    received,
    captured,
    rememberOrigin,
    runScript,
    runner,
    sending,
    send: (message: Omit<Parameters<LiveSends['send']>[0], 'liveId'>) =>
      liveSends.send(
        { liveId: changes[0].liveId, ...message },
        { engine, captured, rememberOrigin }
      ),
    /** Connects, and answers with what ends the connection and gives the reply. */
    async connect(more: Partial<HttpSendRequest> = {}) {
      const outcome = runner.send(sending(more));
      await vi.waitFor(() => expect(changes).not.toHaveLength(0));
      return async () => {
        await harness.handle({ type: 'live-stop', liveId: changes[0].liveId });
        return outcome;
      };
    }
  };
}

describe('messages over a WebSocket', () => {
  it('are filled in like the request, and come under the name the window gave', async () => {
    const { connect, send, received, captured } = await setUp();
    const end = await connect();
    expect(changes[0]).toMatchObject({ sendId: 'window-1', kind: 'socket' });
    captured.keep('e', [{ name: 'later', value: 'since then' }], undefined);
    expect(await send({ text: '{{room}} {{key}} {{later}}' })).toEqual({ kind: 'sent' });
    await vi.waitFor(() =>
      expect(received).toHaveBeenCalledWith(`lobby ${SECRET} since then`, '/lobby')
    );
    await vi.waitFor(async () => {
      const { entries } = await harness.call('live-read', { liveId: changes[0].liveId, from: 0 });
      expect(entries).toHaveLength(3);
      expect(JSON.stringify(entries)).not.toMatch(/hidden-value|since then/);
    });
    expect(await end()).toMatchObject({ kind: 'reply', reply: { live: { endedBy: 'user' } } });
    await expect(send({ text: 'x' })).rejects.toThrow('ended');
  });

  it('stay JSON when a value has a quote, and are left alone otherwise', async () => {
    const { connect, send, received, captured } = await setUp();
    const end = await connect();
    captured.keep('e', [{ name: 'said', value: 'say "hi"' }], undefined);
    for (const text of [
      '{"t":"{{said}}"}',
      '"{{said}}"',
      '{{said}}!',
      'note: "{{said}}"',
      '[INFO] {{said}}'
    ]) {
      expect(await send({ text })).toEqual({ kind: 'sent' });
    }
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(5));
    expect(received.mock.calls.map(([text]) => text)).toEqual([
      '{"t":"say \\"hi\\""}',
      '"say \\"hi\\""',
      'say "hi"!',
      'note: "say "hi""',
      '[INFO] say "hi"'
    ]);
    await end();
  });

  it('are not sent with a variable that has no value', async () => {
    const { connect, send, received } = await setUp();
    const end = await connect();
    expect(await send({ text: '{{nobody}}' })).toMatchObject({
      kind: 'problems',
      problems: [{ kind: 'unknown-variable' }]
    });
    await end();
    expect(received).not.toHaveBeenCalled();
  });

  it('ask before a secret goes to a server the environment does not name', async () => {
    const { connect, send, received, rememberOrigin, origin } = await setUp({
      allowsServer: false
    });
    const end = await connect();
    const text = '{{key}}';
    expect(await send({ text })).toMatchObject({ kind: 'ask', ask: { origin, secrets: ['key'] } });
    expect(received).not.toHaveBeenCalled();
    const answer = { text, allowedSecrets: ['key'], shouldRemember: true };
    expect(await send(answer)).toEqual({ kind: 'sent' });
    expect(rememberOrigin).toHaveBeenCalledWith(expect.objectContaining({ id: 'e' }), origin);
    await end();
  });

  it('do not add a server to the environment when nothing had to be allowed', async () => {
    const { connect, send, rememberOrigin } = await setUp({ allowsServer: false });
    const end = await connect();
    const answer = { text: 'hello', allowedSecrets: ['key'], shouldRemember: true };
    expect(await send(answer)).toEqual({ kind: 'sent' });
    expect(rememberOrigin).not.toHaveBeenCalled();
    await end();
  });
});

describe('a request for a WebSocket', () => {
  it('runs the script before it, and nothing on its end', async () => {
    const { connect, runScript, send, received } = await setUp();
    const end = await connect({
      scripts: { before: { text: "variables.set('mine', 'made')" }, after: { text: 'throw 1' } },
      checks: [{ id: 'c', kind: 'status', operator: 'equals', expected: '200' }]
    });
    await send({ text: '{{mine}}' });
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith('made', '/lobby'));
    const outcome = await end();
    expect(outcome).toMatchObject({ kind: 'reply', reply: { status: 101 } });
    expect(outcome.kind === 'reply' && outcome.reply.checks).toBeUndefined();
    expect(runScript).toHaveBeenCalledTimes(1);
  });

  it('is refused where nobody can use the connection, before its script runs', async () => {
    const { runner, sending, runScript } = await setUp();
    const { sendId: _, ...unattended } = sending({ scripts: { before: { text: '1' } } });
    const { signal } = new AbortController();
    const refusal = { kind: 'failed', message: expect.stringContaining('only in its own tab') };
    expect(
      await runner.sendUnattended(unattended, { signal, approve: async () => true })
    ).toMatchObject(refusal);
    const turn = { signal, ask: async () => ({ isAllowed: true }) };
    expect(
      await runner.sendInRun(unattended, {
        turn,
        opened: undefined,
        row: undefined,
        outdated: new OutdatedValues()
      })
    ).toMatchObject(refusal);
    expect(runScript).not.toHaveBeenCalled();
  });
});
