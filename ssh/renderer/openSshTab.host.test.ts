// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { nextTitle, openSshTab } from './openSshTab';
import { readRecentConnectionIds } from '@host/renderer/recentConnections';
import { useSshStore } from './ssh.store';
import type { SshHostConfig } from '@ext/ssh/shared/types';

vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('./ssh.api', () => ({ sshApi: {} }));
const openTab = vi.fn((): string | null => 'tab-1');
vi.mock('@host/renderer/tabs', () => ({
  openTab: () => openTab(),
  listTabs: () => [],
  focusTab: vi.fn()
}));

describe('nextTitle', () => {
  it('uses the bare name first, then the lowest free number', () => {
    expect(nextTitle('Terminal', [])).toBe('Terminal');
    expect(nextTitle('Terminal', ['Terminal'])).toBe('Terminal 2');
    expect(nextTitle('Terminal', ['Terminal', 'Terminal 3'])).toBe('Terminal 2');
    expect(nextTitle('Terminal', ['Terminal 2'])).toBe('Terminal');
    // Titles the shell has added to still hold their number.
    expect(nextTitle('Terminal', ['Terminal · ~', 'Terminal 2 · /srv'])).toBe('Terminal 3');
  });
});

describe('openSshTab recency', () => {
  const host = {
    id: 'host-1',
    name: 'web',
    kind: 'ssh',
    host: 'example.com',
    port: 22,
    user: 'deploy',
    auth: { type: 'agent' }
  } as unknown as SshHostConfig;

  it('puts a host it opens on the Recent list, and not one it cannot open', () => {
    localStorage.clear();
    useSshStore.setState({ hosts: [host, { ...host, id: 'locked', decryptionRequired: true }] });
    openTab.mockReturnValue('tab-1');

    expect(openSshTab('host-1')).toBe('tab-1');
    expect(openSshTab('missing')).toBeNull();
    expect(openSshTab('locked')).toBeNull();
    expect(readRecentConnectionIds()).toEqual(['host-1']);
  });

  it('does not record a host whose tab failed to open', () => {
    localStorage.clear();
    useSshStore.setState({ hosts: [host] });
    openTab.mockReturnValue(null);

    expect(openSshTab('host-1')).toBeNull();
    expect(readRecentConnectionIds()).toEqual([]);
  });
});
