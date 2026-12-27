// ──────────────────────────────────────────────
// The start of a key's value for its row in the key table: which bounded read gives it, and that reply as one line.
// ──────────────────────────────────────────────

import { REDIS_PREVIEW_CHARS } from '@ext/dialect-redis/shared/redisKeyDetails';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';
import { replyBytes, toRedisBytes } from './redisBytes';
import { replyPairs, scanReply } from './RedisAdapter.values';
import type { RedisArg } from './redisEditPlan';

const PREVIEW_ENTRIES = 5;
/** Enough bytes for `REDIS_PREVIEW_CHARS` characters of any script. */
const PREVIEW_BYTES = REDIS_PREVIEW_CHARS * 4;
/** Entries larger than this on average are not read: a few of them could be megabytes. */
const MAX_AVERAGE_ENTRY_BYTES = 4096;
/** `JSON.GET` has no way to read a part, so only a small document is read. */
const MAX_JSON_BYTES = 16 * 1024;
/** `HSCAN` and `SSCAN` ignore `COUNT` for a compactly stored key and give all of it. */
const MAX_COMPACT_BYTES = 64 * 1024;
const COMPACT_ENCODING = /^(listpack|ziplist|intset)/;

/** What is already known about a key; a part is null when the server does not tell it. */
export interface PreviewKey {
  type: string;
  length: number;
  memoryBytes: number | null;
  encoding: string | null;
}

export interface PreviewRead {
  readonly command: RedisArg[];
  readonly toText: (reply: unknown) => string;
}

function shown(value: unknown): string {
  const bytes = replyBytes(value);
  // The bytes past the cut are never shown, and a cut character is not "binary".
  return toRedisBytes(bytes.subarray(0, PREVIEW_BYTES), {
    truncated: bytes.length >= PREVIEW_BYTES
  }).display;
}

const items = (reply: unknown): unknown[] => (Array.isArray(reply) ? reply : []);

/** Entries on one line, with `…` when the key holds more. A scan may give fewer than asked for, even none. */
function joined(entries: readonly string[], total: number): string {
  const read = entries.slice(0, PREVIEW_ENTRIES);
  return [...read, ...(total > read.length ? ['…'] : [])].join(', ');
}

const pairText = ([name, value]: readonly [unknown, unknown]) => `${shown(name)}: ${shown(value)}`;

/** How to read the preview of a key; null when nothing known to be small gives one. */
export function previewRead(
  key: Buffer,
  { type, length, memoryBytes, encoding }: PreviewKey
): PreviewRead | null {
  const last = String(PREVIEW_ENTRIES - 1);
  const count = String(PREVIEW_ENTRIES);
  if (type === 'string') {
    return { command: ['GETRANGE', key, '0', String(PREVIEW_BYTES - 1)], toText: shown };
  }
  if (memoryBytes === null) return null;
  if (type === REDIS_JSON_TYPE) {
    return memoryBytes <= MAX_JSON_BYTES ? { command: ['JSON.GET', key], toText: shown } : null;
  }
  if (memoryBytes / Math.max(1, length) > MAX_AVERAGE_ENTRY_BYTES) return null;
  if (type === 'hash' || type === 'set') {
    const isCompact = encoding === null || COMPACT_ENCODING.test(encoding);
    if (isCompact && memoryBytes > MAX_COMPACT_BYTES) return null;
  }
  switch (type) {
    case 'hash':
      return {
        command: ['HSCAN', key, '0', 'COUNT', count],
        toText: reply => joined(replyPairs(scanReply(reply, 'HSCAN').items).map(pairText), length)
      };
    case 'set':
      return {
        command: ['SSCAN', key, '0', 'COUNT', count],
        toText: reply => joined(scanReply(reply, 'SSCAN').items.map(shown), length)
      };
    case 'list':
      return {
        command: ['LRANGE', key, '0', last],
        toText: reply => joined(items(reply).map(shown), length)
      };
    case 'zset':
      return {
        command: ['ZRANGE', key, '0', last, 'WITHSCORES'],
        toText: reply => joined(replyPairs(items(reply)).map(pairText), length)
      };
    case 'stream':
      return {
        command: ['XREVRANGE', key, '+', '-', 'COUNT', '1'],
        toText: reply => {
          const [entry] = items(reply);
          const [id, fields] = items(entry);
          if (id === undefined) return '';
          return `${shown(id)} ${replyPairs(items(fields)).map(pairText).join(', ')}`;
        }
      };
    default:
      return null;
  }
}

/** A preview as one line of at most `REDIS_PREVIEW_CHARS` characters. */
export function previewLine(text: string): string {
  const line = text.replace(/\s+/g, ' ');
  return line.length > REDIS_PREVIEW_CHARS ? `${line.slice(0, REDIS_PREVIEW_CHARS)}…` : line;
}
