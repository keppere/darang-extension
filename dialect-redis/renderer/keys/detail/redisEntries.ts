// ──────────────────────────────────────────────
// The entries of a hash, list, set, sorted set or stream as rows of the detail's table.
// ──────────────────────────────────────────────

import type { RedisBytes, RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';
import { textToBase64 } from '../redisEditBytes';

export type RedisEntriesType = 'hash' | 'list' | 'set' | 'zset' | 'stream';

export interface RedisEntry {
  /** What the entry is found by: its field's or member's bytes, its index, or its stream id. */
  readonly id: string;
  /** One per column of its type (`ENTRY_KINDS`). */
  readonly cells: readonly RedisBytes[];
}

interface EntryKind {
  readonly columns: readonly string[];
  /** What the user calls one: "Add Field", "1 unsaved field delete". */
  readonly noun: string;
}

export const ENTRY_KINDS: Readonly<Record<RedisEntriesType, EntryKind>> = {
  hash: { columns: ['Field', 'Value'], noun: 'field' },
  list: { columns: ['Value'], noun: 'entry' },
  set: { columns: ['Member'], noun: 'member' },
  zset: { columns: ['Member', 'Score'], noun: 'member' },
  stream: { columns: ['ID', 'Entry'], noun: 'entry' }
};

export function isEntriesType(type: string): type is RedisEntriesType {
  return Object.hasOwn(ENTRY_KINDS, type);
}

const text = (value: string): RedisBytes => ({
  bytes: textToBase64(value),
  display: value,
  isUtf8: true
});

function entriesOf(page: RedisValuePage): RedisEntry[] {
  switch (page.type) {
    case 'hash':
      return page.entries.map(({ field, value }) => ({ id: field.bytes, cells: [field, value] }));
    case 'list':
      return page.items.map(({ index, value }) => ({ id: index, cells: [value] }));
    case 'set':
      return page.members.map(member => ({ id: member.bytes, cells: [member] }));
    case 'zset':
      return page.members.map(({ member, score }) => ({
        id: member.bytes,
        cells: [member, text(score)]
      }));
    case 'stream':
      return page.entries.map(({ id, fields }) => ({
        id,
        cells: [
          text(id),
          text(fields.map(({ field, value }) => `${field.display}=${value.display}`).join(' '))
        ]
      }));
    case 'string':
    case 'missing':
    case 'other':
      return [];
  }
}

/** The loaded entries. HSCAN and SSCAN may give one on two pages: the later reading of it counts. */
export function loadedEntries(page: RedisValuePage): RedisEntry[] {
  return [...new Map(entriesOf(page).map(entry => [entry.id, entry])).values()];
}

/**
 * A new stream entry as it is typed, in the form the entries are shown in: `order=1064 note=no sugar`. A value goes up
 * to the next word with an `=`. Undefined when it does not start with a field.
 */
export function parseStreamEntry(typed: string): { field: string; value: string }[] | undefined {
  const starts = [...typed.matchAll(/(?:^|\s+)([^\s=]+)=/g)];
  if (starts.length === 0 || typed.slice(0, starts[0].index).trim() !== '') return undefined;
  return starts.map((start, i) => ({
    field: textToBase64(start[1]),
    value: textToBase64(typed.slice(start.index + start[0].length, starts[i + 1]?.index).trimEnd())
  }));
}
