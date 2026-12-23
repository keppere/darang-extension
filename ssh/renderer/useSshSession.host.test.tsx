// @vitest-environment happy-dom
import { StrictMode, useEffect, useEffectEvent } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SshTab } from './sshTabs';

const openSession = vi.fn();
const closeSession = vi.fn(() => Promise.resolve());
const ports: MessagePort[] = [];

vi.mock('./ssh.api', () => ({
  sshApi: {
    openSession: (...args: unknown[]) => openSession(...args),
    closeSession: (...args: unknown[]) => closeSession(...(args as [])),
    attach: vi.fn(() => Promise.resolve(false))
  },
  claimSessionPort: () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port2);
    return Promise.resolve(port1);
  }
}));
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
// The tab's live session is kept on its payload; this probe has no tab in the store.
vi.mock('@host/renderer/tabs', () => ({
  readTabPayload: () => undefined,
  updateTabPayload: vi.fn()
}));

const { useSshSession } = await import('./useSshSession');

const tab: SshTab = { id: 't1', title: 'Terminal', sshHostId: 'h1' };

function Probe({ onStatus }: { onStatus: (s: string) => void }) {
  const session = useSshSession({ tab, kind: 'terminal' });
  const begin = useEffectEvent(() => void session.start());
  useEffect(() => {
    begin();
  }, []);
  onStatus(session.status.state);
  return null;
}

beforeEach(() => {
  let n = 0;
  openSession.mockReset();
  openSession.mockImplementation(
    () => new Promise(resolve => setTimeout(() => resolve({ sessionId: `s${++n}` }), 10))
  );
  ports.length = 0;
});
afterEach(cleanup);

describe('useSshSession', () => {
  it('still connects when React mounts the tab twice (StrictMode, dev builds)', async () => {
    const seen: string[] = [];
    render(
      <StrictMode>
        <Probe onStatus={s => seen.push(s)} />
      </StrictMode>
    );
    await act(() => new Promise(r => setTimeout(r, 50)));
    // The first mount's attempt is abandoned and closed; the second mount's
    // must still go ahead, and bind its port.
    expect(openSession).toHaveBeenCalledTimes(2);
    expect(closeSession).toHaveBeenCalledWith('s1');
    expect(ports).toHaveLength(1);
    ports[0].postMessage({ t: 'status', status: { state: 'ready' } });
    await act(() => new Promise(r => setTimeout(r, 20)));
    expect(seen.at(-1)).toBe('ready');
  });
});
