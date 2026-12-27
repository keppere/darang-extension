import { useCallback } from 'react';
import { Badge, type MenuItem } from '@host/renderer/ui';
import {
  copiedIndexForm,
  indexKeysText,
  readIndexKeys
} from '@ext/dialect-mongodb/shared/indexChanges';
import type { IndexFormFlags, IndexFormTexts } from '@ext/dialect-mongodb/shared/indexForm';
import type { MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { MongoTable, type MongoTableProps } from '../table/MongoTable';
import { changeIndexes } from './indexChanges.store';
import { indexColumns, indexMark, isNewRow, rowIdOfRow, type IndexRow } from './indexRows';

const TEXT_COLUMNS: ReadonlyMap<string, keyof IndexFormTexts> = new Map([
  ['Name', 'name'],
  ['Expires after', 'expireAfter'],
  ['Only documents that match', 'partialFilter'],
  ['Collation', 'collation']
]);
const FLAG_COLUMNS: ReadonlyMap<string, keyof IndexFormFlags> = new Map([
  ['Unique', 'isUnique'],
  ['Sparse', 'isSparse'],
  ['Hidden', 'isHidden']
]);
const YES_NO = ['yes', 'no'];

/** Why the index can be neither hidden nor dropped. */
export const refusalOf = (row: IndexRow, changeRefusal: string | undefined) =>
  row.kind === 'new' ? undefined : (changeRefusal ?? row.index.protection);

export function IndexesTable({
  tabId,
  indexes,
  rows,
  filter,
  changeRefusal,
  onOpen,
  onSelect,
  onRefused
}: {
  readonly tabId: string;
  readonly indexes: readonly MongoIndex[];
  readonly rows: readonly IndexRow[];
  readonly filter: string;
  readonly changeRefusal: string | undefined;
  readonly onOpen: (row: IndexRow) => void;
  readonly onSelect: (row: IndexRow) => void;
  readonly onRefused: (reason: string) => void;
}) {
  const remove = (row: IndexRow) => {
    const refusal = refusalOf(row, changeRefusal);
    if (refusal) onRefused(refusal);
    else if (row.kind === 'new') changeIndexes(tabId, { type: 'discard', id: row.id });
    else changeIndexes(tabId, { type: 'toggleDrop', index: row.name });
  };
  const menuItems = (row: IndexRow): MenuItem[] => {
    if (row.kind === 'new') {
      return [{ label: 'Discard New Index', danger: true, onClick: () => remove(row) }];
    }
    const { index, isHidden, isDropped } = row;
    const isRefused = refusalOf(row, changeRefusal) !== undefined;
    return [
      {
        label: isHidden ? 'Unhide Index' : 'Hide Index',
        disabled: isRefused || isDropped,
        onClick: () => changeIndexes(tabId, { type: 'toggleHidden', index })
      },
      {
        label: 'Duplicate Index',
        disabled: changeRefusal !== undefined || copiedIndexForm(index) === undefined,
        onClick: () => changeIndexes(tabId, { type: 'duplicate', index })
      },
      { divider: true },
      {
        label: isDropped ? 'Keep Index' : 'Drop Index',
        danger: !isDropped,
        disabled: isRefused,
        onClick: () => remove(row)
      }
    ];
  };
  const cellIcon = useCallback(
    (row: IndexRow, column: string) =>
      column === 'Name' && row.kind === 'there' && row.index.isBuilding ? (
        <Badge variant="warning">building</Badge>
      ) : null,
    []
  );
  return (
    <MongoTable
      tableKey="mongo-indexes"
      testId="mongo-indexes"
      rows={rows}
      rowId={rowIdOfRow}
      columns={indexColumns(indexes)}
      filter={filter}
      onOpen={onOpen}
      onSelect={onSelect}
      menuItems={menuItems}
      onDelete={remove}
      cellIcon={cellIcon}
      isNew={isNewRow}
      markOf={indexMark}
      editor={indexEditor(tabId, changeRefusal)}
      emptyText="No indexes."
    />
  );
}

/** A new index can be written in its row. Of one that is there, only whether it is hidden can change. */
function indexEditor(
  tabId: string,
  changeRefusal: string | undefined
): NonNullable<MongoTableProps<IndexRow>['editor']> {
  return {
    open: (row, column) => {
      const flag = FLAG_COLUMNS.get(column);
      if (row.kind === 'there') {
        const isFixed = refusalOf(row, changeRefusal) !== undefined || row.isDropped;
        if (flag !== 'isHidden' || isFixed) return null;
        return { text: row.isHidden ? 'yes' : 'no', choices: YES_NO };
      }
      const { form } = row.change;
      if (flag) return { text: form[flag] ? 'yes' : 'no', choices: YES_NO };
      if (column === 'Keys') return { text: indexKeysText(form.keys), language: 'code' };
      const field = TEXT_COLUMNS.get(column);
      return field ? { text: form[field] } : null;
    },
    commit: (row, column, text) => {
      if (row.kind === 'there') {
        changeIndexes(tabId, { type: 'toggleHidden', index: row.index });
        return undefined;
      }
      const { id } = row;
      if (column === 'Keys') {
        const typed = readIndexKeys(text);
        if (!typed.ok) return typed.problem;
        changeIndexes(tabId, { type: 'setKeys', id, keys: typed.keys });
        return undefined;
      }
      const flag = FLAG_COLUMNS.get(column);
      const field = TEXT_COLUMNS.get(column);
      if (flag) {
        const action = { type: 'setFlag', flag, isOn: text === 'yes' } as const;
        changeIndexes(tabId, { type: 'edit', id, action });
      } else if (field) {
        changeIndexes(tabId, { type: 'edit', id, action: { type: 'setText', field, text } });
      }
      return undefined;
    }
  };
}
