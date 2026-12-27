// ──────────────────────────────────────────────
// The key table's rows as the grid takes them: the columns' texts, a key's unsaved changes laid over its row, the
// order of a local sort, and the footer.
// ──────────────────────────────────────────────

import type { GridTone } from '@host/renderer/grid';
import type { CellEdit, EditabilityContext, FieldInfo } from '@shared/types/query.types';
import type { RedisKeyDraftRecord } from '../detail/redisDrafts.store';
import { parseExpiry } from '../redisExpiry';
import { formatRedisTtl } from '../redisKeysFormat';
import {
  ENCODING_COLUMN,
  EXPIRY_COLUMN,
  KEY_COLUMN,
  NAME_COLUMNS,
  VALUE_COLUMN,
  contentColumns,
  sortedOrder,
  type KeyColumn,
  type RedisKeyRow
} from './keyColumns';
import { hasMoreKeys, type RedisKeyListState, type RedisKeySearch } from './redisKeyListReducer';

const TABLE = 'keys';
/** Holds a row's key bytes, which tell it apart; two keys may be shown alike. */
const ID_FIELD = '(key bytes)';

export type KeyGridRow = Record<string, string>;

export const KEY_EDITABILITY: EditabilityContext = {
  canEdit: true,
  canInsert: false,
  isJoinQuery: false,
  tables: { [TABLE]: { database: '', pkColumns: [ID_FIELD], pkInResult: true } }
};

export function columnsOf(search: RedisKeySearch): readonly KeyColumn[] {
  return search.mode === 'content' ? contentColumns(search.fields) : NAME_COLUMNS;
}

export const gridRowId = (row: Readonly<Record<string, unknown>>): string => String(row[ID_FIELD]);

export function gridFields(columns: readonly KeyColumn[]): FieldInfo[] {
  const field = (name: string): FieldInfo => ({
    name,
    type: 'TEXT',
    nullable: false,
    orgName: name,
    orgTable: TABLE
  });
  return [
    { ...field(ID_FIELD), hidden: true },
    ...columns.map(({ name, isNumber }) => ({
      ...field(name),
      ...(isNumber && { type: 'INT' }),
      ...((name === EXPIRY_COLUMN || name === ENCODING_COLUMN) && {
        cellKind: 'status' as const
      }),
      // Enter opens the detail, which the grid asks for only on an editable cell.
      isEditable: true
    }))
  ];
}

/** Under an hour the time stands out. */
export function keyTone(value: string, column: string): GridTone {
  if (column !== EXPIRY_COLUMN || value === 'no expiry' || !/\d/.test(value)) return 'muted';
  return /[dh]/.test(value) ? 'neutral' : 'warning';
}

export function gridRows(
  rows: readonly RedisKeyRow[],
  columns: readonly KeyColumn[]
): KeyGridRow[] {
  return rows.map(row => ({
    [ID_FIELD]: row.key.bytes,
    ...Object.fromEntries(columns.map(column => [column.name, column.text(row)]))
  }));
}

function draftTexts({ draft, preview }: RedisKeyDraftRecord): [column: string, text: string][] {
  const texts: [string, string][] = [];
  if (draft.name !== undefined) texts.push([KEY_COLUMN, draft.name]);
  if (preview !== undefined) texts.push([VALUE_COLUMN, preview.replace(/\s+/g, ' ')]);
  if (draft.expiry !== undefined) {
    const ttl = parseExpiry(draft.expiry);
    texts.push([EXPIRY_COLUMN, ttl === undefined ? draft.expiry : formatRedisTtl(ttl ?? '-1')]);
  }
  return texts;
}

/** Lays the unsaved changes over the rows, with the edits that mark them. */
export function withDrafts(
  rows: readonly KeyGridRow[],
  columns: readonly KeyColumn[],
  drafts: ReadonlyMap<string, RedisKeyDraftRecord>
): { rows: KeyGridRow[]; edits: CellEdit[] } {
  const edits: CellEdit[] = [];
  if (drafts.size === 0) return { rows: [...rows], edits };
  const shown = rows.map(row => {
    const record = drafts.get(gridRowId(row));
    if (!record) return row;
    const texts = draftTexts(record).filter(([name]) => columns.some(c => c.name === name));
    for (const [name, text] of texts) {
      edits.push({
        rowKey: JSON.stringify({ [ID_FIELD]: gridRowId(row) }),
        orgTable: TABLE,
        database: '',
        pkValues: {},
        field: name,
        orgName: name,
        originalValue: row[name],
        newValue: text
      });
    }
    return { ...row, ...Object.fromEntries(texts) };
  });
  return { rows: shown, edits };
}

/** The order of a local sort; the server's own order needs none. */
export function localOrder(
  { rows, shown }: Pick<RedisKeyListState, 'rows' | 'shown'>,
  columns: readonly KeyColumn[]
): number[] | undefined {
  const { sort } = shown;
  const column = columns.find(({ name }) => name === sort?.column);
  if (sort?.type !== 'local' || !column) return undefined;
  return sortedOrder(rows.map(column.sortValue), sort.direction);
}

const count = (n: number) => n.toLocaleString('en-US');

export function footerText(state: RedisKeyListState): string {
  if (state.sortProgress !== undefined) {
    return `Reading ${count(state.sortProgress)} keys to sort them…`;
  }
  const { search } = state.shown;
  const loaded = state.rows.length;
  const isEveryKey = search.mode === 'name' && search.text.trim() === '' && search.type === '';
  const total = state.total ?? (isEveryKey ? state.databaseSize : undefined);
  const noun = (n: number) => (n === 1 ? 'key' : 'keys');
  if (!hasMoreKeys(state)) return `${count(loaded)} ${noun(loaded)}`;
  // DBSIZE counts keys that expired and are not gone yet, or that came since: it is no less than what is shown.
  if (total !== undefined && total > loaded) {
    return `${count(loaded)} of ${count(total)} ${noun(total)}`;
  }
  return `${count(loaded)}+ keys`;
}
