import { MongoTable } from '../table/MongoTable';
import type { MongoColumn, Tone } from '../table/mongoTableRows';
import { changeCells } from './changeRows';
import type { ChangeEntry } from './changesState';

const TONES: Readonly<Record<string, Tone>> = {
  insert: 'success',
  update: 'neutral',
  replace: 'neutral',
  delete: 'error'
};

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23'
});

export const changeTime = (at: number) => TIME.format(at);

const COLLECTION: MongoColumn<ChangeEntry> = {
  name: 'Collection',
  text: ({ change }) => change.collection
};
const columnsWith = (
  ...collection: readonly MongoColumn<ChangeEntry>[]
): readonly MongoColumn<ChangeEntry>[] => [
  { name: 'Time', text: ({ change }) => changeTime(change.at), sortBy: ({ id }) => id },
  {
    name: 'Change',
    text: ({ change }) => change.operation,
    tone: operation => TONES[operation] ?? 'warning'
  },
  ...collection,
  { name: '_id', text: ({ change }) => changeCells(change).key || undefined },
  { name: 'Changed fields', text: ({ change }) => changeCells(change).changed || undefined },
  { name: 'Document', text: ({ change }) => changeCells(change).document || undefined }
];
const COLUMNS = columnsWith();
const DATABASE_COLUMNS = columnsWith(COLLECTION);

export const changeId = ({ id }: ChangeEntry) => String(id);

export function ChangesTable({
  entries,
  showsCollection,
  onOpen,
  onSelect
}: {
  readonly entries: readonly ChangeEntry[];
  /** A whole database is watched. */
  readonly showsCollection: boolean;
  readonly onOpen: (entry: ChangeEntry) => void;
  readonly onSelect: (entry: ChangeEntry) => void;
}) {
  return (
    <MongoTable
      tableKey={showsCollection ? 'mongo-changes-database' : 'mongo-changes'}
      testId="mongo-changes-list"
      rows={entries}
      rowId={changeId}
      columns={showsCollection ? DATABASE_COLUMNS : COLUMNS}
      onOpen={onOpen}
      onSelect={onSelect}
      emptyText="No changes yet."
    />
  );
}
