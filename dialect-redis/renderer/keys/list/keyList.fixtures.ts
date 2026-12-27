import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisKeyDetails } from '@ext/dialect-redis/shared/redisKeyDetails';
import type { RedisKeyRow } from './keyColumns';

export const keyOf = (name: string): RedisBytes => ({
  bytes: Buffer.from(name, 'utf8').toString('base64'),
  display: name,
  isUtf8: true
});

export const detailsOf = (details: Partial<RedisKeyDetails> = {}): RedisKeyDetails => ({
  type: 'string',
  ttlMs: '-1',
  memoryBytes: '88',
  encoding: 'embstr',
  length: '4',
  idleSeconds: '90',
  preview: 'beans',
  ...details
});

export const rowOf = (
  name: string,
  details: Partial<RedisKeyDetails> = {},
  readAt = 0
): RedisKeyRow => ({ key: keyOf(name), details: detailsOf(details), readAt });
