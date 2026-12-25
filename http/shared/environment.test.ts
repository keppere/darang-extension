import { describe, expect, it } from 'vitest';
import { parseCollection } from './collectionDocument';
import {
  connectionOptions,
  DEFAULT_NETWORK,
  environmentSecretValues,
  parseEnvironment,
  type HttpEnvironment
} from './environment';

function environment(value: unknown): HttpEnvironment {
  const parsed = parseEnvironment(value);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.environment;
}

describe('environments', () => {
  it('takes the safe setting for whatever is missing or unclear', () => {
    expect(environment({}).network).toMatchObject(DEFAULT_NETWORK);
    const { network } = environment({
      network: { verifiesCertificates: 0, allowsInsecureRedirect: 'yes' }
    });
    expect(network).toMatchObject({ verifiesCertificates: true, allowsInsecureRedirect: false });
  });

  it('refuses a proxy, route or client certificate it cannot read, rather than send without it', () => {
    for (const proxy of [null, 'http://p', { kind: 'socks' }, { kind: 'manual', url: ' ' }]) {
      expect(parseEnvironment({ network: { proxy } })).toEqual({
        ok: false,
        reason: 'invalid-proxy'
      });
    }
    expect(parseEnvironment({ network: { clientCertificate: { keyFile: 'k' } } })).toEqual({
      ok: false,
      reason: 'invalid-client-certificate'
    });
    const route = { sshTunnel: { hostId: 'h1' } };
    const proxy = { kind: 'manual', url: 'http://p.test' };
    for (const network of [{ route: null }, { route: { later: 1 } }, { route, proxy }]) {
      expect(parseEnvironment({ network })).toEqual({ ok: false, reason: 'invalid-route' });
    }
    expect(environment({ network: { route } }).network.route).toEqual(route);
    for (const network of [null, 'corrupt', []]) {
      expect(parseEnvironment({ network })).toEqual({ ok: false, reason: 'not-an-environment' });
    }
    expect(parseEnvironment([])).toEqual({ ok: false, reason: 'not-an-environment' });
  });

  it('keeps unknown fields and lists every secret value', () => {
    const read = environment({
      sshTunnel: { hostId: 'h' },
      secrets: [{ id: 's', name: 'token', value: 't' }],
      network: {
        proxy: { kind: 'manual', url: 'http://proxy.test:3128', password: 'pp' },
        clientCertificate: { certificateFile: 'c', keyFile: 'k', passphrase: 'kp' }
      }
    });
    expect(read).toMatchObject({ sshTunnel: { hostId: 'h' } });
    expect(environmentSecretValues(read).map(secret => secret.value)).toEqual(['t', 'pp', 'kp']);
  });

  it('ignores a collection that names a proxy or turns certificate checks off', () => {
    const hostile = {
      timeoutMs: 1000,
      proxy: { kind: 'manual', url: 'http://evil.test' },
      verifiesCertificates: false,
      allowsInsecureRedirect: true,
      network: { verifiesCertificates: false }
    };
    const parsed = parseCollection(
      JSON.stringify({
        type: 'http-collection',
        version: 1,
        network: hostile,
        items: [{ kind: 'request', id: 'r', request: { settings: hostile, network: hostile } }]
      })
    );
    const item = parsed.ok ? parsed.collection.items[0] : undefined;
    if (item?.kind !== 'request') throw new Error('expected a request');
    expect(connectionOptions(item.request.settings, undefined)).toEqual({
      timeoutMs: 1000,
      followsRedirects: true,
      network: DEFAULT_NETWORK
    });
    const own = environment({ network: { proxy: { kind: 'manual', url: 'http://mine.test' } } });
    expect(connectionOptions(item.request.settings, own).network).toBe(own.network);
  });
});
