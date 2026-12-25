import { describe, expect, it } from 'vitest';
import {
  asksBeforeDangerous,
  isMongoReadOnly,
  keepOwnMongoOptions,
  mongoAddressing,
  mongoSeeds,
  parseMongoNode,
  sanitizeMongoNetworkOptions,
  validateMongoNetwork
} from './mongoConfig';

describe('parseMongoNode', () => {
  it.each([
    ['db', { host: 'db', port: 27017 }],
    ['db.example.com:27018', { host: 'db.example.com', port: 27018 }],
    ['[fe80::1]:5', { host: 'fe80::1', port: 5 }]
  ])('reads %s', (text, node) => {
    expect(parseMongoNode(text)).toEqual(node);
  });

  it.each([
    '',
    'db:0',
    'db:70000',
    '/tmp/mongo.sock',
    'a@b',
    'fe80::1',
    'b?w=1',
    'b&c',
    'b#',
    'b=c'
  ])('refuses "%s"', text => {
    expect(() => parseMongoNode(text)).toThrow('is not a server');
  });
});

describe('servers', () => {
  it('names how the connection reaches its servers', () => {
    expect(mongoAddressing({})).toBe('host');
    expect(mongoAddressing({ mongoOptions: { servers: 'several' } })).toBe('hosts');
    expect(mongoAddressing({ mongoOptions: { servers: 'srv' } })).toBe('lookup');
  });

  it('lists each server once, and only Host and Port outside the several mode', () => {
    const mongoOptions = { servers: 'several' as const, seeds: 'b:2, a:1\nb:2' };
    expect(mongoSeeds({ host: 'a', port: 1, mongoOptions })).toEqual([
      { host: 'a', port: 1 },
      { host: 'b', port: 2 }
    ]);
    expect(mongoSeeds({ host: '[::1]', port: 0, mongoOptions: { seeds: 'b:2' } })).toEqual([
      { host: '::1', port: 27017 }
    ]);
  });
});

describe('validateMongoNetwork', () => {
  it('says what is wrong with Host and the other servers, and nothing when they are fine', () => {
    expect(validateMongoNetwork({ host: 'db.example.com:27018' })).toEqual({
      host: expect.stringContaining('Port') as string
    });
    expect(validateMongoNetwork({ host: 'db/?proxyHost=x' })).toHaveProperty('host');
    expect(
      validateMongoNetwork({ host: 'a', mongoOptions: { servers: 'several', seeds: 'b?w=1' } })
    ).toHaveProperty('seeds');
    expect(validateMongoNetwork({ host: '::1', mongoOptions: { seeds: 'b?w=1' } })).toEqual({});
    // An empty Host is the form's own error.
    expect(validateMongoNetwork({ host: ' ' })).toEqual({});
  });
});

describe('sanitizeMongoNetworkOptions', () => {
  it('saves only what the chosen mode and sign-in method use', () => {
    expect(
      sanitizeMongoNetworkOptions({
        mongoOptions: {
          servers: 'srv',
          seeds: 'left:1',
          authMechanism: 'MONGODB-X509',
          authSource: 'admin',
          uriOptions: 'tlsInsecure=true&w=1',
          tlsKeyPassphrase: ' secret ',
          readOnly: false,
          ignoredUriOptions: ['tlsInsecure']
        }
      })
    ).toEqual({
      mongoOptions: {
        servers: 'srv',
        authMechanism: 'MONGODB-X509',
        uriOptions: 'w=1',
        tlsKeyPassphrase: ' secret '
      }
    });
  });

  it('clears the options of a draft that has none', () => {
    expect(sanitizeMongoNetworkOptions({})).toEqual({ mongoOptions: undefined });
  });
});

describe('read-only', () => {
  it('is off unless switched on, and survives a pasted URI together with the passphrase', () => {
    expect(isMongoReadOnly(undefined)).toBe(false);
    const own = { mongoOptions: { readOnly: true, tlsKeyPassphrase: 'x', seeds: 'old:1' } };
    expect(keepOwnMongoOptions(own, { mongoOptions: { servers: 'srv' } })).toEqual({
      mongoOptions: { servers: 'srv', readOnly: true, tlsKeyPassphrase: 'x' }
    });
  });
});

describe('asking before dangerous commands', () => {
  it('is on unless switched off, and only "off" is saved and kept over a pasted URI', () => {
    expect(asksBeforeDangerous(undefined)).toBe(true);
    const off = { mongoOptions: { confirmDangerous: false } };
    expect(asksBeforeDangerous(off)).toBe(false);
    expect(sanitizeMongoNetworkOptions(off)).toEqual(off);
    const on = sanitizeMongoNetworkOptions({ mongoOptions: { confirmDangerous: true } });
    expect(on.mongoOptions?.confirmDangerous).toBeUndefined();
    expect(keepOwnMongoOptions(off, { mongoOptions: { servers: 'srv' } })).toEqual({
      mongoOptions: { servers: 'srv', confirmDangerous: false }
    });
  });
});
