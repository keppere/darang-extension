// ──────────────────────────────────────────────
// Reads what a request of the key table asks for, in parts, so that the first rows of a long search show at once.
// ──────────────────────────────────────────────

import { extensionInvoke } from '@host/renderer/ipc';
import {
  REDIS_KEY_DETAILS_MAX,
  REDIS_KEY_DETAIL_COLUMNS,
  type RedisKeyDetailColumn,
  type RedisKeyDetails
} from '@ext/dialect-redis/shared/redisKeyDetails';
import {
  REDIS_KEY_LOAD_LIMIT,
  createKeyDeduper,
  type RedisBytes,
  type RedisScanPage
} from '@ext/dialect-redis/shared/redisKeys';
import { normalizeRedisMatchPattern } from '../redisKeysFormat';
import { readRedis } from '../redisRequest';
import {
  NAME_COLUMNS,
  contentColumns,
  sortedOrder,
  type RedisKeyRow,
  type SortValue
} from './keyColumns';
import {
  LIST_START,
  type RedisKeyListRequest,
  type RedisKeyPosition,
  type RedisKeyQuery,
  type RedisKeyRowsLoaded,
  type RedisKeySearch
} from './redisKeyListReducer';

/** Most keys a database sort reads: their names are all held in the window. */
export const KEY_SORT_MAX = 100_000;
/** Enough for one page of a sort's scan to come back in a fraction of a second, so Stop and the count stay live. */
const SORT_SCAN_KEYS = REDIS_KEY_LOAD_LIMIT / 2;

type NameSearch = Extract<RedisKeySearch, { mode: 'name' }>;
type ContentSearch = Extract<RedisKeySearch, { mode: 'content' }>;

export interface RedisKeySource {
  readonly connectionId: string;
  readonly database: number;
}

export interface LoadKeysInput {
  readonly source: RedisKeySource;
  readonly query: RedisKeyQuery;
  readonly request: RedisKeyListRequest;
  /** Where the shown rows end; a `first` request starts over. */
  readonly position: RedisKeyPosition;
  /** The keys that are shown: SCAN may give one again. */
  readonly shownKeys: readonly RedisBytes[];
  readonly signal: AbortSignal;
  readonly onLoaded: (loaded: RedisKeyRowsLoaded) => void;
  readonly onSortProgress: (read: number) => void;
}

function readDetails(
  { connectionId, database }: RedisKeySource,
  keys: readonly RedisBytes[],
  columns: readonly RedisKeyDetailColumn[],
  signal: AbortSignal
): Promise<RedisKeyDetails[]> {
  return readRedis(connectionId, signal, requestId =>
    extensionInvoke('redis:key-details', {
      connectionId,
      database,
      keys: keys.map(key => key.bytes),
      columns: [...columns],
      requestId
    })
  );
}

/** The rows of `keys`; a key that is gone by now has none. */
export async function readKeyRows(
  source: RedisKeySource,
  keys: readonly RedisBytes[],
  signal: AbortSignal
): Promise<RedisKeyRow[]> {
  const rows: RedisKeyRow[] = [];
  for (let at = 0; at < keys.length; at += REDIS_KEY_DETAILS_MAX) {
    const part = keys.slice(at, at + REDIS_KEY_DETAILS_MAX);
    const details = await readDetails(source, part, REDIS_KEY_DETAIL_COLUMNS, signal);
    const readAt = Date.now();
    part.forEach((key, i) => {
      if (details[i].type !== 'none') rows.push({ key, details: details[i], readAt });
    });
  }
  return rows;
}

function scanPage(
  { connectionId, database }: RedisKeySource,
  search: NameSearch,
  cursor: RedisKeyPosition['cursor'],
  pageKeys: number,
  signal: AbortSignal
): Promise<RedisScanPage> {
  return readRedis(connectionId, signal, requestId =>
    extensionInvoke('redis:scan-keys', {
      connectionId,
      database,
      match: normalizeRedisMatchPattern(search.text),
      type: search.type || undefined,
      cursor,
      pageKeys,
      requestId
    })
  );
}

function deduperOf(keys: readonly RedisBytes[]) {
  const deduper = createKeyDeduper(KEY_SORT_MAX);
  keys.forEach(key => deduper.isNew(key));
  return deduper;
}

/** Shows `count` more keys: those that wait first, then what the scan finds, part by part. */
async function loadByName(input: LoadKeysInput, search: NameSearch, start: RedisKeyPosition) {
  const { source, request, signal, onLoaded } = input;
  const seen = deduperOf(request.kind === 'first' ? [] : [...input.shownKeys, ...start.waiting]);
  let position = start;
  let missing = request.count;
  let databaseSize: number | undefined;
  let restartedNodes = 0;
  const isAtEnd = () => position.isComplete && position.waiting.length === 0;
  while (missing > 0 && !isAtEnd()) {
    if (position.waiting.length === 0) {
      const page = await scanPage(source, search, position.cursor, missing, signal);
      if (page.totalKeys !== undefined) databaseSize = Number(page.totalKeys);
      restartedNodes += page.restartedNodes ?? 0;
      position = {
        ...position,
        cursor: page.cursor,
        waiting: page.keys.filter(key => seen.isNew(key)),
        isComplete: page.done
      };
    }
    const keys = position.waiting.slice(0, missing);
    position = { ...position, waiting: position.waiting.slice(missing) };
    const rows = await readKeyRows(source, keys, signal);
    missing -= rows.length;
    // A rare name takes many scans that find nothing: the rows before it stay until there is an answer.
    if (rows.length === 0 && !isAtEnd()) continue;
    onLoaded({ rows, position, databaseSize, restartedNodes });
    restartedNodes = 0;
  }
}

function tooManyKeys(): Error {
  return new Error(
    `A database sort reads every matching key, and there are more than ${KEY_SORT_MAX.toLocaleString('en-US')}. ` +
      'Search for fewer keys first, or sort the rows that are shown (Local).'
  );
}

/** Every matching key in the order of the sort. Redis cannot sort keys, so the window reads the column and does. */
async function sortedKeys(
  { source, query, signal, onSortProgress }: LoadKeysInput,
  search: NameSearch
): Promise<{ keys: RedisBytes[]; databaseSize?: number; restartedNodes?: number }> {
  const { sort } = query;
  const column = NAME_COLUMNS.find(({ name }) => name === sort?.column);
  if (!sort || !column?.serverSort) return { keys: [] };
  const deduper = deduperOf([]);
  const keys: RedisBytes[] = [];
  let databaseSize: number | undefined;
  let restartedNodes = 0;
  let cursor: RedisKeyPosition['cursor'];
  let isDone = false;
  while (!isDone) {
    const page = await scanPage(source, search, cursor, SORT_SCAN_KEYS, signal);
    if (page.totalKeys !== undefined) databaseSize = Number(page.totalKeys);
    restartedNodes += page.restartedNodes ?? 0;
    const isUnfiltered = search.text.trim() === '' && search.type === '';
    for (const key of page.keys) if (deduper.isNew(key)) keys.push(key);
    if (keys.length > KEY_SORT_MAX || (isUnfiltered && (databaseSize ?? 0) > KEY_SORT_MAX)) {
      throw tooManyKeys();
    }
    onSortProgress(keys.length);
    cursor = page.cursor;
    isDone = page.done;
  }
  const values: SortValue[] = [];
  for (let at = 0; at < keys.length; at += REDIS_KEY_DETAILS_MAX) {
    const part = keys.slice(at, at + REDIS_KEY_DETAILS_MAX);
    const details =
      column.serverSort.by === 'detail'
        ? await readDetails(source, part, [column.serverSort.detail], signal)
        : [];
    const readAt = Date.now();
    part.forEach((key, i) =>
      values.push(column.sortValue({ key, details: details[i] ?? {}, readAt }))
    );
  }
  return {
    keys: sortedOrder(values, sort.direction).map(index => keys[index]),
    databaseSize,
    restartedNodes
  };
}

async function loadSorted(input: LoadKeysInput, search: NameSearch) {
  const { source, request, signal, onLoaded } = input;
  let { position } = input;
  let databaseSize: number | undefined;
  let restartedNodes: number | undefined;
  if (request.kind === 'first') {
    const sorted = await sortedKeys(input, search);
    ({ databaseSize, restartedNodes } = sorted);
    position = { ...LIST_START, waiting: sorted.keys, isComplete: true };
  }
  const total =
    input.shownKeys.length * (request.kind === 'first' ? 0 : 1) + position.waiting.length;
  const keys = position.waiting.slice(0, request.count);
  onLoaded({
    rows: await readKeyRows(source, keys, signal),
    position: { ...position, waiting: position.waiting.slice(request.count) },
    total,
    databaseSize,
    restartedNodes
  });
}

async function loadByContent(input: LoadKeysInput, search: ContentSearch, start: RedisKeyPosition) {
  const { source, query, request, signal, onLoaded } = input;
  const { connectionId } = source;
  const sort = query.sort?.type === 'database' ? query.sort : null;
  const at = contentColumns(search.fields).findIndex(({ name }) => name === sort?.column);
  // The columns are the key and then the fields, in the index's order.
  const sortField = sort ? search.fields[at - 1] : undefined;
  const found = await readRedis(connectionId, signal, requestId =>
    extensionInvoke('redis:search-query', {
      connectionId,
      database: 0,
      index: search.index,
      query: search.query,
      offset: start.offset,
      count: request.count,
      ...(search.fields.length > 0 && { fields: [...search.fields] }),
      ...(sort &&
        sortField !== undefined && {
          sortBy: { field: sortField, direction: sort.direction }
        }),
      requestId
    })
  );
  const rows = await readKeyRows(
    source,
    found.rows.map(row => row.key),
    signal
  );
  const fieldsOf = new Map(found.rows.map(row => [row.key.bytes, row.fields]));
  const offset = start.offset + found.rows.length;
  const total = found.total === null ? undefined : Number(found.total);
  onLoaded({
    rows: rows.map(row => ({ ...row, fields: fieldsOf.get(row.key.bytes) })),
    position: {
      ...LIST_START,
      offset,
      isComplete: found.rows.length < request.count || offset >= (total ?? Infinity)
    },
    total
  });
}

export async function loadKeys(input: LoadKeysInput): Promise<void> {
  const { search, sort } = input.query;
  const start = input.request.kind === 'first' ? LIST_START : input.position;
  if (search.mode === 'content') await loadByContent(input, search, start);
  else if (sort?.type === 'database') await loadSorted(input, search);
  else await loadByName(input, search, start);
}
