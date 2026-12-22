import { describe, it, expect } from 'vitest';
import type { SshHostConfig } from '@ext/ssh/shared/types';
import { jumpChainIds, jumpChainOf, MAX_JUMPS, resolveJumps } from './jumpChain';

const host = (id: string, jumpHostId?: string): SshHostConfig => ({
  id,
  name: id,
  kind: 'ssh',
  host: `${id}.example.com`,
  port: 22,
  user: 'ada',
  auth: { method: 'agent' },
  jumpHostId
});

const opener = (hosts: SshHostConfig[]) => (id: string) => {
  const h = hosts.find(x => x.id === id);
  return h ? { ...h } : null;
};

describe('resolveJumps', () => {
  it('attaches the chain, nearest jump host first', () => {
    const hosts = [host('db', 'app'), host('app', 'bastion'), host('bastion')];
    const resolved = resolveJumps({ ...hosts[0] }, opener(hosts));
    expect(jumpChainIds(resolved)).toEqual(['app', 'bastion']);
    // The worker walks it outermost first.
    expect(jumpChainOf(resolved).map(h => h.id)).toEqual(['bastion', 'app']);
  });

  it('refuses a chain that loops back', () => {
    const hosts = [host('a', 'b'), host('b', 'a')];
    expect(() => resolveJumps({ ...hosts[0] }, opener(hosts))).toThrow(/lead back/);
  });

  it('refuses a chain longer than the limit', () => {
    const hosts = Array.from({ length: MAX_JUMPS + 2 }, (_, i) =>
      host(`h${i}`, i < MAX_JUMPS + 1 ? `h${i + 1}` : undefined)
    );
    expect(() => resolveJumps({ ...hosts[0] }, opener(hosts))).toThrow(/more than/);
  });

  it('names the host whose jump host was deleted', () => {
    const hosts = [host('db', 'gone')];
    expect(() => resolveJumps({ ...hosts[0] }, opener(hosts))).toThrow(
      'The jump host for db no longer exists.'
    );
  });
});
