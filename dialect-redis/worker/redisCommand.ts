import { RESP_TYPES } from 'redis';
import { normalizeRedisError } from '@ext/dialect-redis/shared';
import { errorCode, errorMessage } from '@shared/utils/errors';
import type { ManagedRedisClient } from './RedisAdapter.core';

/**
 * Driver rule 2: bulk strings as Buffers (keys and values are bytes), integers, big numbers and doubles as text (exact
 * above 2^53), RESP3 maps as flat arrays (a JS map would force binary fields through UTF-8).
 */
export const BINARY_SAFE_TYPE_MAPPING = {
  [RESP_TYPES.BLOB_STRING]: Buffer,
  [RESP_TYPES.NUMBER]: String,
  [RESP_TYPES.BIG_NUMBER]: String,
  [RESP_TYPES.DOUBLE]: String,
  [RESP_TYPES.MAP]: Array
};

/** One command with the binary-safe mapping; a server error comes back with its Redis code (driver rule 1). */
export async function sendBinarySafe(
  client: ManagedRedisClient,
  args: ReadonlyArray<string | Buffer>
): Promise<unknown> {
  try {
    return await client.sendCommand(args, { typeMapping: BINARY_SAFE_TYPE_MAPPING });
  } catch (err) {
    throw normalizeRedisError(err);
  }
}

/** A refusal that only means "this server or user cannot answer that": no permission, or a command it lacks. */
export function isRefusal(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'NOPERM' || (code === 'ERR' && /unknown (sub)?command/i.test(errorMessage(err)));
}

/**
 * Like `sendBinarySafe`, but a refusal reads as null: MEMORY and OBJECT are often denied to restricted ACL users and on
 * managed servers, and the field is then unknown. Any other error (a lost connection, WRONGTYPE) is thrown.
 */
export async function sendOptional(
  client: ManagedRedisClient,
  args: ReadonlyArray<string | Buffer>
): Promise<unknown> {
  try {
    return await sendBinarySafe(client, args);
  } catch (err) {
    if (isRefusal(err)) return null;
    throw err;
  }
}
