import { describe, expect, it } from 'vitest';
import type { SshHostConfig } from '@ext/ssh/shared/types';
import { hostMatchesQuery } from './hostMatch';

const host = (over: Partial<SshHostConfig>): SshHostConfig => ({
  id: over.name ?? 'h',
  name: 'bastion',
  kind: 'ssh',
  host: 'bastion.example.com',
  port: 22,
  user: 'deploy',
  auth: { method: 'agent' },
  ...over
});

describe('searching Home for an SSH host', () => {
  it('treats a blank query as matching everything', () => {
    expect(hostMatchesQuery(host({}), '')).toBe(true);
  });

  it('finds a host by port and by the environment words', () => {
    const h = host({ name: 'Bastion', port: 2222, environment: 'production' });
    expect(hostMatchesQuery(h, '2222')).toBe(true);
    expect(hostMatchesQuery(h, 'production')).toBe(true);
    expect(hostMatchesQuery(h, 'PROD')).toBe(true);
    expect(hostMatchesQuery(h, 'staging')).toBe(false);
  });

  it('finds a host by name, address, user, or the word ssh', () => {
    const h = host({ name: 'Bastion', host: 'jump.example.com', user: 'ops' });
    expect(hostMatchesQuery(h, 'bast')).toBe(true);
    expect(hostMatchesQuery(h, 'jump.example')).toBe(true);
    expect(hostMatchesQuery(h, 'ops')).toBe(true);
    expect(hostMatchesQuery(h, 'ssh')).toBe(true);
    expect(hostMatchesQuery(h, 'postgres')).toBe(false);
  });

  it('matches the word ssh as a prefix only, not any letter of it', () => {
    const h = host({ name: 'Box', host: '10.0.0.1', user: 'root' });
    expect(hostMatchesQuery(h, 'ss')).toBe(true);
    expect(hostMatchesQuery(h, 'h')).toBe(false);
    expect(hostMatchesQuery(h, 'ssh bastion')).toBe(false);
  });
});
