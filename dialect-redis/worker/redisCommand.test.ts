import { describe, expect, it } from 'vitest';
import type { ManagedRedisClient } from './RedisAdapter.core';
import { sendOptional } from './redisCommand';

/** A client whose every command fails with this server error message. */
function failingWith(message: string): ManagedRedisClient {
  const client: Pick<ManagedRedisClient, 'sendCommand'> = {
    sendCommand: () => Promise.reject(new Error(message))
  };
  return client as ManagedRedisClient;
}

describe('sendOptional', () => {
  it.each([
    "NOPERM User reader has no permissions to run the 'memory|usage' command",
    "ERR unknown command 'MEMORY', with args beginning with: 'USAGE'",
    "ERR unknown subcommand 'ENCODING'. Try OBJECT HELP."
  ])('reads a refusal as null: %s', async message => {
    await expect(sendOptional(failingWith(message), ['MEMORY', 'USAGE', 'k'])).resolves.toBeNull();
  });

  it.each([
    'WRONGTYPE Operation against a key holding the wrong kind of value',
    'LOADING Redis is loading the dataset in memory',
    'Socket closed unexpectedly'
  ])('throws anything else, with its code: %s', async message => {
    await expect(sendOptional(failingWith(message), ['OBJECT', 'ENCODING', 'k'])).rejects.toThrow(
      message
    );
  });
});
