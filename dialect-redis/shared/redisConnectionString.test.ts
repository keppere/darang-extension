import { describe, it, expect } from 'vitest';
import { parseRedisUri } from './redisConnectionString';

describe('parseRedisUri', () => {
  it('parses standalone redis:// with ACL user, password and database index', () => {
    const parsed = parseRedisUri('redis://alice:s3cr%40t@cache.internal:6380/2');
    expect(parsed).toEqual({
      dialect: 'redis',
      host: 'cache.internal',
      port: 6380,
      user: 'alice',
      password: 's3cr@t',
      database: 'db2',
      ssl: false,
      sslMode: 'disable'
    });
  });

  it('parses password-only redis://:pass@host URIs with empty user', () => {
    const parsed = parseRedisUri('redis://:onlypass@127.0.0.1/0');
    expect(parsed).toEqual({
      dialect: 'redis',
      host: '127.0.0.1',
      port: 6379,
      password: 'onlypass',
      database: 'db0',
      ssl: false,
      sslMode: 'disable'
    });
    expect(parsed?.user).toBeUndefined();
  });

  it('defaults rediss:// to TLS verify-full and respects explicit sslmode override', () => {
    expect(parseRedisUri('rediss://redis.example.com:6379')).toMatchObject({
      dialect: 'redis',
      host: 'redis.example.com',
      port: 6379,
      ssl: true,
      sslMode: 'verify-full'
    });

    expect(parseRedisUri('rediss://redis.example.com?sslmode=require')).toMatchObject({
      ssl: true,
      sslMode: 'require'
    });

    expect(
      parseRedisUri(
        'rediss://redis.example.com?sslrootcert=/etc/ca.pem&sslcert=/etc/c.pem&sslkey=/etc/k.pem'
      )
    ).toMatchObject({
      ssl: true,
      sslMode: 'verify-full',
      caCertPath: '/etc/ca.pem',
      clientCertPath: '/etc/c.pem',
      clientKeyPath: '/etc/k.pem'
    });
  });

  it('parses redis+sentinel:// and rediss+sentinel:// with default port 26379 and sealed password', () => {
    expect(
      parseRedisUri(
        'redis+sentinel://svc:pw123@sent1.internal:26379,sent2.internal:26379/mymaster/3'
      )
    ).toEqual({
      dialect: 'redis',
      host: 'sent1.internal',
      port: 26379,
      user: 'svc',
      password: 'pw123',
      database: 'db3',
      ssl: false,
      sslMode: 'disable',
      redisOptions: {
        mode: 'sentinel',
        sentinelMasterName: 'mymaster',
        sentinelNodes: 'sent2.internal:26379'
      }
    });

    expect(parseRedisUri('rediss+sentinel://sent.internal/mymaster')).toMatchObject({
      dialect: 'redis',
      host: 'sent.internal',
      port: 26379,
      ssl: true,
      sslMode: 'verify-full',
      redisOptions: { mode: 'sentinel', sentinelMasterName: 'mymaster' }
    });
  });

  it('reads a lone numeric sentinel path segment as the database, not the master name', () => {
    expect(parseRedisUri('redis+sentinel://s1:26380/2')).toMatchObject({
      port: 26380,
      database: 'db2',
      redisOptions: { mode: 'sentinel' }
    });
    expect(parseRedisUri('redis+sentinel://s1:26380/2')?.redisOptions).not.toHaveProperty(
      'sentinelMasterName'
    );
  });

  it('leaves redisOptions off standalone URIs', () => {
    expect(parseRedisUri('redis://h:6379/0')).not.toHaveProperty('redisOptions');
  });

  it('returns null for non-redis URIs or bare schemes without a host', () => {
    expect(parseRedisUri('postgres://localhost:5432/db')).toBeNull();
    expect(parseRedisUri('redis://')).toBeNull();
  });
});
