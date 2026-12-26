import { EventEmitter } from 'node:events';
import type { UtilityProcess } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ExtensionIpc } from '@host/main/ipc';

const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock('@host/main/ipcEvents', () => ({ broadcast }));

import { registerMockHandlers } from './mockHandlers';

/** A process whose servers start at once. */
class FakeProcess extends EventEmitter {
  readonly kill = vi.fn(() => true);
  postMessage({ type, serverId }: { type: string; serverId: number }): void {
    if (type === 'start') this.emit('message', { type: 'started', serverId, port: 4100 });
  }
}

const REQUEST = { collectionId: 'c', delayMs: 0, allowsWebPages: false, routes: [] };

function register() {
  const handlers = new Map<string, (request: unknown, event: unknown) => Promise<unknown>>();
  const child = new FakeProcess();
  const fork = vi.fn(() => child as unknown as UtilityProcess);
  const ipc = {
    handle: (channel: string, handler: (request: unknown, event: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  };
  const mocks = registerMockHandlers(ipc as unknown as ExtensionIpc, fork);
  const sender = new EventEmitter();
  const call = (channel: string, request: unknown) => handlers.get(channel)?.(request, { sender });
  return { call, child, fork, sender, mocks };
}

beforeEach(() => broadcast.mockClear());

it('starts no process before a server is asked for, and refuses what it cannot read', async () => {
  const { call, fork } = register();
  expect(await call('http:mock-status', { collectionId: 'c' })).toMatchObject({
    state: { kind: 'off' }
  });
  await expect(call('http:mock-start', { ...REQUEST, port: 80 })).rejects.toThrow('from 1024');
  await expect(call('http:mock-stop', {})).rejects.toThrow('cannot read');
  expect(fork).not.toHaveBeenCalled();
});

it.each(['did-navigate', 'render-process-gone', 'destroyed'])(
  'ends the servers of a window at %s',
  async event => {
    const { call, child, sender } = register();
    await call('http:mock-start', REQUEST);
    expect(await call('http:mock-status', { collectionId: 'c' })).toMatchObject({
      state: { kind: 'running', port: 4100 }
    });
    expect(child.kill).not.toHaveBeenCalled();
    sender.emit(event);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenLastCalledWith('http:mock-changed', { collectionId: 'c' });
    expect(await call('http:mock-status', { collectionId: 'c' })).toEqual({
      state: { kind: 'off' },
      log: []
    });
  }
);
