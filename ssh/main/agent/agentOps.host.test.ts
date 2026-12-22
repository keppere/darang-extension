import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'ssh2';
import { AgentOpError, runExec, sampleMonitor, sftpError } from './agentOps';

/** An exec channel as ssh2 hands it to the callback. */
class FakeChannel extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly signals: string[] = [];
  closed = false;
  written = '';
  signal(name: string) {
    this.signals.push(name);
  }
  close() {
    this.closed = true;
  }
  end(data?: string) {
    this.written += data ?? '';
  }
}

function fakeClient(channel: FakeChannel, error?: Error) {
  const commands: string[] = [];
  const client = {
    exec: (command: string, cb: (err: Error | undefined, stream?: FakeChannel) => void) => {
      commands.push(command);
      queueMicrotask(() => (error ? cb(error) : cb(undefined, channel)));
    }
  } as unknown as Pick<Client, 'exec'>;
  return { client, commands };
}

const LIMITS = { timeoutMs: 5_000, maxBytes: 1_000 };
const flush = () => new Promise<void>(resolve => queueMicrotask(resolve));

describe('runExec', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('returns stdout, stderr and the exit code of a command that finishes', async () => {
    const channel = new FakeChannel();
    const { client, commands } = fakeClient(channel);
    const run = runExec(client, 'ls /tmp', LIMITS);
    await flush();
    channel.emit('data', Buffer.from('a\nb\n'));
    channel.stderr.emit('data', Buffer.from('warn'));
    channel.emit('exit', 2);
    channel.emit('close', 2);
    const result = await run;
    expect(commands).toEqual(['ls /tmp']);
    expect(result).toMatchObject({
      stdout: 'a\nb\n',
      stderr: 'warn',
      exitCode: 2,
      timedOut: false,
      aborted: false,
      truncated: { stdout: false, stderr: false },
      bytes: { stdout: 4, stderr: 4 }
    });
  });

  it('reads the exit code from the exit event when close carries none', async () => {
    const channel = new FakeChannel();
    const run = runExec(fakeClient(channel).client, 'true', LIMITS);
    await flush();
    channel.emit('exit', 0);
    channel.emit('close');
    expect((await run).exitCode).toBe(0);
  });

  it('reports a signal death with no exit code', async () => {
    const channel = new FakeChannel();
    const run = runExec(fakeClient(channel).client, 'sleep 99', LIMITS);
    await flush();
    channel.emit('exit', null, 'SEGV');
    channel.emit('close');
    expect(await run).toMatchObject({ exitCode: null, signal: 'SEGV' });
  });

  it('cuts each stream at maxBytes on its own, keeps counting, and says which was cut', async () => {
    const channel = new FakeChannel();
    const run = runExec(fakeClient(channel).client, 'noisy', { timeoutMs: 5_000, maxBytes: 10 });
    await flush();
    channel.emit('data', Buffer.from('0123456789'));
    channel.emit('data', Buffer.from('more than the cap'));
    channel.stderr.emit('data', Buffer.from('short'));
    channel.emit('close', 0);
    const result = await run;
    expect(result.stdout).toBe('0123456789');
    expect(result.stderr).toBe('short');
    expect(result.truncated).toEqual({ stdout: true, stderr: false });
    expect(result.bytes).toEqual({ stdout: 27, stderr: 5 });
  });

  it('does not end a truncated stream in half a character', async () => {
    const channel = new FakeChannel();
    const run = runExec(fakeClient(channel).client, 'utf8', { timeoutMs: 5_000, maxBytes: 4 });
    await flush();
    // "ab" + a 3-byte character: the cap falls inside it.
    channel.emit('data', Buffer.from('ab€'));
    channel.emit('close', 0);
    const result = await run;
    expect(result.stdout).toBe('ab');
    expect(result.truncated.stdout).toBe(true);
  });

  it('times out: signals KILL, closes the channel and does not wait for a close event', async () => {
    const channel = new FakeChannel();
    const run = runExec(fakeClient(channel).client, 'sleep 1000', {
      timeoutMs: 2_000,
      maxBytes: 100
    });
    await flush();
    channel.emit('data', Buffer.from('partial'));
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await run;
    expect(result).toMatchObject({
      stdout: 'partial',
      exitCode: null,
      timedOut: true,
      aborted: false
    });
    expect(channel.signals).toEqual(['KILL']);
    expect(channel.closed).toBe(true);
  });

  it('stops when the signal aborts, with what it had so far', async () => {
    const channel = new FakeChannel();
    const controller = new AbortController();
    const run = runExec(fakeClient(channel).client, 'tail -f x', LIMITS, controller.signal);
    await flush();
    channel.emit('data', Buffer.from('line 1\n'));
    controller.abort();
    const result = await run;
    expect(result).toMatchObject({ stdout: 'line 1\n', aborted: true, timedOut: false });
    expect(channel.signals).toEqual(['KILL']);
    expect(channel.closed).toBe(true);
  });

  it('does not run anything when the signal is already aborted', async () => {
    const channel = new FakeChannel();
    const { client, commands } = fakeClient(channel);
    const controller = new AbortController();
    controller.abort();
    const result = await runExec(client, 'rm -rf /', LIMITS, controller.signal);
    expect(result.aborted).toBe(true);
    expect(commands).toEqual([]);
  });

  it('closes a channel that opens after the deadline', async () => {
    const channel = new FakeChannel();
    let open: (() => void) | undefined;
    const client = {
      exec: (_c: string, cb: (err: Error | undefined, stream?: FakeChannel) => void) => {
        open = () => cb(undefined, channel);
      }
    } as unknown as Pick<Client, 'exec'>;
    const run = runExec(client, 'slow open', { timeoutMs: 1_000, maxBytes: 100 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await run).timedOut).toBe(true);
    open?.();
    expect(channel.closed).toBe(true);
  });

  it('rejects with a typed error when the channel cannot open', async () => {
    const channel = new FakeChannel();
    const run = runExec(
      fakeClient(channel, new Error('Channel open failure: administratively prohibited')).client,
      'x',
      LIMITS
    );
    const caught = await run.catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(AgentOpError);
    expect((caught as AgentOpError).code).toBe('failed');
    expect((caught as AgentOpError).message).toMatch(/MaxSessions/);
  });
});

describe('sampleMonitor', () => {
  it('reports unsupported for a server without /proc/stat', async () => {
    const channel = new FakeChannel();
    const run = sampleMonitor(fakeClient(channel).client);
    await flush();
    channel.emit('data', Buffer.from('@@UNSUPPORTED\n'));
    expect(await run).toEqual({ unsupported: true, message: expect.stringContaining('Linux') });
    expect(channel.closed).toBe(true);
    expect(channel.written).toContain('sleep 1');
  });

  it('fails when the shell ends before a sample, with the last stderr line', async () => {
    const channel = new FakeChannel();
    const run = sampleMonitor(fakeClient(channel).client);
    await flush();
    channel.stderr.emit('data', Buffer.from('This account is currently not available.\n'));
    channel.emit('close');
    await expect(run).rejects.toMatchObject({
      code: 'failed',
      message: expect.stringContaining('not available')
    });
  });

  it('stops when aborted', async () => {
    const channel = new FakeChannel();
    const controller = new AbortController();
    const run = sampleMonitor(fakeClient(channel).client, controller.signal);
    await flush();
    controller.abort();
    await expect(run).rejects.toMatchObject({ code: 'closed' });
    expect(channel.closed).toBe(true);
  });
});

describe('sftpError', () => {
  it('maps the status codes to typed errors and keeps the path in the message', () => {
    expect(sftpError({ code: 2 }, '/x')).toMatchObject({ code: 'not-found' });
    expect(sftpError({ code: 3 }, '/x').message).toContain('/x');
    expect(sftpError({ code: 3 }, '/x')).toMatchObject({ code: 'permission-denied' });
    expect(sftpError(new Error('Failure'), '/x')).toMatchObject({ code: 'failed' });
  });
});
