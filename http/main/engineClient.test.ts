import { EventEmitter } from 'node:events';
import type { UtilityProcess } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { EngineCommand } from './engine/protocol';
import { createEngineClient } from './engineClient';

class FakeProcess extends EventEmitter {
  readonly posted: EngineCommand[] = [];
  readonly kill = vi.fn(() => true);
  postMessage(command: EngineCommand): void {
    this.posted.push(command);
  }
}

function client() {
  const processes: FakeProcess[] = [];
  const removeFolder = vi.fn();
  const log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
  const engine = createEngineClient({
    fork: () => {
      const child = new FakeProcess();
      processes.push(child);
      return child as unknown as UtilityProcess;
    },
    newBodyFolder: () => `/bodies/${processes.length + 1}`,
    removeFolder,
    log
  });
  return { engine, processes, removeFolder };
}
const read = { replyId: 'r', start: 0, length: 1 };

describe('createEngineClient', () => {
  it('starts the process with the first call, and matches answers to calls', async () => {
    const { engine, processes } = client();
    engine.cancel('nothing');
    expect(processes).toHaveLength(0);
    const first = engine.call('read', read);
    const second = engine.call('read', read);
    expect(processes).toHaveLength(1);
    expect(processes[0].posted[0]).toEqual({ type: 'start', bodyFolder: '/bodies/1' });
    processes[0].emit('message', { id: 1, ok: true, result: 'second' });
    processes[0].emit('message', { id: 0, ok: false, message: 'gone' });
    await expect(first).rejects.toThrow('gone');
    await expect(second).resolves.toBe('second');
  });

  it('fails what was running when the process ends, and starts another', async () => {
    const { engine, processes, removeFolder } = client();
    const running = engine.call('read', read);
    processes[0].emit('exit', 1);
    await expect(running).rejects.toThrow('ended');
    expect(removeFolder).toHaveBeenCalledWith('/bodies/1');
    void engine.call('read', read);
    expect(processes[1].posted[0]).toEqual({ type: 'start', bodyFolder: '/bodies/2' });
  });

  it('removes the bodies at once when closed, and keeps the new process when the old one ends late', async () => {
    const { engine, processes, removeFolder } = client();
    const running = engine.call('read', read);
    engine.close();
    expect(removeFolder).toHaveBeenCalledWith('/bodies/1');
    await expect(running).rejects.toThrow('stopped');
    void engine.call('read', read);
    processes[0].emit('exit', 0);
    engine.cancel('x');
    expect(processes).toHaveLength(2);
    expect(processes[1].posted.at(-1)).toEqual({ type: 'cancel', sendId: 'x' });
    engine.forgetCookies('e', 'c');
    expect(processes[1].posted.at(-1)).toEqual({
      type: 'forget-cookies',
      jarId: 'e',
      cookieId: 'c'
    });
  });
});
