import type { SshHostConfig } from '@ext/ssh/shared/types';
import type { KindItem, KindItemsDef } from '@host/renderer/kindItems';
import { useSshStore } from './ssh.store';
import { hostMatchesQuery } from './home/hostMatch';
import { hostAndPort } from '@ext/ssh/shared/hostAddress';

function toItem(host: SshHostConfig): KindItem {
  return {
    id: host.id,
    name: host.name,
    detail: `${host.user}@${hostAndPort(host)}`,
    projects: host.projects,
    environment: host.environment,
    locked: host.decryptionRequired,
    matches: query => hostMatchesQuery(host, query)
  };
}

let cached: { hosts: SshHostConfig[]; items: readonly KindItem[] } | undefined;

/** The saved SSH hosts, for Home, the navigator and the assistant: the same list until the hosts change. */
export const sshKindItems: KindItemsDef = {
  getItems: () => {
    const hosts = useSshStore.getState().hosts;
    if (cached?.hosts !== hosts) cached = { hosts, items: hosts.map(toItem) };
    return cached.items;
  },
  subscribe: onChange => useSshStore.subscribe(onChange),
  load: () => useSshStore.getState().load(),
  setProjects: async (id, projects) => {
    const { hosts, update } = useSshStore.getState();
    const host = hosts.find(h => h.id === id);
    if (host) await update({ ...host, projects });
  }
};
