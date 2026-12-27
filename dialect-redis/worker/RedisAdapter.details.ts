// ──────────────────────────────────────────────
// RedisAdapter — the key table's columns for a page of keys. Concurrent commands on one client go out as one
// pipeline, so a page is three round trips however many keys it has.
// ──────────────────────────────────────────────

import { log as rootLog } from '@host/worker/log';
import { bestEffort } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import type {
  RedisKeyDetailColumn,
  RedisKeyDetails,
  RedisKeyDetailsRequest
} from '@ext/dialect-redis/shared/redisKeyDetails';
import type { ManagedRedisClient, RedisAdapterCore } from './RedisAdapter.core';
import { LENGTH_COMMAND } from './RedisAdapter.keys';
import { fromBase64Key, replyText } from './redisBytes';
import { RedisClusterClient } from './redisCluster';
import { sendBinarySafe, sendOptional } from './redisCommand';
import type { RedisArg } from './redisEditPlan';
import { previewLine, previewRead } from './redisPreview';

const log = rootLog.child('redis-details');

/** A reply, or null when the server refuses the command or the key got another type since its `TYPE` was read. */
async function sendDetail(client: ManagedRedisClient, args: RedisArg[]): Promise<unknown> {
  try {
    return await sendOptional(client, args);
  } catch (err) {
    if (errorCode(err) === 'WRONGTYPE') return null;
    // `OBJECT IDLETIME` under an LFU policy, `OBJECT …` of a key that just expired.
    if (args[0] === 'OBJECT' && errorCode(err) === 'ERR') return null;
    throw err;
  }
}

const textOrNull = (reply: unknown) =>
  reply === null || reply === undefined ? null : replyText(reply);

/**
 * Reading a key resets its idle time, and showing the list must not. Redis 7.2+ and Valkey have a switch for it per
 * connection; it is sent with each page, since a reconnect forgets it.
 */
async function leaveIdleTimes(client: ManagedRedisClient): Promise<void> {
  const command = ['CLIENT', 'NO-TOUCH', 'ON'];
  if (client instanceof RedisClusterClient) {
    await Promise.all(client.shards().map(shard => client.sendToNode(shard.node, command)));
  } else {
    await sendBinarySafe(client, command);
  }
}

async function readKeyDetails(
  client: ManagedRedisClient,
  key: Buffer,
  columns: ReadonlySet<RedisKeyDetailColumn>
): Promise<RedisKeyDetails> {
  const needsPreview = columns.has('preview');
  const needsLength = columns.has('length') || needsPreview;
  const needsType = columns.has('type') || needsLength;
  const ask = (wanted: boolean, args: RedisArg[], send = sendDetail) =>
    wanted ? send(client, args).then(textOrNull) : Promise.resolve(null);
  const [type, ttlMs, memoryBytes, encoding, idleSeconds] = await Promise.all([
    // Without an answer to these two every key would look deleted, so a refusal is an error.
    ask(needsType, ['TYPE', key], sendBinarySafe),
    ask(columns.has('ttl'), ['PTTL', key], sendBinarySafe),
    ask(columns.has('memory') || needsPreview, ['MEMORY', 'USAGE', key]),
    ask(columns.has('encoding') || needsPreview, ['OBJECT', 'ENCODING', key]),
    ask(columns.has('idle'), ['OBJECT', 'IDLETIME', key])
  ]);
  const typeName = type ?? 'none';
  const lengthCommand = LENGTH_COMMAND.get(typeName);
  const length = await ask(needsLength && lengthCommand !== undefined, [lengthCommand ?? '', key]);
  const read = needsPreview
    ? previewRead(key, {
        type: typeName,
        length: Number(length ?? 0),
        memoryBytes: memoryBytes === null ? null : Number(memoryBytes),
        encoding
      })
    : null;
  const reply = read ? await sendDetail(client, read.command) : null;
  return {
    ...(columns.has('type') && { type: typeName }),
    ...(columns.has('ttl') && { ttlMs: ttlMs ?? '-2' }),
    ...(columns.has('memory') && { memoryBytes }),
    ...(columns.has('encoding') && { encoding }),
    ...(columns.has('length') && { length }),
    ...(columns.has('idle') && { idleSeconds }),
    ...(needsPreview && {
      preview: read && reply !== null ? previewLine(read.toText(reply)) : null
    })
  };
}

export interface RedisAdapterDetailsMixin {
  keyDetails(req: RedisKeyDetailsRequest, signal: AbortSignal): Promise<RedisKeyDetails[]>;
}

export const redisAdapterDetailsMixin: RedisAdapterDetailsMixin & ThisType<RedisAdapterCore> = {
  async keyDetails(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const columns = new Set(req.columns);
    // An older server refuses the switch, and then a length or a preview counts as a read.
    if (columns.has('preview') || columns.has('length'))
      await bestEffort(() => leaveIdleTimes(client), 'CLIENT NO-TOUCH', log);
    signal.throwIfAborted();
    return Promise.all(req.keys.map(key => readKeyDetails(client, fromBase64Key(key), columns)));
  }
};
