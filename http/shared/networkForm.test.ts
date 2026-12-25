import { describe, expect, it } from 'vitest';
import { DEFAULT_NETWORK, parseEnvironment } from './environment';
import { changedNetwork, hasProxyProblem, networkFormOf } from './networkForm';

const read = (network: object) => {
  const parsed = parseEnvironment({ network });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.environment.network;
};
const stored = read({
  futureSetting: 1,
  proxy: { kind: 'manual', url: 'http://p.test:3128', username: 'me', password: 'hunter2' },
  clientCertificate: { certificateFile: '/c.p12', passphrase: 'hunter3' }
});

describe('network settings in the window', () => {
  it('say that there is a password, and not which', () => {
    const form = networkFormOf(stored);
    expect(form.proxy?.hasPassword).toBe(true);
    expect(form.clientCertificate?.hasPassphrase).toBe(true);
    expect(JSON.stringify(form)).not.toMatch(/hunter/);
  });

  it('come back unchanged, with what a later version added', () => {
    expect(changedNetwork(stored, networkFormOf(stored))).toEqual(stored);
  });

  it('replace a password, or remove it', () => {
    const form = networkFormOf(stored);
    const withProxy = (change: object) =>
      changedNetwork(stored, { ...form, proxy: { url: 'http://p', bypass: [], ...change } }).proxy;
    expect(withProxy({ hasPassword: true, password: 'new' })).toMatchObject({ password: 'new' });
    expect(withProxy({ hasPassword: false })).toMatchObject({ password: undefined });
    expect(changedNetwork(stored, { ...form, proxy: undefined }).proxy).toEqual({ kind: 'none' });
  });

  it('have a route or a proxy, never both', () => {
    const route = { sshTunnel: { hostId: 'h1' } };
    const changed = changedNetwork(stored, { ...networkFormOf(stored), route });
    expect(changed).toMatchObject({ route, proxy: { kind: 'none' } });
    expect(parseEnvironment({ network: changed }).ok).toBe(true);
  });

  it('keep a password for the proxy, and a passphrase for the file, it was entered for', () => {
    const { proxy, clientCertificate, ...form } = networkFormOf(stored);
    if (!proxy || !clientCertificate) throw new Error('both are stored');
    for (const other of [{ url: 'http://other.test:3128' }, { username: 'you' }]) {
      const changed = changedNetwork(stored, { ...form, proxy: { ...proxy, ...other } });
      expect(changed.proxy).toMatchObject({ ...other, password: undefined });
    }
    for (const other of [{ certificateFile: '/d.p12' }, { keyFile: '/d.key' }]) {
      const changed = changedNetwork(stored, {
        ...form,
        clientCertificate: { ...clientCertificate, ...other }
      });
      expect(changed.clientCertificate).toMatchObject({ ...other, passphrase: undefined });
    }
  });

  it('need a proxy address that can be used', () => {
    const problem = (url: string) => hasProxyProblem({ proxy: { url, bypass: [] } });
    for (const url of ['', 'proxy:8080', 'socks5://p:1', 'http://me:pw@p:1', 'http://p:1/x']) {
      expect(problem(url), url).toBe(true);
    }
    expect(problem('http://p.test:8080')).toBe(false);
    expect(problem(' https://p.test ')).toBe(false);
    expect(hasProxyProblem(networkFormOf(DEFAULT_NETWORK))).toBe(false);
  });
});
