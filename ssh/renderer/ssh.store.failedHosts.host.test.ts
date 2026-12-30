// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

vi.mock('./ssh.api', () => ({
  sshApi: { closeSession: () => Promise.resolve(), onSessionStatus: () => () => {} }
}));

import { hostServerVersion, hostStatus, useSshStore } from './ssh.store';

describe('ssh.store failedHosts', () => {
  beforeEach(() => {
    useSshStore.setState({ sessions: {}, failedHosts: {} });
  });

  it('remembers a host whose login failed, though its session is dropped', () => {
    useSshStore.getState().setSessionStatus('s1', 'h1', { state: 'connecting' });
    useSshStore
      .getState()
      .setSessionStatus('s1', 'h1', { state: 'error', message: 'Authentication failed' });

    const { sessions, failedHosts } = useSshStore.getState();
    expect(sessions).toEqual({});
    expect(failedHosts).toEqual({ h1: 'Authentication failed' });
  });

  it('forgets the failure once the host logs in again, and ignores a plain close', () => {
    useSshStore.setState({ failedHosts: { h1: 'Connection refused' } });
    useSshStore.getState().setSessionStatus('s2', 'h1', { state: 'closed' });
    expect(useSshStore.getState().failedHosts).toEqual({ h1: 'Connection refused' });

    useSshStore.getState().setSessionStatus('s3', 'h1', { state: 'ready' });
    expect(useSshStore.getState().failedHosts).toEqual({});
  });
});

describe('closing a session', () => {
  it('leaves the host disconnected: main reports no status for a session that was closed on request', async () => {
    useSshStore.setState({ sessions: {}, failedHosts: {} });
    useSshStore.getState().setSessionStatus('s1', 'h1', { state: 'ready' });
    useSshStore.getState().setSessionStatus('s2', 'h2', { state: 'ready' });

    await useSshStore.getState().closeSession('s1');

    const { sessions } = useSshStore.getState();
    expect(hostStatus(sessions, 'h1')).toBe('disconnected');
    expect(hostStatus(sessions, 'h2')).toBe('connected');
  });
});

describe('hostServerVersion', () => {
  const ready = (hostId: string, serverVersion?: string) => ({
    hostId,
    status: { state: 'ready' as const, serverVersion }
  });

  it("prefers the tab's own session, then any ready session on the same host", () => {
    const sessions = {
      a: ready('h1', 'OpenSSH_9.6p1'),
      b: ready('h1', 'OpenSSH_8.0'),
      c: ready('h2')
    };
    expect(hostServerVersion(sessions, 'h1', 'b')).toBe('OpenSSH_8.0');
    expect(hostServerVersion(sessions, 'h1', 'gone')).toBe('OpenSSH_9.6p1');
    expect(hostServerVersion(sessions, 'h1')).toBe('OpenSSH_9.6p1');
  });

  it("ignores another host's session, and a session that is not ready", () => {
    const sessions = {
      a: ready('h2', 'Dropbear_2022'),
      b: { hostId: 'h1', status: { state: 'connecting' as const } }
    };
    expect(hostServerVersion(sessions, 'h1', 'a')).toBeUndefined();
    expect(hostServerVersion(sessions, 'h1')).toBeUndefined();
  });
});
