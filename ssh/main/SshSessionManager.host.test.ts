import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { WebContents } from 'electron';
import type { SshHostConfig, SshWorkerCommand } from '@ext/ssh/shared/types';

/** What the fake utility process records; the real one is an Electron `UtilityProcess`. */
interface FakeChildHandle extends EventEmitter {
  sent: Array<{ command: SshWorkerCommand; ports?: unknown[] }>;
  killed: boolean;
}

// ── Electron, faked ───────────────────────────────────────────

const { children, owners, knownHosts } = vi.hoisted(() => ({
  children: [] as FakeChildHandle[],
  owners: new Map<number, EventEmitter>(),
  knownHosts: { lookup: vi.fn(() => []), save: vi.fn() }
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('events');
  class FakeChild extends EventEmitter {
    sent: Array<{ command: SshWorkerCommand; ports?: unknown[] }> = [];
    killed = false;
    postMessage(command: SshWorkerCommand, ports?: unknown[]) {
      this.sent.push({ command, ports });
    }
    kill() {
      this.killed = true;
      return true;
    }
  }
  return {
    utilityProcess: {
      fork: vi.fn(() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      })
    },
    MessageChannelMain: class {
      port1 = { side: 1 };
      port2 = { side: 2 };
    },
    webContents: { fromId: (id: number) => owners.get(id) }
  };
});
vi.mock('./KnownHostsRepository', () => ({ KnownHostsRepository: knownHosts }));

import { utilityProcess } from 'electron';
import { sshSessionManager } from './SshSessionManager';

sshSessionManager.useWorkers({ fork: (_name, options) => utilityProcess.fork('', [], options) });

class FakeOwner extends EventEmitter {
  static nextId = 1;
  id = FakeOwner.nextId++;
  posted: unknown[] = [];
  statusEvents: unknown[] = [];
  constructor() {
    super();
    owners.set(this.id, this);
  }
  postMessage(channel: string, data: unknown) {
    this.posted.push({ channel, data });
  }
  send(channel: string, data: unknown) {
    if (channel === 'ssh:session-status') this.statusEvents.push(data);
  }
  isDestroyed() {
    return false;
  }
}

/** The fake stands in for the window that opened the session. */
const asOwner = (owner: FakeOwner): WebContents => owner as never;

const host = (id: string): SshHostConfig => ({
  id,
  name: id,
  kind: 'ssh',
  host: 'example.com',
  port: 22,
  user: 'ada',
  auth: { method: 'agent' }
});

const lastChild = () => children[children.length - 1];

beforeEach(() => {
  sshSessionManager.closeAll();
  children.length = 0;
});

describe('SshSessionManager', () => {
  it('runs every session on one host in the same worker, and each host in its own', () => {
    const owner = new FakeOwner();
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    sshSessionManager.openSession(host('b'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    expect(children).toHaveLength(2);
    expect(children[0].sent.filter(m => m.command.type === 'open-session')).toHaveLength(2);
  });

  it('gives a connection test its own worker, never the live one', () => {
    const owner = new FakeOwner();
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24,
      testOnly: true
    });
    expect(children).toHaveLength(2);
  });

  it('sends one end of the session channel to the worker and the other to the window', () => {
    const owner = new FakeOwner();
    const sessionId = sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    expect(lastChild().sent[0].ports).toEqual([{ side: 1 }]);
    expect(owner.posted).toEqual([{ channel: 'ssh:port', data: { sessionId } }]);
  });

  it('stops a worker once its last session has closed and it reports idle', () => {
    const owner = new FakeOwner();
    const sessionId = sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24,
      testOnly: true
    });
    const child = lastChild();
    child.emit('message', { type: 'session-status', sessionId, status: { state: 'closed' } });
    child.emit('message', { type: 'idle' });
    expect(child.killed).toBe(true);
  });

  it('keeps a worker that still has sessions, even if it reports idle', () => {
    const owner = new FakeOwner();
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    const child = lastChild();
    child.emit('message', { type: 'idle' });
    expect(child.killed).toBe(false);
  });

  it('closes a window’s sessions when the window goes away', () => {
    const owner = new FakeOwner();
    const sessionId = sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    owner.emit('destroyed');
    expect(lastChild().sent.at(-1)?.command).toEqual({ type: 'close-session', sessionId });
  });

  it('tells the window its sessions were lost when a worker dies', () => {
    const owner = new FakeOwner();
    const sessionId = sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    lastChild().emit('exit', 1);
    expect(owner.statusEvents).toEqual([
      { sessionId, hostId: 'a', status: expect.objectContaining({ state: 'closed' }) }
    ]);
    expect(sshSessionManager.attach(sessionId, asOwner(owner))).toBe(false);
  });

  it('re-points a live session at the window that reattaches it', () => {
    const first = new FakeOwner();
    const second = new FakeOwner();
    const sessionId = sshSessionManager.openSession(host('a'), asOwner(first), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    expect(sshSessionManager.attach(sessionId, asOwner(second))).toBe(true);
    expect(second.posted).toEqual([{ channel: 'ssh:port', data: { sessionId } }]);

    lastChild().emit('message', { type: 'session-status', sessionId, status: { state: 'ready' } });
    expect(second.statusEvents).toHaveLength(1);
    expect(first.statusEvents).toHaveLength(0);
  });

  it('answers the worker’s known-hosts lookups from the local database', () => {
    const owner = new FakeOwner();
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    const child = lastChild();
    child.emit('message', {
      type: 'known-hosts-lookup',
      requestId: 'r1',
      host: 'example.com',
      port: 22
    });
    expect(knownHosts.lookup).toHaveBeenCalledWith('example.com', 22);
    expect(child.sent.at(-1)?.command).toEqual({
      type: 'known-hosts',
      requestId: 'r1',
      entries: []
    });
  });

  it('closes every session of a deleted host', () => {
    const owner = new FakeOwner();
    const a1 = sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    sshSessionManager.openSession(host('b'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    sshSessionManager.closeHost('a');
    expect(children[0].sent.at(-1)?.command).toEqual({ type: 'close-session', sessionId: a1 });
    expect(children[1].sent.some(m => m.command.type === 'close-session')).toBe(false);
  });
});

describe('SshSessionManager: agent sessions', () => {
  const sentOf = (type: string) =>
    lastChild()
      .sent.map(m => m.command)
      .filter((c: SshWorkerCommand) => c.type === type);

  it('shares the host worker with the tabs and resolves once the worker says it opened', async () => {
    const owner = new FakeOwner();
    sshSessionManager.openSession(host('a'), asOwner(owner), {
      kind: 'terminal',
      cols: 80,
      rows: 24
    });
    const opening = sshSessionManager.openAgentSession(host('a'));
    expect(children).toHaveLength(1);
    const [open] = sentOf('agent-open') as Extract<SshWorkerCommand, { type: 'agent-open' }>[];
    lastChild().emit('message', {
      type: 'agent-opened',
      sessionId: open.sessionId,
      outcome: { ok: true }
    });
    await expect(opening).resolves.toBe(open.sessionId);
  });

  it('rejects with the typed reason when the worker could not open it', async () => {
    const opening = sshSessionManager.openAgentSession(host('a'));
    const [open] = sentOf('agent-open') as Extract<SshWorkerCommand, { type: 'agent-open' }>[];
    lastChild().emit('message', {
      type: 'agent-opened',
      sessionId: open.sessionId,
      outcome: { ok: false, kind: 'needs-user', error: 'host key not trusted' }
    });
    await expect(opening).rejects.toMatchObject({
      name: 'Error',
      kind: 'needs-user',
      message: 'host key not trusted'
    });
  });

  async function openAgent() {
    const opening = sshSessionManager.openAgentSession(host('a'));
    const [open] = sentOf('agent-open') as Extract<SshWorkerCommand, { type: 'agent-open' }>[];
    lastChild().emit('message', {
      type: 'agent-opened',
      sessionId: open.sessionId,
      outcome: { ok: true }
    });
    return opening;
  }

  it('routes a request to the worker and its response back', async () => {
    const sessionId = await openAgent();
    const pending = sshSessionManager.agentRequest(sessionId, { op: 'stat', path: '/etc' });
    const [req] = sentOf('agent-request') as Extract<SshWorkerCommand, { type: 'agent-request' }>[];
    expect(req).toMatchObject({ sessionId, request: { op: 'stat', path: '/etc' } });
    lastChild().emit('message', {
      type: 'agent-response',
      requestId: req.requestId,
      outcome: { ok: true, result: { exists: false, path: '/etc' } }
    });
    await expect(pending).resolves.toEqual({
      ok: true,
      result: { exists: false, path: '/etc' }
    });
  });

  it('tells the worker to stop a request whose signal aborts', async () => {
    const sessionId = await openAgent();
    const controller = new AbortController();
    void sshSessionManager.agentRequest(
      sessionId,
      { op: 'exec', command: 'sleep 9', timeoutMs: 9_000, maxBytes: 10 },
      controller.signal
    );
    const [req] = sentOf('agent-request') as Extract<SshWorkerCommand, { type: 'agent-request' }>[];
    controller.abort();
    expect(sentOf('agent-abort')).toEqual([{ type: 'agent-abort', requestId: req.requestId }]);
  });

  it('answers closed for an unknown session, and for requests pending when the worker dies', async () => {
    await expect(sshSessionManager.agentRequest('nope', { op: 'monitor' })).resolves.toMatchObject({
      ok: false,
      code: 'closed'
    });

    const sessionId = await openAgent();
    const pending = sshSessionManager.agentRequest(sessionId, { op: 'monitor' });
    lastChild().emit('exit', 1);
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'closed' });
  });

  it('rejects a pending open when the worker dies, and closes agent sessions with the host', async () => {
    const dying = sshSessionManager.openAgentSession(host('a'));
    lastChild().emit('exit', 1);
    await expect(dying).rejects.toMatchObject({ kind: 'unreachable' });

    const sessionId = await openAgent();
    sshSessionManager.closeHost('a');
    expect(sentOf('close-session')).toEqual([{ type: 'close-session', sessionId }]);
  });

  it('never hands a headless session to a window', async () => {
    const sessionId = await openAgent();
    expect(sshSessionManager.attach(sessionId, asOwner(new FakeOwner()))).toBe(false);
  });
});
