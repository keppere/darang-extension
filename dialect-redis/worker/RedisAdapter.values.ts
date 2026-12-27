// ──────────────────────────────────────────────
// RedisAdapter — typed, paged, binary-safe value reads.
// ──────────────────────────────────────────────

import {
  REDIS_STRING_READ_BYTES,
  REDIS_VALUE_PAGE,
  type RedisFieldValue,
  type RedisReadValueRequest,
  type RedisValuePage
} from '@ext/dialect-redis/shared/redisKeys';
import type { ManagedRedisClient, RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyBytes, replyText, toRedisBytes } from './redisBytes';
import { sendBinarySafe } from './redisCommand';
import { valueCursor } from '@ext/dialect-redis/shared/ops';

function arrayReply(reply: unknown, command: string): unknown[] {
  if (!Array.isArray(reply)) throw new Error(`${command} returned an unexpected reply.`);
  return reply;
}

/** `[a, b, a, b, …]` (RESP2, and RESP3 maps decoded as arrays) or `[[a, b], …]` (RESP3 pairs) as pairs. */
export function replyPairs(reply: unknown[]): [unknown, unknown][] {
  if (reply.every(Array.isArray)) {
    return reply.map(pair => {
      const [first, second] = arrayReply(pair, 'pair');
      return [first, second];
    });
  }
  const out: [unknown, unknown][] = [];
  for (let i = 0; i + 1 < reply.length; i += 2) out.push([reply[i], reply[i + 1]]);
  return out;
}

function fieldValues(reply: unknown[]): RedisFieldValue[] {
  return replyPairs(reply).map(([field, value]) => ({
    field: toRedisBytes(replyBytes(field)),
    value: toRedisBytes(replyBytes(value))
  }));
}

/** A `*SCAN` reply: the next cursor (null when it is back at 0) and the elements. */
export function scanReply(
  reply: unknown,
  command: string
): { next: string | null; items: unknown[] } {
  const [cursor, items] = arrayReply(reply, command);
  const next = replyText(cursor);
  return { next: next === '0' ? null : next, items: arrayReply(items, command) };
}

interface ReadContext {
  client: ManagedRedisClient;
  key: Buffer;
  cursor: string | undefined;
  count: number;
}

async function readString({ client, key }: ReadContext): Promise<RedisValuePage> {
  const [head, length] = await Promise.all([
    sendBinarySafe(client, ['GETRANGE', key, '0', String(REDIS_STRING_READ_BYTES - 1)]),
    sendBinarySafe(client, ['STRLEN', key])
  ]);
  const totalBytes = replyText(length);
  const truncated = Number(totalBytes) > REDIS_STRING_READ_BYTES;
  return {
    type: 'string',
    value: toRedisBytes(replyBytes(head), { truncated }),
    totalBytes,
    truncated
  };
}

async function readHash({ client, key, cursor, count }: ReadContext): Promise<RedisValuePage> {
  const [page, length] = await Promise.all([
    sendBinarySafe(client, [
      'HSCAN',
      key,
      valueCursor('scan', cursor) ?? '0',
      'COUNT',
      String(count)
    ]),
    sendBinarySafe(client, ['HLEN', key])
  ]);
  const { next, items } = scanReply(page, 'HSCAN');
  return { type: 'hash', entries: fieldValues(items), length: replyText(length), nextCursor: next };
}

async function readSet({ client, key, cursor, count }: ReadContext): Promise<RedisValuePage> {
  const [page, length] = await Promise.all([
    sendBinarySafe(client, [
      'SSCAN',
      key,
      valueCursor('scan', cursor) ?? '0',
      'COUNT',
      String(count)
    ]),
    sendBinarySafe(client, ['SCARD', key])
  ]);
  const { next, items } = scanReply(page, 'SSCAN');
  return {
    type: 'set',
    members: items.map(member => toRedisBytes(replyBytes(member))),
    length: replyText(length),
    nextCursor: next
  };
}

/** List and sorted-set pages are by offset; the next page starts where this one stopped, until the end. */
function nextOffset(offset: number, read: number, length: string): string | null {
  return offset + read < Number(length) && read > 0 ? String(offset + read) : null;
}

async function readList({ client, key, cursor, count }: ReadContext): Promise<RedisValuePage> {
  const offset = valueCursor('offset', cursor);
  const [page, length] = await Promise.all([
    sendBinarySafe(client, ['LRANGE', key, String(offset), String(offset + count - 1)]),
    sendBinarySafe(client, ['LLEN', key])
  ]);
  const items = arrayReply(page, 'LRANGE').map((value, i) => ({
    index: String(offset + i),
    value: toRedisBytes(replyBytes(value))
  }));
  const total = replyText(length);
  return {
    type: 'list',
    items,
    length: total,
    nextCursor: nextOffset(offset, items.length, total)
  };
}

async function readZset({ client, key, cursor, count }: ReadContext): Promise<RedisValuePage> {
  const offset = valueCursor('offset', cursor);
  const [page, length] = await Promise.all([
    sendBinarySafe(client, [
      'ZRANGE',
      key,
      String(offset),
      String(offset + count - 1),
      'WITHSCORES'
    ]),
    sendBinarySafe(client, ['ZCARD', key])
  ]);
  const members = replyPairs(arrayReply(page, 'ZRANGE')).map(([member, score]) => ({
    member: toRedisBytes(replyBytes(member)),
    score: replyText(score)
  }));
  const total = replyText(length);
  return {
    type: 'zset',
    members,
    length: total,
    nextCursor: nextOffset(offset, members.length, total)
  };
}

/** Newest first; the next page continues below the last id read (an exclusive range, Redis 6.2+). */
async function readStream({ client, key, cursor, count }: ReadContext): Promise<RedisValuePage> {
  const after = valueCursor('stream-id', cursor);
  const [page, length] = await Promise.all([
    sendBinarySafe(client, [
      'XREVRANGE',
      key,
      after ? `(${after}` : '+',
      '-',
      'COUNT',
      String(count)
    ]),
    sendBinarySafe(client, ['XLEN', key])
  ]);
  const entries = arrayReply(page, 'XREVRANGE').map(entry => {
    const [id, fields] = arrayReply(entry, 'XREVRANGE');
    return { id: replyText(id), fields: fieldValues(arrayReply(fields, 'XREVRANGE')) };
  });
  const last = entries.at(-1);
  return {
    type: 'stream',
    entries,
    length: replyText(length),
    nextCursor: entries.length === count && last ? last.id : null
  };
}

const READERS: Readonly<Record<string, (ctx: ReadContext) => Promise<RedisValuePage>>> = {
  string: readString,
  hash: readHash,
  list: readList,
  set: readSet,
  zset: readZset,
  stream: readStream
};

export interface RedisAdapterValuesMixin {
  readValue(req: RedisReadValueRequest, signal: AbortSignal): Promise<RedisValuePage>;
}

export const redisAdapterValuesMixin: RedisAdapterValuesMixin & ThisType<RedisAdapterCore> = {
  async readValue(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const key = fromBase64Key(req.key);
    const redisType = replyText(await sendBinarySafe(client, ['TYPE', key]));
    signal.throwIfAborted();
    if (redisType === 'none') return { type: 'missing' };
    const reader = Object.hasOwn(READERS, redisType) ? READERS[redisType] : undefined;
    if (!reader) return { type: 'other', redisType };
    return reader({ client, key, cursor: req.cursor, count: req.count ?? REDIS_VALUE_PAGE });
  }
};
