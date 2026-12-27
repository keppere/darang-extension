// ──────────────────────────────────────────────
// The key table's columns: what a row shows in each, and what it is sorted by.
// ──────────────────────────────────────────────

import type {
  RedisKeyDetailColumn,
  RedisKeyDetails
} from '@ext/dialect-redis/shared/redisKeyDetails';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { formatRedisByteSize, formatRedisTtl } from '../redisKeysFormat';
import { redisTypeLabel } from '../redisKeyTypes';

export interface RedisKeyRow {
  readonly key: RedisBytes;
  readonly details: RedisKeyDetails;
  /** When the details were read: a time to live counts from then. */
  readonly readAt: number;
  /** The index's fields of a key found by its content. */
  readonly fields?: Readonly<Record<string, string>>;
}

export type SortValue = string | number | null;

export interface KeyColumn {
  readonly name: string;
  readonly width: number;
  readonly isNumber?: boolean;
  /** Where the server can sort by it: a detail read for every key, or a field of the search index. */
  readonly serverSort?:
    { by: 'key' } | { by: 'detail'; detail: RedisKeyDetailColumn } | { by: 'field' };
  text(row: RedisKeyRow): string;
  sortValue(row: RedisKeyRow): SortValue;
}

export const KEY_COLUMN = 'Key';
export const VALUE_COLUMN = 'Value';
export const EXPIRY_COLUMN = 'Expires in';
export const ENCODING_COLUMN = 'Encoding';
export const IDLE_COLUMN = 'Idle';

/** What a cell shows when the server has no answer, or refuses it. */
const NO_VALUE = '–';

const numberOf = (value: string | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

const count = (value: string | null | undefined): string =>
  value === null || value === undefined ? NO_VALUE : Number(value).toLocaleString('en-US');

/** Seconds as one unit: `42s`, `5m`, `3h`, `12d`. */
function idleText(seconds: string | null | undefined): string {
  const value = numberOf(seconds);
  if (value === null) return NO_VALUE;
  if (value < 60) return `${value}s`;
  if (value < 3600) return `${Math.floor(value / 60)}m`;
  if (value < 86_400) return `${Math.floor(value / 3600)}h`;
  return `${Math.floor(value / 86_400)}d`;
}

/** When the key goes, on the clock: keys read at different moments compare rightly. No expiry comes after every time. */
function expiresAt({ details, readAt }: RedisKeyRow): number | null {
  const ttl = numberOf(details.ttlMs);
  if (ttl === null || ttl === -2) return null;
  return ttl === -1 ? Infinity : readAt + ttl;
}

const key: KeyColumn = {
  name: KEY_COLUMN,
  width: 300,
  serverSort: { by: 'key' },
  text: row => row.key.display,
  sortValue: row => row.key.display
};

const memory: KeyColumn = {
  name: 'Memory',
  width: 100,
  isNumber: true,
  serverSort: { by: 'detail', detail: 'memory' },
  text: ({ details }) =>
    details.memoryBytes ? formatRedisByteSize(details.memoryBytes) : NO_VALUE,
  sortValue: ({ details }) => numberOf(details.memoryBytes)
};

const expiry: KeyColumn = {
  name: EXPIRY_COLUMN,
  width: 110,
  serverSort: { by: 'detail', detail: 'ttl' },
  text: ({ details }) => (details.ttlMs === undefined ? NO_VALUE : formatRedisTtl(details.ttlMs)),
  sortValue: expiresAt
};

export const NAME_COLUMNS: readonly KeyColumn[] = [
  key,
  {
    name: VALUE_COLUMN,
    width: 380,
    // A database sort would have to read every value.
    text: ({ details }) => details.preview ?? NO_VALUE,
    sortValue: ({ details }) => details.preview ?? null
  },
  {
    name: 'Type',
    width: 90,
    serverSort: { by: 'detail', detail: 'type' },
    text: ({ details }) => redisTypeLabel(details.type ?? NO_VALUE),
    sortValue: ({ details }) => (details.type ? redisTypeLabel(details.type) : null)
  },
  {
    name: 'Length',
    width: 100,
    isNumber: true,
    serverSort: { by: 'detail', detail: 'length' },
    text: ({ details }) => count(details.length),
    sortValue: ({ details }) => numberOf(details.length)
  },
  memory,
  expiry,
  {
    name: ENCODING_COLUMN,
    width: 110,
    serverSort: { by: 'detail', detail: 'encoding' },
    text: ({ details }) => details.encoding ?? NO_VALUE,
    sortValue: ({ details }) => details.encoding ?? null
  },
  {
    name: IDLE_COLUMN,
    width: 90,
    isNumber: true,
    serverSort: { by: 'detail', detail: 'idle' },
    text: ({ details }) => idleText(details.idleSeconds),
    sortValue: ({ details }) => numberOf(details.idleSeconds)
  }
];

function fieldColumn(field: string): KeyColumn {
  const textOf = (row: RedisKeyRow) => row.fields?.[field];
  return {
    // The grid finds a column by its name, and an index may call a field `Key`.
    name: [KEY_COLUMN, memory.name, EXPIRY_COLUMN].includes(field) ? `${field} (field)` : field,
    width: 160,
    serverSort: { by: 'field' },
    text: row => textOf(row) ?? '',
    sortValue(row) {
      const text = textOf(row);
      if (text === undefined || text.trim() === '') return null;
      const value = Number(text);
      return Number.isFinite(value) ? value : text;
    }
  };
}

/** The columns of a search by content: the index's fields, and what the server cannot search but tells about a key. */
export function contentColumns(fields: readonly string[]): readonly KeyColumn[] {
  return [
    { ...key, serverSort: undefined },
    ...fields.map(fieldColumn),
    { ...memory, serverSort: undefined },
    { ...expiry, serverSort: undefined }
  ];
}

function compare(a: string | number, b: string | number): number {
  // In a column of mixed values numbers come first.
  if (typeof a !== typeof b) return typeof a === 'number' ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The positions of `values` in order. A key without a value stays last in either direction. */
export function sortedOrder(values: readonly SortValue[], direction: 'ASC' | 'DESC'): number[] {
  const sign = direction === 'ASC' ? 1 : -1;
  return values
    .map((_, index) => index)
    .sort((i, j) => {
      const a = values[i];
      const b = values[j];
      if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
      return sign * compare(a, b);
    });
}
