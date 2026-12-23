// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SshHostConfig } from '@ext/ssh/shared/types';

// The root's modules reach bridges that read preload's API when they load.
vi.hoisted(() => {
  Object.assign(window, { electron: { connection: {}, query: {}, schema: {} } });
});
vi.mock('./ssh.api', () => ({ sshApi: {} }));

const { useSshStore } = await import('./ssh.store');
const { sshKindItems } = await import('./sshKindItems');

const host = (over: Partial<SshHostConfig>): SshHostConfig => ({
  id: 'h1',
  name: 'web',
  kind: 'ssh',
  host: 'web.example.com',
  port: 22,
  user: 'ada',
  auth: { method: 'agent' },
  ...over
});

beforeEach(() => useSshStore.setState({ hosts: [] }));

describe('the saved SSH hosts as kind items', () => {
  it('lists each host as user@host, with the port only when it is not 22', () => {
    useSshStore.setState({
      hosts: [
        host({}),
        host({
          id: 'h2',
          name: 'db',
          port: 2222,
          environment: 'production',
          projects: [{ id: 'w1', name: 'W' }]
        })
      ]
    });
    expect(sshKindItems.getItems()).toMatchObject([
      { id: 'h1', name: 'web', detail: 'ada@web.example.com', projects: undefined },
      {
        id: 'h2',
        name: 'db',
        detail: 'ada@web.example.com:2222',
        environment: 'production',
        projects: [{ id: 'w1', name: 'W' }]
      }
    ]);
  });

  it('hands out the same list until the hosts change', () => {
    useSshStore.setState({ hosts: [host({})] });
    const first = sshKindItems.getItems();
    expect(sshKindItems.getItems()).toBe(first);
    useSshStore.setState({ hosts: [host({ name: 'renamed' })] });
    expect(sshKindItems.getItems()).not.toBe(first);
    expect(sshKindItems.getItems()[0].name).toBe('renamed');
  });

  it('finds a host by its words, as the Home search does', () => {
    useSshStore.setState({ hosts: [host({})] });
    const [item] = sshKindItems.getItems();
    expect(item.matches('web.example')).toBe(true);
    expect(item.matches('postgres')).toBe(false);
  });

  it('marks a locked host, and saves its workspaces with the rest of it', async () => {
    const update = vi.fn(async (config: SshHostConfig) => config);
    useSshStore.setState({ hosts: [host({ decryptionRequired: true })], update });
    expect(sshKindItems.getItems()[0].locked).toBe(true);

    await sshKindItems.setProjects('h1', [{ id: 'w2', name: 'B' }]);
    expect(update).toHaveBeenCalledWith(
      host({ decryptionRequired: true, projects: [{ id: 'w2', name: 'B' }] })
    );
  });
});
