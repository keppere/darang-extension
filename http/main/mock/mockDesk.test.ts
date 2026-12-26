import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { UtilityProcess } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import type { MockCommand, MockMessage, MockStart } from '@ext/http/shared/mock/mock.types';
import { MockDesk } from './mockDesk';
import { createMockHost } from './mockHost';

const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

/** The process, with real servers in this one. Messages take a turn, as between processes. */
class FakeProcess extends EventEmitter {
  private isAlive = true;
  readonly posted: MockCommand[] = [];
  private readonly handle = createMockHost((message: MockMessage) =>
    setImmediate(() => this.isAlive && this.emit('message', message))
  );
  readonly kill = vi.fn(() => {
    if (this.isAlive) this.die();
    return true;
  });
  postMessage(command: MockCommand): void {
    this.posted.push(command);
    if (this.isAlive) setImmediate(() => void this.handle(command));
  }
  die(): void {
    this.isAlive = false;
    for (const command of this.posted) {
      if (command.type === 'start') {
        void this.handle({ type: 'stop', serverId: command.serverId });
      }
    }
    this.emit('exit', 1);
  }
}

const desks: MockDesk[] = [];
afterEach(() => {
  for (const desk of desks.splice(0)) desk.closeAll();
});

function make() {
  const processes: FakeProcess[] = [];
  const onChange = vi.fn();
  const desk = new MockDesk({
    fork() {
      const child = new FakeProcess();
      processes.push(child);
      return child as unknown as UtilityProcess;
    },
    onChange,
    log: silent
  });
  desks.push(desk);
  return { desk, processes, onChange };
}

const start = (collectionId: string, more: Partial<MockStart> = {}): MockStart => ({
  collectionId,
  delayMs: 0,
  allowsWebPages: false,
  routes: [
    {
      requestId: 'r',
      method: 'GET',
      path: '/',
      query: [],
      examples: [{ id: 'e', name: 'Hello', status: 200, statusText: '', headers: [] }]
    }
  ],
  ...more
});
const portOf = (desk: MockDesk, collectionId: string): number => {
  const { state } = desk.status(collectionId);
  if (state.kind !== 'running') throw new Error(`It is ${state.kind}.`);
  return state.port;
};
const get = (port: number, path = '/') =>
  new Promise<number | undefined>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, agent: false }, reply => {
        reply.resume();
        resolve(reply.statusCode);
      })
      .on('error', reject);
  });

it('has one process for the servers of all collections, until the last stops', async () => {
  const { desk, processes } = make();
  expect(desk.status('a')).toEqual({ state: { kind: 'off' }, log: [] });
  await Promise.all([desk.start(start('a')), desk.start(start('b'))]);
  expect(processes).toHaveLength(1);
  await expect(desk.start(start('a'))).rejects.toThrow('running already');
  expect(await get(portOf(desk, 'a'))).toBe(200);
  await vi.waitFor(() =>
    expect(desk.status('a').log).toMatchObject([
      { path: '/', result: { kind: 'example', name: 'Hello' } }
    ])
  );
  expect(desk.status('b').log).toEqual([]);

  const port = portOf(desk, 'a');
  await desk.stop('a');
  await expect(get(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  expect(desk.status('a')).toMatchObject({ state: { kind: 'off' }, log: [{ path: '/' }] });
  expect(processes[0].kill).not.toHaveBeenCalled();
  expect(await get(portOf(desk, 'b'))).toBe(200);
  await desk.stop('b');
  expect(processes[0].kill).toHaveBeenCalled();
});

it('keeps the last 200 requests', async () => {
  const { desk } = make();
  await desk.start(start('a'));
  const port = portOf(desk, 'a');
  for (let round = 0; round < 21; round++) {
    await Promise.all(Array.from({ length: 10 }, () => get(port)));
  }
  await get(port, '/last');
  await vi.waitFor(() => expect(desk.status('a').log.at(-1)?.path).toBe('/last'));
  expect(desk.status('a').log).toHaveLength(200);
  const ids = desk.status('a').log.map(({ id }) => id);
  expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b));
});

it('says plainly that a port is in use, and can start again', async () => {
  const { desk } = make();
  await desk.start(start('a'));
  const port = portOf(desk, 'a');
  await expect(desk.start(start('b', { port }))).rejects.toThrow(`Port ${port} is in use`);
  expect(desk.status('b').state).toEqual({ kind: 'off' });
  // The port is asked for while the server before it still closes.
  void desk.stop('a');
  await desk.start(start('a', { port }));
  expect(portOf(desk, 'a')).toBe(port);
});

it('stops one that is only starting', async () => {
  const { desk } = make();
  const starting = desk.start(start('a'));
  const failed = expect(starting).rejects.toThrow('stopped before it began');
  await desk.stop('a');
  await failed;
  expect(desk.status('a').state).toEqual({ kind: 'off' });

  await desk.start(start('a'));
  void desk.stop('a');
  const second = expect(desk.start(start('a'))).rejects.toThrow('stopped before it began');
  await desk.stop('a');
  await second;
  expect(desk.status('a').state).toEqual({ kind: 'off' });
});

it('leaves no process behind when a start is taken back while the one before ends', async () => {
  const { desk, processes } = make();
  await desk.start(start('a'));
  void desk.stop('a');
  const second = expect(desk.start(start('a'))).rejects.toThrow('stopped before it began');
  void desk.stop('a');
  await second;
  await vi.waitFor(() => expect(processes[0].kill).toHaveBeenCalled());
});

it('starts in a new process when the old one ends with the server before', async () => {
  const { desk, processes } = make();
  await desk.start(start('a'));
  void desk.stop('a');
  const second = desk.start(start('a'));
  processes[0].die();
  await second;
  expect(processes).toHaveLength(2);
  expect(await get(portOf(desk, 'a'))).toBe(200);
});

it('keeps the last requests of a server for the one that follows at once', async () => {
  const { desk } = make();
  await desk.start(start('a'));
  await get(portOf(desk, 'a'), '/last');
  void desk.stop('a');
  await desk.start(start('a'));
  expect(desk.status('a').log.map(({ path }) => path)).toEqual(['/last']);
});

it('says so when the process ends, and starts another', async () => {
  const { desk, processes, onChange } = make();
  await desk.start(start('a'));
  onChange.mockClear();
  processes[0].die();
  expect(onChange).toHaveBeenCalledWith('a');
  expect(desk.status('a').state).toMatchObject({
    kind: 'ended',
    message: expect.stringContaining('ended')
  });
  await desk.start(start('a'));
  expect(processes).toHaveLength(2);
  expect(await get(portOf(desk, 'a'))).toBe(200);
});

it('ends everything and forgets the logs when the workspace changes', async () => {
  const { desk, processes, onChange } = make();
  await desk.start(start('a'));
  const port = portOf(desk, 'a');
  await get(port);
  const pending = expect(desk.start(start('b'))).rejects.toThrow('stopped before it began');
  onChange.mockClear();
  desk.closeAll();
  await pending;
  expect(processes[0].kill).toHaveBeenCalledOnce();
  expect(onChange.mock.calls).toEqual([['a'], ['b']]);
  expect(desk.status('a')).toEqual({ state: { kind: 'off' }, log: [] });
});

it('runs 10 at most', async () => {
  const { desk } = make();
  await Promise.all(Array.from({ length: 10 }, (_, index) => desk.start(start(`c${index}`))));
  await expect(desk.start(start('one more'))).rejects.toThrow('10 mock servers are running');
});
