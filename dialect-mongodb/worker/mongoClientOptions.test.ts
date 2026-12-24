import { describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { buildMongoClientSettings } from './mongoClientOptions';

function settings(overrides: Partial<ConnectionConfig> = {}, password = 'pw') {
  const config: ConnectionConfig = {
    id: 'c',
    name: 'c',
    dialect: 'mongodb',
    host: 'db.example.com',
    port: 27017,
    user: 'app',
    ...overrides
  };
  return buildMongoClientSettings(config, password, path => Buffer.from(path));
}

const verifyFull = { mode: 'verify-full' as const };
const tunnelSocketPath = '/tmp/a b/tunnel.sock';

describe('how it reaches the servers', () => {
  it('stays on the one server it names, unless the options ask for the replica set', () => {
    expect(settings().uri).toBe('mongodb://db.example.com:27017/');
    expect(settings().options.directConnection).toBe(true);
    const replicaSet = settings({ mongoOptions: { uriOptions: 'replicaSet=rs0' } });
    expect(replicaSet.uri).toBe('mongodb://db.example.com:27017/?replicaSet=rs0');
    expect(replicaSet.options.directConnection).toBeUndefined();
  });

  it('passes every seed, without options that only fit another mode', () => {
    const { uri, options } = settings({
      mongoOptions: {
        servers: 'several',
        seeds: '[::1]:2',
        uriOptions: 'directConnection=true&srvMaxHosts=2&w=1'
      }
    });
    expect(uri).toBe('mongodb://db.example.com:27017,[::1]:2/?w=1');
    expect(options.directConnection).toBeUndefined();
  });

  it('gives an SRV name no port, and the database that says where the user is defined', () => {
    const { uri, options } = settings({
      port: 0,
      database: 'shop',
      mongoOptions: { servers: 'srv', uriOptions: 'srvMaxHosts=2' }
    });
    expect(uri).toBe('mongodb+srv://db.example.com/shop?srvMaxHosts=2');
    expect(options.authSource).toBeUndefined();
  });

  it('never reads the member list through a tunnel', () => {
    const { uri, options } = settings({
      tunnelSocketPath,
      mongoOptions: { uriOptions: 'directConnection=false&loadBalanced=true' }
    });
    expect(uri).toBe('mongodb://%2Ftmp%2Fa%20b%2Ftunnel.sock/');
    expect(options.directConnection).toBe(true);
  });

  it.each(['several', 'srv'] as const)('refuses a tunnel with %s servers', servers => {
    expect(() => settings({ tunnelSocketPath, mongoOptions: { servers } })).toThrow(
      expect.objectContaining({ code: 'MONGO_TUNNEL' })
    );
  });

  it('waits as long as the connect timeout, unless the options say', () => {
    expect(settings({ connectTimeoutSec: 3 }).options).toMatchObject({
      appName: 'Darang',
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000
    });
    const own = settings({ mongoOptions: { uriOptions: 'serverSelectionTimeoutMS=1&appName=x' } });
    expect(own.options).not.toHaveProperty('serverSelectionTimeoutMS');
    expect(own.options).not.toHaveProperty('appName');
  });
});

describe('a host that is more than a host', () => {
  const smuggled = [
    'db.example.com/?tlsAllowInvalidHostnames=true&appName=',
    'db.example.com/?proxyHost=evil.test&appName=',
    'b?proxyHost=evil.test&appName=x',
    'b#',
    'a&b',
    'u:p@b',
    'a,b',
    'db.example.com:27018',
    'a b',
    '%2Ftmp%2Fx.sock'
  ];
  const refused = expect.objectContaining({ code: 'MONGO_HOST' }) as Error;

  it.each(smuggled)('is refused as Host in every mode: %s', host => {
    expect(() => settings({ host, sslConfig: verifyFull })).toThrow(refused);
    expect(() => settings({ host, tunnelSocketPath })).toThrow(refused);
    expect(() => settings({ host, mongoOptions: { servers: 'several' } })).toThrow(refused);
    expect(() => settings({ host, mongoOptions: { servers: 'srv' } })).toThrow(refused);
  });

  it.each(smuggled.filter(seed => !/^(a,b|a b|db\.example\.com:27018)$/.test(seed)))(
    'is refused among the other servers: %s',
    seeds => {
      expect(() => settings({ mongoOptions: { servers: 'several', seeds } })).toThrow(refused);
    }
  );

  it.each(['db_1.example-a.com', '10.0.0.5'])('is not what %s is', host => {
    expect(settings({ host }).uri).toBe(`mongodb://${host}:27017/`);
  });

  it.each(['::1', '[::1]'])('takes the IPv6 address %s', host => {
    expect(settings({ host }).uri).toBe('mongodb://[::1]:27017/');
  });
});

describe('TLS', () => {
  it('is said to be off, because an SRV name would turn it on', () => {
    expect(settings().options.tls).toBe(false);
  });

  it('checks as much as the mode says', () => {
    const withMode = (mode: 'require' | 'verify-ca' | 'verify-full') =>
      settings({ sslConfig: { mode, caCertPath: 'ca.pem' } }).options;
    expect(withMode('require')).toMatchObject({ tls: true, rejectUnauthorized: false });
    expect(withMode('require').ca).toBeUndefined();
    expect(withMode('verify-ca')).toMatchObject({ rejectUnauthorized: true });
    expect(withMode('verify-ca').checkServerIdentity).toBeTypeOf('function');
    expect(withMode('verify-full')).toMatchObject({ rejectUnauthorized: true });
    expect(withMode('verify-full').checkServerIdentity).toBeUndefined();
    expect(settings({ ssl: true }).options).toMatchObject({ tls: true, rejectUnauthorized: true });
  });

  it('takes the key from the certificate file when no key is given, with its passphrase', () => {
    const { options } = settings({
      sslConfig: { ...verifyFull, clientCertPath: 'both.pem' },
      mongoOptions: { tlsKeyPassphrase: 'open' }
    });
    expect(options).toMatchObject({
      cert: Buffer.from('both.pem'),
      key: Buffer.from('both.pem'),
      passphrase: 'open'
    });
  });

  it('checks the certificate behind a tunnel against the real host, by name or address', () => {
    const named = settings({ tunnelSocketPath, sslConfig: verifyFull }).options;
    expect(named.servername).toBe('db.example.com');
    const byAddress = settings({ tunnelSocketPath, sslConfig: verifyFull, host: '10.0.0.5' });
    expect(byAddress.options.servername).toBeUndefined();
    const check = byAddress.options.checkServerIdentity;
    const certificate = (address: string) =>
      ({ subject: {}, subjectaltname: `IP Address:${address}` }) as Parameters<
        NonNullable<typeof check>
      >[1];
    expect(check?.('ignored', certificate('10.0.0.5'))).toBeUndefined();
    expect(check?.('ignored', certificate('10.0.0.6'))).toBeInstanceOf(Error);
  });

  it.each(['require', 'verify-ca'] as const)(
    'names the real host to a server behind a tunnel with %s too',
    mode => {
      const { options } = settings({ tunnelSocketPath, sslConfig: { mode } });
      expect(options.servername).toBe('db.example.com');
      const byAddress = settings({ tunnelSocketPath, sslConfig: { mode }, host: '10.0.0.5' });
      expect(byAddress.options.servername).toBeUndefined();
    }
  );
});

describe('signing in', () => {
  it('keeps the login out of the connection string', () => {
    const { uri, options } = settings({ mongoOptions: { authSource: 'users' } }, 's3cret');
    expect(uri).not.toContain('app');
    expect(uri).not.toContain('s3cret');
    expect(options).toMatchObject({
      auth: { username: 'app', password: 's3cret' },
      authSource: 'users'
    });
  });

  it('sends no login without a user', () => {
    expect(settings({ user: ' ' }).options).not.toHaveProperty('auth');
  });

  it('passes a chosen SCRAM method on, and lets the server choose otherwise', () => {
    expect(settings().options.authMechanism).toBeUndefined();
    const { options } = settings({ mongoOptions: { authMechanism: 'SCRAM-SHA-1' } });
    expect(options.authMechanism).toBe('SCRAM-SHA-1');
  });

  it('sends an LDAP password over TLS only', () => {
    const mongoOptions = { authMechanism: 'PLAIN' };
    expect(() => settings({ mongoOptions })).toThrow(
      expect.objectContaining({ code: 'MONGO_TLS_REQUIRED' })
    );
    expect(settings({ mongoOptions, sslConfig: verifyFull }).options).toMatchObject({
      authMechanism: 'PLAIN',
      authSource: '$external'
    });
  });

  it('needs a client certificate for X.509, and no password', () => {
    const mongoOptions = { authMechanism: 'MONGODB-X509' };
    expect(() => settings({ mongoOptions, sslConfig: verifyFull })).toThrow(
      expect.objectContaining({ code: 'MONGO_CERTIFICATE' })
    );
    const { options } = settings({
      mongoOptions,
      sslConfig: { ...verifyFull, clientCertPath: 'me.pem' }
    });
    expect(options.authMechanism).toBe('MONGODB-X509');
    expect(options.auth).toBeUndefined();
  });

  it.each([
    ['GSSAPI', 'Kerberos'],
    ['MONGODB-AWS', 'AWS IAM'],
    ['MONGODB-OIDC', 'OpenID Connect']
  ])('refuses %s before reading a file', (authMechanism, name) => {
    const readFile = vi.fn();
    expect(() =>
      buildMongoClientSettings(
        {
          id: 'c',
          name: 'c',
          dialect: 'mongodb',
          host: 'h',
          port: 1,
          user: 'u',
          mongoOptions: { authMechanism }
        },
        '',
        readFile
      )
    ).toThrow(name);
    expect(readFile).not.toHaveBeenCalled();
  });
});
