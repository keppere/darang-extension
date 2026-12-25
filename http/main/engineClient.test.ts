import { EventEmitter } from 'node:events';
import type { UtilityProcess } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { EngineCommand, TunnelRequest } from './engine/protocol';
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
  const remove = vi.fn();
  const desk = { onRequest: vi.fn(), closeAll: vi.fn() };
  const log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
  const engine = createEngineClient({
    fork: () => {
      const child = new FakeProcess();
      processes.push(child);
      return child as unknown as UtilityProcess;
    },
    newBodyFolder: () => `/bodies/${processes.length + 1}`,
    remove,
    openDesk: post => {
      desk.onRequest.mockImplementation(({ dialId }: TunnelRequest) => post({ dialId }));
      return desk;
    },
    onLive: vi.fn(),
    log
  });
  return { engine, processes, remove, desk };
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
    const { engine, processes, remove } = client();
    const running = engine.call('read', read);
    processes[0].emit('exit', 1);
    await expect(running).rejects.toThrow('ended');
    expect(remove).toHaveBeenCalledWith('/bodies/1');
    void engine.call('read', read);
    expect(processes[1].posted[0]).toEqual({ type: 'start', bodyFolder: '/bodies/2' });
  });

  it('passes on what the process asks of tunnels, and gives them back when it ends or is closed', () => {
    const { engine, processes, desk } = client();
    void engine.call('read', read).catch(() => undefined);
    processes[0].emit('message', { type: 'hang-up', dialId: 7 });
    expect(processes[0].posted.at(-1)).toEqual({ type: 'tunnel', dialId: 7 });
    processes[0].emit('exit', 1);
    expect(desk.closeAll).toHaveBeenCalledTimes(1);
    void engine.call('read', read).catch(() => undefined);
    engine.close();
    expect(desk.closeAll).toHaveBeenCalledTimes(2);
  });

  it.each(['closed', 'ended'])('removes an unfinished download when it is %s', how => {
    const { engine, processes, remove } = client();
    void engine.call('read', read).catch(() => undefined);
    const tell = (path: string, isDone: boolean) =>
      processes[0].emit('message', { type: 'partial-file', path, isDone });
    tell('/home/me/whole.part', false);
    tell('/home/me/half.part', false);
    tell('/home/me/whole.part', true);
    if (how === 'closed') engine.close();
    else processes[0].emit('exit', 1);
    expect(remove.mock.calls).toEqual([['/bodies/1'], ['/home/me/half.part']]);
  });

  it('removes the bodies at once when closed, and keeps the new process when the old one ends late', async () => {
    const { engine, processes, remove } = client();
    const running = engine.call('read', read);
    engine.close();
    expect(remove).toHaveBeenCalledWith('/bodies/1');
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
