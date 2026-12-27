import { useMemo } from 'react';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { documentTable } from '@ext/dialect-mongodb/shared/documentPage';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoValueKind } from '@ext/dialect-mongodb/shared/mongoValue';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';

interface PreviewRow {
  readonly at: number;
  readonly cells: Readonly<Record<string, unknown>>;
}

const NUMBERS: ReadonlySet<MongoValueKind | undefined> = new Set([
  'int',
  'long',
  'double',
  'decimal'
]);

const rowId = ({ at }: PreviewRow) => String(at);

/** Documents with a column for each field, in the order they came. */
export function PreviewTable({
  documentEjsons,
  onOpen
}: {
  readonly documentEjsons: readonly string[];
  readonly onOpen: (at: number) => void;
}) {
  const { columns, rows } = useMemo(() => {
    const table = documentTable(
      documentEjsons.map(readEjsonObject).map(value => ({
        kind: 'document',
        value,
        byteLength: bsonByteLength(value)
      }))
    );
    return {
      columns: table.columns.map(({ name, kind }): MongoColumn<PreviewRow> => ({
        name,
        isNumber: NUMBERS.has(kind),
        text: ({ cells }) => (cells[name] === '' ? undefined : String(cells[name]))
      })),
      rows: table.rows.map((cells, at): PreviewRow => ({ at, cells }))
    };
  }, [documentEjsons]);
  return (
    <MongoTable
      tableKey="mongo-stage-preview"
      testId="mongo-stage-preview-table"
      rows={rows}
      rowId={rowId}
      columns={columns}
      isSortable={false}
      isEmbedded
      onOpen={({ at }) => onOpen(at)}
      emptyText="No documents."
    />
  );
}
