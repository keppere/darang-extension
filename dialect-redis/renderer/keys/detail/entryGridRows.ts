// ──────────────────────────────────────────────
// A key's entries and their unsaved changes as the grid takes them.
// ──────────────────────────────────────────────

import type {
  CellEdit,
  EditabilityContext,
  FieldInfo,
  PendingInsert,
  RowDelete
} from '@shared/types/query.types';
import { ENTRY_KINDS, type RedisEntriesType, type RedisEntry } from './redisEntries';
import type { RedisKeyDraft } from './redisKeyDraft';

const TABLE = 'entries';
const ID_FIELD = '(entry id)';

export const ENTRY_EDITABILITY: EditabilityContext = {
  canEdit: true,
  canInsert: true,
  isJoinQuery: false,
  tables: { [TABLE]: { database: '', pkColumns: [ID_FIELD], pkInResult: true } }
};

export const entryRowId = (row: Readonly<Record<string, unknown>>): string => String(row[ID_FIELD]);

export function entryFields(type: RedisEntriesType, isEditable: boolean): FieldInfo[] {
  const field = (name: string): FieldInfo => ({
    name,
    type: 'TEXT',
    nullable: false,
    orgName: name,
    orgTable: TABLE
  });
  return [
    { ...field(ID_FIELD), hidden: true },
    ...ENTRY_KINDS[type].columns.map(name => ({
      ...field(name),
      // The server gives a stream entry its id, and never changes one.
      isEditable: isEditable && type !== 'stream',
      ...(name === 'ID' && { isGenerated: true })
    }))
  ];
}

interface EntryGridRows {
  readonly rows: Record<string, string>[];
  readonly edits: CellEdit[];
  readonly deletes: RowDelete[];
  readonly inserts: PendingInsert[];
}

export function entryGridRows(
  type: RedisEntriesType,
  entries: readonly RedisEntry[],
  draft: RedisKeyDraft
): EntryGridRows {
  const { columns } = ENTRY_KINDS[type];
  const edits: CellEdit[] = [];
  const deletes: RowDelete[] = [];
  const rows = entries.map(({ id, cells }) => {
    const change = draft.changed[id];
    const rowKey = JSON.stringify({ [ID_FIELD]: id });
    if (change?.isDeleted) {
      deletes.push({ rowKey, orgTable: TABLE, database: '', pkValues: {} });
    }
    const row: Record<string, string> = { [ID_FIELD]: id };
    columns.forEach((name, i) => {
      const typed = change?.typed[i];
      row[name] = typed ?? cells[i].display;
      if (typed === undefined) return;
      edits.push({
        rowKey,
        orgTable: TABLE,
        database: '',
        pkValues: {},
        field: name,
        orgName: name,
        originalValue: cells[i].display,
        newValue: typed
      });
    });
    return row;
  });
  const inserts = draft.added.map(({ id, typed }) => ({
    id,
    orgTable: TABLE,
    database: '',
    columnValues: Object.fromEntries(columns.map((name, i) => [name, typed[i]])),
    validationErrors: {},
    insertAtIndex: entries.length
  }));
  return { rows, edits, deletes, inserts };
}
