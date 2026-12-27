import { useCallback } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, type MenuItem } from '@host/renderer/ui';
import type { SchemaRow } from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoCollectionRef } from '../collectionTabs';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';
import { createIndexOn, filterDocumentsBy } from './schemaActions';

const INDENT_PX = 14;

/** What stands for many values has no name of its own. */
const PLACEHOLDERS: Partial<Record<SchemaRow['kind'], string>> = {
  items: 'each item',
  dataKeys: 'each key'
};

const OTHER_COLUMNS: readonly MongoColumn<SchemaRow>[] = [
  {
    name: 'Types',
    text: ({ types }) =>
      types.map(({ label, share }) => (share ? `${label} ${share}` : label)).join(', ')
  },
  { name: 'Present', text: ({ presence }) => presence?.text },
  { name: 'Examples', text: ({ examples }) => examples.join(', ') || undefined }
];
const TREE_COLUMNS: readonly MongoColumn<SchemaRow>[] = [
  { name: 'Field', text: ({ kind, name }) => PLACEHOLDERS[kind] ?? name, extraWidth: 60 },
  ...OTHER_COLUMNS
];
/** Without the fields around it, only the whole path says which one it is. */
const PATH_COLUMNS: readonly MongoColumn<SchemaRow>[] = [
  { name: 'Field', text: ({ id }) => id },
  ...OTHER_COLUMNS
];

const rowId = ({ id }: SchemaRow) => id;

export function SchemaTable({
  target,
  rows,
  filter,
  onToggle,
  onOpen,
  onSelect
}: {
  readonly target: MongoCollectionRef;
  /** The lines that are not folded away; with a filter, all of them. */
  readonly rows: readonly SchemaRow[];
  readonly filter: string;
  readonly onToggle: (id: string) => void;
  readonly onOpen: (row: SchemaRow) => void;
  readonly onSelect: (row: SchemaRow) => void;
}) {
  const isFiltered = filter.trim() !== '';
  const fold = useCallback(
    ({ id, depth, name, toggle }: SchemaRow, column: string) => {
      if (column !== 'Field' || isFiltered) return null;
      const Chevron = toggle === 'open' ? ChevronDown : ChevronRight;
      return (
        <span className="inline-flex w-3 justify-center" style={{ marginLeft: depth * INDENT_PX }}>
          {toggle && (
            <Button
              variant="icon"
              size="sm"
              className="size-4! p-0!"
              aria-label={`${toggle === 'open' ? 'Close' : 'Open'} ${name}`}
              aria-expanded={toggle === 'open'}
              data-testid="mongo-schema-toggle"
              onClick={() => onToggle(id)}
              onDoubleClick={event => event.stopPropagation()}
            >
              <Chevron size={12} aria-hidden="true" />
            </Button>
          )}
        </span>
      );
    },
    [isFiltered, onToggle]
  );
  const menuItems = ({ id, queryPath, toggle }: SchemaRow): MenuItem[] => [
    ...(toggle && !isFiltered
      ? [
          {
            label: toggle === 'open' ? 'Close This Field' : 'Open This Field',
            onClick: () => onToggle(id)
          }
        ]
      : []),
    { divider: true },
    {
      label: 'Filter Documents by This Field',
      disabled: queryPath === undefined,
      onClick: () => queryPath !== undefined && filterDocumentsBy(target, queryPath)
    },
    {
      label: 'Create Index on This Field',
      disabled: queryPath === undefined,
      onClick: () => queryPath !== undefined && createIndexOn(target, queryPath)
    }
  ];
  return (
    <MongoTable
      tableKey="mongo-schema"
      testId="mongo-schema-fields"
      rows={rows}
      rowId={rowId}
      columns={isFiltered ? PATH_COLUMNS : TREE_COLUMNS}
      filter={filter}
      isSortable={false}
      onOpen={onOpen}
      onSelect={onSelect}
      menuItems={menuItems}
      cellIcon={fold}
      emptyText="No fields."
    />
  );
}
