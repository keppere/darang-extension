import { describe, it, expect, afterEach, vi } from 'vitest';
import { KubeClient } from './KubeClient';
import type { StreamSignal } from './streams';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
let client: KubeClient | undefined;

async function start(options: ConstructorParameters<typeof FakeApiServer>[0] = {}) {
  server = new FakeApiServer(options);
  await server.start();
  server.add('pods', { metadata: { name: 'api-1', namespace: 'payments' } });
  client = new KubeClient({ kubeconfig: server.kubeconfig() });
  return client;
}

afterEach(async () => {
  client?.close();
  client = undefined;
  await server?.stop();
});

const collect = () => {
  const signals: StreamSignal[] = [];
  return {
    signals,
    on: (s: StreamSignal) => signals.push(s),
    text: () =>
      signals
        .filter((s): s is Extract<StreamSignal, { kind: 'data' }> => s.kind === 'data')
        .map(s => s.data)
        .join('')
  };
};

const pod = { namespace: 'payments', name: 'api-1' };
const logOptions = { container: 'api', follow: false, previous: false, timestamps: false };

describe('logs', () => {
  it('reads a log to its end and says it ended', async () => {
    const c = await start();
    server.setLog('payments', 'api-1', 'one\ntwo\nthree\n');
    const out = collect();
    await c.logs(pod, logOptions, out.on);
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end' }));
    expect(out.text()).toBe('one\ntwo\nthree\n');
    // The container, and nothing about following, went to the server.
    const request = server.requests.find(r => r.path.endsWith('/log'))!;
    expect(request.query).toMatchObject({ container: 'api', follow: 'false' });
  });

  it('asks for the last lines, the previous container and timestamps when told to', async () => {
    const c = await start();
    server.setLog('payments', 'api-1', 'a\nb\nc\n', 'old-1\nold-2\n');
    const out = collect();
    await c.logs(pod, { ...logOptions, tailLines: 2 }, out.on);
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end' }));
    expect(out.text()).toBe('b\nc\n');

    const previous = collect();
    await c.logs(pod, { ...logOptions, previous: true, timestamps: true }, previous.on);
    await vi.waitFor(() => expect(previous.signals.at(-1)).toMatchObject({ kind: 'end' }));
    expect(previous.text()).toBe('old-1\nold-2\n');
    const last = server.requests.filter(r => r.path.endsWith('/log')).at(-1)!;
    expect(last.query).toMatchObject({ previous: 'true', timestamps: 'true' });
  });

  it('follows a log: new lines arrive, and stopping closes the connection', async () => {
    const c = await start();
    server.setLog('payments', 'api-1', 'start\n');
    const out = collect();
    const handle = await c.logs(pod, { ...logOptions, follow: true }, out.on);
    await vi.waitFor(() => expect(out.text()).toBe('start\n'));
    server.appendLog('payments', 'api-1', 'later');
    await vi.waitFor(() => expect(out.text()).toBe('start\nlater\n'));
    handle.stop();
    server.appendLog('payments', 'api-1', 'after stop');
    await new Promise(r => setTimeout(r, 50));
    expect(out.text()).not.toContain('after stop');
  });

  it('keeps a multi-byte character whole when it is split across chunks', async () => {
    const c = await start();
    server.setLog('payments', 'api-1', 'héllo wörld ✓\n');
    const out = collect();
    await c.logs(pod, logOptions, out.on);
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end' }));
    expect(out.text()).toBe('héllo wörld ✓\n');
  });

  it('reports a pod that is not there, and a previous container that never ran, as errors', async () => {
    const c = await start();
    await expect(
      c.logs({ namespace: 'payments', name: 'ghost' }, logOptions, () => undefined)
    ).rejects.toThrow(/not found/);
    server.setLog('payments', 'api-1', 'x\n');
    await expect(c.logs(pod, { ...logOptions, previous: true }, () => undefined)).rejects.toThrow(
      /previous terminated container/
    );
  });
});

describe('exec', () => {
  const shell = { container: 'api', command: ['/bin/sh'], cols: 100, rows: 30 };

  it('opens a shell on a terminal, sends keystrokes and shows the output', async () => {
    const c = await start({ token: 'tok' });
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await vi.waitFor(() => expect(out.text()).toContain('connected'));
    handle.write!('ls\n');
    await vi.waitFor(() => expect(out.text()).toContain('ls'));
    const session = server.execs[0];
    expect(session).toMatchObject({ namespace: 'payments', pod: 'api-1' });
    expect(session.query).toMatchObject({
      container: 'api',
      tty: 'true',
      stdin: 'true',
      command: expect.arrayContaining(['/bin/sh'])
    });
    // Authenticated like any other request.
    expect(server.requests.at(-1)?.authorization).toBe('Bearer tok');
    expect(session.stdin.join('')).toBe('ls\n');
  });

  it('tells the pod when the terminal is resized', async () => {
    const c = await start();
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await vi.waitFor(() => expect(server.execs).toHaveLength(1));
    handle.resize!(132, 43);
    await vi.waitFor(() =>
      expect(server.execs[0].resizes).toContainEqual({ width: 132, height: 43 })
    );
  });

  it('ends with the command finishing', async () => {
    const c = await start();
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await vi.waitFor(() => expect(out.text()).toContain('connected'));
    handle.write!('exit\n');
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end', exitCode: 0 }));
    // Further typing goes nowhere and does not throw.
    expect(() => handle.write!('x')).not.toThrow();
  });

  it('reports a command that exits non-zero as its exit code, not as an error', async () => {
    const c = await start();
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await vi.waitFor(() => expect(out.text()).toContain('connected'));
    handle.write!('exit 3\n');
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end', exitCode: 3 }));
    expect(out.signals.at(-1)).not.toHaveProperty('reason');
  });

  it('stopping a session closes the socket', async () => {
    const c = await start();
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await vi.waitFor(() => expect(server.execs).toHaveLength(1));
    void handle.stop();
    await vi.waitFor(() => expect(server.execs[0].socket.readyState).toBeGreaterThanOrEqual(2));
  });

  it('hangs up what a stopped session left running in the container, and nothing after one that ended', async () => {
    const c = await start();
    const out = collect();
    const handle = await c.exec(pod, shell, out.on);
    await handle.stop();
    expect(server.execs).toHaveLength(2);
    const [opened, hungUp] = server.execs;
    expect(hungUp).toMatchObject({ namespace: 'payments', pod: 'api-1' });
    expect(hungUp.query).toMatchObject({ container: 'api', tty: 'false' });
    // The mark the shell was started with is what the hang-up looks for.
    const mark = opened.query.command[3];
    expect(mark).toMatch(/^[0-9a-f-]{36}$/);
    expect(hungUp.query.command[3]).toBe(mark);
    expect(hungUp.query.command[2]).toContain('kill -HUP');

    const ended = await c.exec(pod, shell, out.on);
    ended.write!('exit\n');
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end', exitCode: 0 }));
    await ended.stop();
    expect(server.execs).toHaveLength(3);
  });

  it('says why it could not open when the cluster refuses', async () => {
    await start({ token: 'right' });
    client!.close();
    client = new KubeClient({ kubeconfig: server.kubeconfig('token: wrong') });
    await expect(client.exec(pod, shell, () => undefined)).rejects.toThrow(
      /Could not open a shell/
    );
  });
});

describe('exec without a terminal', () => {
  const plain = { container: 'api', command: ['echo', 'hi'], cols: 80, rows: 24, tty: false };

  it('keeps stdout and stderr apart and ends with the exit code', async () => {
    const c = await start();
    server.execScript = () => ({ stdout: 'out text\n', stderr: 'err text\n', exitCode: 2 });
    const out = collect();
    await c.exec(pod, plain, out.on);
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end', exitCode: 2 }));
    expect(out.signals).toContainEqual({ kind: 'data', data: 'out text\n', channel: 'stdout' });
    expect(out.signals).toContainEqual({ kind: 'data', data: 'err text\n', channel: 'stderr' });
    expect(server.execs[0].query).toMatchObject({
      tty: 'false',
      stdin: 'false',
      command: ['echo', 'hi']
    });
  });

  it('reports success as exit code 0 and puts no channel on a terminal shell', async () => {
    const c = await start();
    const out = collect();
    await c.exec(pod, plain, out.on);
    await vi.waitFor(() => expect(out.signals.at(-1)).toMatchObject({ kind: 'end', exitCode: 0 }));
    const shellOut = collect();
    const handle = await c.exec(
      pod,
      { ...plain, tty: undefined, command: ['/bin/sh'] },
      shellOut.on
    );
    await vi.waitFor(() => expect(shellOut.text()).toContain('connected'));
    expect(shellOut.signals.every(sig => !('channel' in sig))).toBe(true);
    handle.stop();
  });
});
