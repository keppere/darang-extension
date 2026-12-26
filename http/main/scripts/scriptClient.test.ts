import { EventEmitter } from 'node:events';
import type { UtilityProcess } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScriptInput } from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { createScriptClient } from './scriptClient';

class FakeProcess extends EventEmitter {
  readonly posted: ScriptInput[] = [];
  readonly kill = vi.fn(() => true);
  postMessage(input: ScriptInput): void {
    this.posted.push(input);
  }
  ready(): void {
    this.emit('message', { type: 'ready' });
  }
  /** Ends the script that was sent last, with a log entry to tell it by. */
  end(text: string): void {
    const logs = [{ level: 'log', text }];
    this.emit('message', { type: 'outcome', outcome: { ...OK, logs } });
  }
}

const OK = { status: 'ok', variables: [], request: { headers: [] }, checks: [], logs: [] };

const script = (code: string): ScriptInput => ({
  phase: 'before',
  code,
  request: { method: 'GET', url: 'https://a.test', headers: [] },
  variables: [],
  secretNames: []
});

function client(fork?: () => UtilityProcess) {
  const processes: FakeProcess[] = [];
  const log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
  const scripts = createScriptClient({
    fork:
      fork ??
      (() => {
        const child = new FakeProcess();
        processes.push(child);
        return child as unknown as UtilityProcess;
      }),
    log
  });
  return { scripts, processes };
}

const failedWith = (message: string) => ({
  status: 'failed',
  message: expect.stringContaining(message),
  checks: [],
  logs: []
});

describe('createScriptClient', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('starts one process with the first script, and sends one at a time once it is ready', async () => {
    const { scripts, processes } = client();
    expect(processes).toHaveLength(0);
    const first = scripts.run(script('1'));
    const second = scripts.run(script('2'));
    const [child] = processes;
    expect(child.posted).toEqual([]);
    child.ready();
    expect(child.posted.map(({ code }) => code)).toEqual(['1']);
    child.end('first');
    expect(child.posted.map(({ code }) => code)).toEqual(['1', '2']);
    child.end('second');
    await expect(first).resolves.toMatchObject({ logs: [{ text: 'first' }] });
    await expect(second).resolves.toMatchObject({ logs: [{ text: 'second' }] });
    expect(processes).toHaveLength(1);
  });

  it('ends a process that does not stop its script, and starts another for the next', async () => {
    const { scripts, processes } = client();
    const endless = scripts.run(script('1'));
    const next = scripts.run(script('2'));
    // The time to start is not the script's.
    vi.advanceTimersByTime(20_000);
    processes[0].ready();
    vi.advanceTimersByTime(SCRIPT_LIMITS.timeMs);
    expect(processes[0].kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(processes[0].kill).toHaveBeenCalledOnce();
    await expect(endless).resolves.toEqual(failedWith('more than 5 seconds'));
    processes[0].end('too late');
    processes[0].emit('exit', 0);
    processes[1].ready();
    processes[1].end('second');
    await expect(next).resolves.toMatchObject({ logs: [{ text: 'second' }] });
  });

  it('gives up on a process that does not start', async () => {
    const { scripts, processes } = client();
    const run = scripts.run(script('1'));
    vi.advanceTimersByTime(30_000);
    await expect(run).resolves.toEqual(failedWith('did not start'));
    expect(processes[0].kill).toHaveBeenCalledOnce();
    const none = client(() => {
      throw new Error('no such worker');
    });
    await expect(none.scripts.run(script('1'))).resolves.toEqual(failedWith('did not start'));
  });

  it('fails the script a process ended with, and starts another for the next', async () => {
    const { scripts, processes } = client();
    const crashed = scripts.run(script('1'));
    processes[0].ready();
    expect(() => processes[0].emit('error', 'FatalError', '', '')).not.toThrow();
    processes[0].emit('exit', 5);
    await expect(crashed).resolves.toEqual(failedWith('ended'));
    expect(processes).toHaveLength(1);
    void scripts.run(script('2'));
    expect(processes).toHaveLength(2);
  });

  it.each([
    ['an outcome with a field more', { type: 'outcome', outcome: { ...OK, more: 1 } }],
    ['another message', { type: 'read-file', path: '/etc/passwd' }],
    ['ready again', { type: 'ready' }],
    ['no object', 'outcome']
  ])('ends a process that sends %s', async (_, message) => {
    const { scripts, processes } = client();
    const run = scripts.run(script('1'));
    processes[0].ready();
    processes[0].emit('message', message);
    await expect(run).resolves.toEqual(failedWith('did something it cannot do'));
    expect(processes[0].kill).toHaveBeenCalledOnce();
  });

  it('ends a process that answers what nobody asked', async () => {
    const { scripts, processes } = client();
    const run = scripts.run(script('1'));
    processes[0].ready();
    processes[0].end('one');
    await run;
    processes[0].end('two');
    expect(processes[0].kill).toHaveBeenCalledOnce();
  });

  it('stops at once when aborted, before, while waiting and during a run', async () => {
    const { scripts, processes } = client();
    const reason = new Error('cancelled');
    await expect(scripts.run(script('0'), AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(processes).toHaveLength(0);

    const [during, inQueue] = [new AbortController(), new AbortController()];
    const running = scripts.run(script('1'), during.signal);
    const queued = scripts.run(script('2'), inQueue.signal);
    const last = scripts.run(script('3'));
    processes[0].ready();
    inQueue.abort(reason);
    await expect(queued).rejects.toBe(reason);
    expect(processes[0].kill).not.toHaveBeenCalled();
    during.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(processes[0].kill).toHaveBeenCalledOnce();
    processes[1].ready();
    expect(processes[1].posted.map(({ code }) => code)).toEqual(['3']);
    processes[1].end('third');
    await expect(last).resolves.toMatchObject({ status: 'ok' });
  });

  it('starts no process for scripts that one signal stops together', async () => {
    const { scripts, processes } = client();
    const controller = new AbortController();
    const running = ['1', '2', '3'].map(code => scripts.run(script(code), controller.signal));
    const other = scripts.run(script('other'));
    controller.abort();
    for (const run of running) await expect(run).rejects.toThrow('aborted');
    expect(processes).toHaveLength(2);
    processes[1].ready();
    expect(processes[1].posted.map(({ code }) => code)).toEqual(['other']);
    processes[1].end('done');
    await expect(other).resolves.toMatchObject({ status: 'ok' });
  });

  it('ends a process that had not begun when its script was stopped', async () => {
    const { scripts, processes } = client();
    const controller = new AbortController();
    const running = scripts.run(script('1'), controller.signal);
    controller.abort();
    await expect(running).rejects.toThrow('aborted');
    processes[0].kill.mockClear();
    processes[0].emit('spawn');
    expect(processes[0].kill).toHaveBeenCalledOnce();
  });

  it('fails a script that cannot be handed over, and goes on', async () => {
    const { scripts, processes } = client();
    const first = scripts.run(script('1'));
    const second = scripts.run(script('2'));
    vi.spyOn(processes[0], 'postMessage').mockImplementation(() => {
      throw new Error('gone');
    });
    processes[0].ready();
    await expect(first).resolves.toEqual(failedWith('could not be run'));
    processes[1].ready();
    processes[1].end('done');
    await expect(second).resolves.toMatchObject({ status: 'ok' });
  });

  it('forgets a signal when its script has ended', async () => {
    const { scripts, processes } = client();
    const controller = new AbortController();
    const run = scripts.run(script('1'), controller.signal);
    processes[0].ready();
    processes[0].end('one');
    await run;
    controller.abort();
    expect(processes[0].kill).not.toHaveBeenCalled();
  });

  it('ends an idle process, and not one that got more to do', async () => {
    const { scripts, processes } = client();
    void scripts.run(script('1'));
    processes[0].ready();
    processes[0].end('one');
    vi.advanceTimersByTime(59_000);
    void scripts.run(script('2'));
    vi.advanceTimersByTime(2_000);
    expect(processes[0].kill).not.toHaveBeenCalled();
    processes[0].end('two');
    vi.advanceTimersByTime(60_000);
    expect(processes[0].kill).toHaveBeenCalledOnce();
    void scripts.run(script('3'));
    expect(processes).toHaveLength(2);
  });

  it('rejects everything when closed', async () => {
    const { scripts, processes } = client();
    const runs = [scripts.run(script('1')), scripts.run(script('2'))];
    processes[0].ready();
    scripts.close();
    for (const run of runs) await expect(run).rejects.toThrow('stopped');
    expect(processes[0].kill).toHaveBeenCalledOnce();
  });

  it('sends no code and no body that is too long', async () => {
    const { scripts, processes } = client();
    const long = 'x'.repeat(SCRIPT_LIMITS.code + 1);
    await expect(scripts.run(script(long))).resolves.toEqual(failedWith('262,144 characters'));
    expect(processes).toHaveLength(0);
    const body = { text: 'x'.repeat(SCRIPT_LIMITS.body + 1) };
    const reply = { status: 200, statusText: '', headers: [], timeMs: 1, body };
    void scripts.run({ ...script('1'), phase: 'after', reply });
    processes[0].ready();
    expect(processes[0].posted[0]).toMatchObject({
      reply: { body: { problem: expect.stringContaining('too long') } }
    });
  });
});
