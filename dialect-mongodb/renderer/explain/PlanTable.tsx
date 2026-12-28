import { useCallback } from 'react';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';
import type { PlanRow } from './planRows';
import { FLAG_TEXTS, numberText, stageHeading } from './planText';

const INDENT_PX = 14;

const nodeOf = (row: PlanRow) => (row.kind === 'stage' ? row.node : undefined);

const numberColumn = (
  name: string,
  field: 'docsExamined' | 'keysExamined' | 'returned' | 'timeMs'
): MongoColumn<PlanRow> => ({
  name,
  isNumber: true,
  text: row => {
    const value = nodeOf(row)?.[field];
    return value === undefined ? undefined : numberText(value);
  }
});

const STAGE: readonly MongoColumn<PlanRow>[] = [
  {
    name: 'Stage',
    extraWidth: 60,
    text: row => (row.kind === 'stage' ? stageHeading(row.node).name : row.name)
  },
  {
    name: 'What it does',
    text: row => (row.kind === 'stage' ? stageHeading(row.node).meaning : undefined)
  },
  {
    name: 'Look at this',
    text: row =>
      nodeOf(row)
        ?.flags.map(flag => FLAG_TEXTS[flag].name)
        .join(', ') || undefined,
    tone: () => 'warning'
  }
];
const REST: readonly MongoColumn<PlanRow>[] = [
  { name: 'Index', text: row => nodeOf(row)?.indexName },
  {
    name: 'Details',
    text: row =>
      nodeOf(row)
        ?.facts.map(({ name, text }) => `${name}: ${text}`)
        .join('; ') || undefined
  }
];
const PLANNED = [...STAGE, ...REST];
const MEASURED = [
  ...STAGE,
  numberColumn('Documents examined', 'docsExamined'),
  numberColumn('Keys examined', 'keysExamined'),
  numberColumn('Returned', 'returned'),
  numberColumn('Time (ms)', 'timeMs'),
  ...REST
];

const rowId = ({ id }: PlanRow) => id;

export function PlanTable({
  rows,
  hasNumbers,
  onOpen,
  onSelect
}: {
  readonly rows: readonly PlanRow[];
  readonly hasNumbers: boolean;
  readonly onOpen: (row: PlanRow) => void;
  readonly onSelect: (row: PlanRow) => void;
}) {
  const indent = useCallback(
    (row: PlanRow, column: string) =>
      column === 'Stage' && row.kind === 'stage' ? (
        <span
          data-testid="mongo-explain-stage"
          data-stage={row.node.stage}
          style={{ marginLeft: row.depth * INDENT_PX }}
        />
      ) : null,
    []
  );
  return (
    <MongoTable
      tableKey={hasNumbers ? 'mongo-explain-measured' : 'mongo-explain'}
      testId="mongo-explain-plan"
      rows={rows}
      rowId={rowId}
      columns={hasNumbers ? MEASURED : PLANNED}
      isSortable={false}
      onOpen={onOpen}
      onSelect={onSelect}
      cellIcon={indent}
      emptyText="No stages."
    />
  );
}
