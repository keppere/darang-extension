// ──────────────────────────────────────────────
// `FT.SEARCH` and `FT.AGGREGATE` replies as grid rows: one row per document or
// group, one column per returned field, for RESP2 (flat arrays) and RESP3 (maps, as the console's type mapping gives
// them). Values stay as the reply's own elements; the caller formats cells. Process-neutral.
// ──────────────────────────────────────────────

export interface FtRows {
  /** Column names in the order they first appear (`key` and `score` first when present). */
  readonly columns: string[];
  readonly rows: Record<string, unknown>[];
  /** The total the server reports (all matches, not only this page). */
  readonly total: string | null;
  /** `FT.AGGREGATE … WITHCURSOR`: the cursor to read on from, `0` when done. */
  readonly cursor?: string;
}

const text = (value: unknown): string =>
  value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);

function get(map: unknown, name: string): unknown {
  if (map instanceof Map) {
    for (const [key, value] of map) if (text(key) === name) return value;
    return undefined;
  }
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    return (map as Record<string, unknown>)[name];
  }
  return undefined;
}

function isMapLike(value: unknown): boolean {
  return (
    value instanceof Map ||
    (!!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Uint8Array))
  );
}

/** The column of a document's own field named `key`, beside the `key` column of a search. */
export const FT_KEY_FIELD = '@key';

/**
 * `[f, v, f, v]` or a map, into `row`, recording new column names in order. A field named like something the reply says
 * about the document (`key`, `score`) gets an `@`, as queries write it.
 */
function addFields(row: Record<string, unknown>, fields: unknown, columns: string[]): void {
  const own = new Set(Object.keys(row));
  const put = (field: string, value: unknown) => {
    const name = own.has(field) ? `@${field}` : field;
    if (!columns.includes(name)) columns.push(name);
    row[name] = value;
  };
  if (Array.isArray(fields)) {
    for (let i = 0; i + 1 < fields.length; i += 2) put(text(fields[i]), fields[i + 1]);
  } else if (fields instanceof Map) {
    for (const [name, value] of fields) put(text(name), value);
  } else if (isMapLike(fields)) {
    for (const [name, value] of Object.entries(fields as Record<string, unknown>)) put(name, value);
  }
}

const flag = (args: readonly string[], name: string) =>
  args.some(arg => arg.toUpperCase() === name);

/** RESP3: `{ results: [{ id, score?, extra_attributes }], total_results }`. */
function fromResp3(reply: unknown, withKey: boolean): FtRows {
  const columns: string[] = withKey ? ['key'] : [];
  const rows: Record<string, unknown>[] = [];
  const results = get(reply, 'results');
  for (const result of Array.isArray(results) ? results : []) {
    const row: Record<string, unknown> = {};
    if (withKey) row.key = get(result, 'id');
    const score = get(result, 'score');
    if (score !== undefined) {
      if (!columns.includes('score')) columns.splice(withKey ? 1 : 0, 0, 'score');
      row.score = score;
    }
    addFields(row, get(result, 'extra_attributes'), columns);
    rows.push(row);
  }
  const total = get(reply, 'total_results');
  return { columns, rows, total: total === undefined ? null : text(total) };
}

/** Rows of an `FT.SEARCH` reply; `args` is the command (its flags decide the RESP2 layout). */
export function ftSearchRows(reply: unknown, args: readonly string[]): FtRows {
  if (isMapLike(reply)) return fromResp3(reply, true);
  if (!Array.isArray(reply) || reply.length === 0)
    return { columns: ['key'], rows: [], total: null };
  const noContent = flag(args, 'NOCONTENT');
  const withScores = flag(args, 'WITHSCORES');
  const withPayloads = flag(args, 'WITHPAYLOADS');
  const withSortKeys = flag(args, 'WITHSORTKEYS');
  const columns = ['key', ...(withScores ? ['score'] : [])];
  const rows: Record<string, unknown>[] = [];
  let i = 1;
  while (i < reply.length) {
    const row: Record<string, unknown> = { key: reply[i++] };
    if (withScores) row.score = reply[i++];
    if (withPayloads) {
      if (!columns.includes('payload')) columns.push('payload');
      row.payload = reply[i++];
    }
    if (withSortKeys) {
      if (!columns.includes('sortkey')) columns.push('sortkey');
      row.sortkey = reply[i++];
    }
    if (!noContent) addFields(row, reply[i++], columns);
    rows.push(row);
  }
  return { columns, rows, total: text(reply[0]) };
}

/** Rows of an `FT.AGGREGATE` reply (with or without `WITHCURSOR`). */
export function ftAggregateRows(reply: unknown, args: readonly string[]): FtRows {
  let body = reply;
  let cursor: string | undefined;
  if (
    flag(args, 'WITHCURSOR') &&
    Array.isArray(reply) &&
    reply.length === 2 &&
    !isMapLike(reply[1])
  ) {
    body = reply[0];
    cursor = text(reply[1]);
  }
  const result = isMapLike(body)
    ? fromResp3(body, false)
    : (() => {
        const columns: string[] = [];
        const rows: Record<string, unknown>[] = [];
        const items = Array.isArray(body) ? body : [];
        for (const fields of items.slice(1)) {
          const row: Record<string, unknown> = {};
          addFields(row, fields, columns);
          rows.push(row);
        }
        return { columns, rows, total: items.length > 0 ? text(items[0]) : null };
      })();
  return cursor === undefined ? result : { ...result, cursor };
}
