import { describe, expect, it } from 'vitest';
import { errorCode } from '@shared/utils/errors';
import {
  explainRedisConnectError,
  explainSentinelLoginError,
  standaloneModeNote
} from './redisConnectErrors';
import { classifyRedisConnectError, redisError } from './redisErrors';

const NOAUTH = 'NOAUTH HELLO must be called with the client already authenticated, otherwise…';

describe('explainRedisConnectError', () => {
  it.each([
    [new Error(NOAUTH), false, 'needs a password', 'login'],
    [redisError('SOCKET_CLOSED_UNEXPECTEDLY', 'Socket closed'), false, 'turn TLS on', 'connect'],
    [redisError('CONNECTION_TIMEOUT', 'Connection timeout'), true, 'turn TLS off', 'connect'],
    [new Error('ERR This instance has cluster support disabled'), false, 'Standalone', 'connect']
  ])('%s', (err, usesTls, words, step) => {
    const explained = explainRedisConnectError(err, usesTls);
    expect(explained.message).toContain(words);
    expect(
      classifyRedisConnectError({ code: errorCode(explained), message: explained.message })
    ).toBe(step);
  });

  it('keeps what a Sentinel refused apart from the server', () => {
    const refused = explainSentinelLoginError(new Error(NOAUTH));
    expect(explainRedisConnectError(refused, false).message).toContain('Sentinel needs');
  });

  it('does not blame TLS where it can not be the cause', () => {
    const closed = redisError('SOCKET_CLOSED_UNEXPECTEDLY', 'Socket closed');
    const timeout = redisError('CONNECTION_TIMEOUT', 'Connection timeout');
    expect(explainRedisConnectError(closed, true)).toBe(closed);
    expect(explainRedisConnectError(timeout, false)).toBe(timeout);
  });
});

describe('explainSentinelLoginError', () => {
  it('names the Sentinel, and leaves other errors as they are', () => {
    expect(explainSentinelLoginError(new Error(NOAUTH)).message).toContain('Sentinel needs');
    expect(explainSentinelLoginError(new Error('WRONGPASS invalid')).message).toContain(
      'Sentinel refused'
    );
    expect(explainSentinelLoginError(new Error('other')).message).toBe('other');
  });
});

describe('standaloneModeNote', () => {
  it('says which mode the server is made for', () => {
    expect(standaloneModeNote('cluster')).toContain('Cluster mode');
    expect(standaloneModeNote('sentinel')).toContain('Sentinel mode');
    expect(standaloneModeNote('standalone')).toBeUndefined();
    expect(standaloneModeNote(undefined)).toBeUndefined();
  });
});
