import { describe, it, expect } from 'vitest';
import {
  REDIS_REDACTED,
  extractRedisSecrets,
  redactRedisArgs,
  redactRedisCommandText,
  redactSecretsFromMessage
} from './redisRedactor';

const NL = String.fromCharCode(10);

describe('redisRedactor', () => {
  it('redacts AUTH with single password and with username + password', () => {
    expect(redactRedisArgs(['AUTH', 'top-secret'])).toEqual(['AUTH', REDIS_REDACTED]);
    expect(redactRedisArgs(['AUTH', 'alice', 'top-secret'])).toEqual([
      'AUTH',
      'alice',
      REDIS_REDACTED
    ]);
    expect(redactRedisCommandText('AUTH alice "top-secret"')).toBe('AUTH alice [REDACTED]');
  });

  it('redacts HELLO ... AUTH username password while keeping SETNAME intact', () => {
    expect(redactRedisCommandText('HELLO 3 AUTH default mypass123 SETNAME darang')).toBe(
      'HELLO 3 AUTH default [REDACTED] SETNAME darang'
    );
  });

  it('redacts ACL SETUSER password and hash rules while keeping username and permissions', () => {
    const cmd = 'ACL SETUSER bob on >s3cr3t <oldpw #abcdef1234 !deadbeef ~app:* +@read';
    expect(redactRedisCommandText(cmd)).toBe(
      'ACL SETUSER bob on >[REDACTED] <[REDACTED] #[REDACTED] ![REDACTED] ~app:* +@read'
    );
  });

  it('redacts CONFIG SET requirepass and masterauth across multi-pair invocations', () => {
    expect(redactRedisCommandText('CONFIG SET requirepass "my secret pw"')).toBe(
      'CONFIG SET requirepass [REDACTED]'
    );
    expect(redactRedisCommandText('CONFIG SET ldap.search_bind_passwd pw timeout 5')).toBe(
      'CONFIG SET ldap.search_bind_passwd [REDACTED] timeout 5'
    );
    expect(redactRedisCommandText('CONFIG SET maxmemory 100mb masterauth replSecret save ""')).toBe(
      'CONFIG SET maxmemory 100mb masterauth [REDACTED] save ""'
    );
    expect(redactRedisCommandText('CONFIG SET save ""')).toBe('CONFIG SET save ""');
  });

  it('redacts MIGRATE AUTH and AUTH2 passwords without touching KEYS arguments', () => {
    expect(redactRedisCommandText('MIGRATE 10.0.0.1 6379 mykey 0 1000 REPLACE AUTH pw123')).toBe(
      'MIGRATE 10.0.0.1 6379 mykey 0 1000 REPLACE AUTH [REDACTED]'
    );

    expect(
      redactRedisCommandText(
        'MIGRATE 10.0.0.1 6379 "" 0 1000 AUTH2 alice pw456 KEYS AUTH not-a-secret'
      )
    ).toBe('MIGRATE 10.0.0.1 6379 "" 0 1000 AUTH2 alice [REDACTED] KEYS AUTH not-a-secret');
  });

  it('preserves comments and non-secret commands in multi-line scripts and scrubs error text', () => {
    const script = ['# rotate password', 'CONFIG SET requirepass super-secret-pw', 'PING'].join(NL);

    expect(redactRedisCommandText(script)).toBe(
      ['# rotate password', 'CONFIG SET requirepass [REDACTED]', 'PING'].join(NL)
    );

    const secrets = extractRedisSecrets(script);
    expect(secrets).toEqual(['super-secret-pw']);
    expect(redactSecretsFromMessage('ERR failed setting super-secret-pw on node', secrets)).toBe(
      'ERR failed setting [REDACTED] on node'
    );
  });
});
