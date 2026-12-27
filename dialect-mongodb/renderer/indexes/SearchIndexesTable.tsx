import type { MenuItem } from '@host/renderer/ui';
import { readStoredObject } from '@ext/dialect-mongodb/shared/formText';
import type { SearchIndexKind } from '@ext/dialect-mongodb/shared/searchIndexOps';
import { MongoTable, type MongoTableProps } from '../table/MongoTable';
import { changeIndexes } from './indexChanges.store';
import {
  isNewRow,
  rowIdOfRow,
  SEARCH_INDEX_COLUMNS,
  SEARCH_KIND_LABELS,
  searchIndexMark,
  type SearchIndexRow
} from './indexRows';

const KINDS: readonly SearchIndexKind[] = ['search', 'vectorSearch'];

export const isDefinitionFixed = (row: SearchIndexRow, changeRefusal: string | undefined) =>
  row.kind === 'there' &&
  (changeRefusal !== undefined || row.isDropped || row.index.status === 'DELETING');

export function SearchIndexesTable({
  tabId,
  rows,
  filter,
  changeRefusal,
  onOpen,
  onSelect,
  onRefused
}: {
  readonly tabId: string;
  readonly rows: readonly SearchIndexRow[];
  readonly filter: string;
  readonly changeRefusal: string | undefined;
  readonly onOpen: (row: SearchIndexRow) => void;
  readonly onSelect: (row: SearchIndexRow) => void;
  readonly onRefused: (reason: string) => void;
}) {
  const remove = (row: SearchIndexRow) => {
    if (row.kind === 'new') changeIndexes(tabId, { type: 'discard', id: row.id });
    else if (changeRefusal) onRefused(changeRefusal);
    else changeIndexes(tabId, { type: 'toggleDropSearch', index: row.name });
  };
  const menuItems = (row: SearchIndexRow): MenuItem[] => {
    if (row.kind === 'new') {
      return [{ label: 'Discard New Search Index', danger: true, onClick: () => remove(row) }];
    }
    return [
      {
        label: row.isDropped ? 'Keep Search Index' : 'Drop Search Index',
        danger: !row.isDropped,
        disabled: changeRefusal !== undefined,
        onClick: () => remove(row)
      }
    ];
  };
  return (
    <MongoTable
      tableKey="mongo-search-indexes"
      testId="mongo-search-indexes"
      rows={rows}
      rowId={rowIdOfRow}
      columns={SEARCH_INDEX_COLUMNS}
      filter={filter}
      onOpen={onOpen}
      onSelect={onSelect}
      menuItems={menuItems}
      onDelete={remove}
      isNew={isNewRow}
      markOf={searchIndexMark}
      editor={searchIndexEditor(tabId, changeRefusal)}
      emptyText="No search indexes. $search, $searchMeta and $vectorSearch need one."
    />
  );
}

function searchIndexEditor(
  tabId: string,
  changeRefusal: string | undefined
): NonNullable<MongoTableProps<SearchIndexRow>['editor']> {
  return {
    open: (row, column) => {
      if (column === 'Definition' && !isDefinitionFixed(row, changeRefusal)) {
        return { text: row.definition, language: 'code' };
      }
      if (row.kind === 'there') return null;
      if (column === 'Name') return { text: row.name };
      const choices = KINDS.map(kind => SEARCH_KIND_LABELS[kind]);
      return column === 'Type' ? { text: SEARCH_KIND_LABELS[row.searchKind], choices } : null;
    },
    commit: (row, column, text) => {
      if (column === 'Definition') {
        const typed = readStoredObject(text);
        if (!typed.ok) return typed.problem;
      }
      if (row.kind === 'there') {
        changeIndexes(tabId, { type: 'editSearch', index: row.index, definition: text });
        return undefined;
      }
      const { id } = row;
      if (column === 'Type') {
        const kind = KINDS.find(candidate => SEARCH_KIND_LABELS[candidate] === text);
        if (kind)
          changeIndexes(tabId, { type: 'editNewSearch', id, action: { type: 'setKind', kind } });
        return undefined;
      }
      const field = column === 'Name' ? 'name' : 'definition';
      const action = { type: 'setText', field, text } as const;
      changeIndexes(tabId, { type: 'editNewSearch', id, action });
      return undefined;
    }
  };
}
