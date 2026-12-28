import { useMemo } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, VirtualTree } from '@host/renderer/ui';
import type { DocumentLine } from '@ext/dialect-mongodb/shared/documentRows';
import { useOpenNodes } from '../documents/openNodes';
import { valueColour } from '../documents/valueColour';
import { VersionCell } from '../documents/VersionCell';
import { DetailList } from '../table/DetailList';
import { changeCells, detailRows, type DetailRow } from './changeRows';
import { changeTime } from './ChangesTable';
import type { ChangeEntry } from './changesState';

const INDENT_PX = 16;
/** Deeper objects and arrays start closed. */
const OPEN_DEPTH = 3;
const LINE_HEIGHT = 20;

/** A change in full: what it changed, and the document before and after it. */
export function ChangeDetails({
  entry,
  isVisible
}: {
  readonly entry: ChangeEntry;
  readonly isVisible: boolean;
}) {
  const { isOpenTo, toggle } = useOpenNodes();
  const rows = useMemo(() => detailRows(entry, isOpenTo(OPEN_DEPTH)), [entry, isOpenTo]);
  const { change } = entry;
  const { key } = changeCells(change);
  return (
    <div data-testid="mongo-change-details" className="flex min-h-0 flex-1 flex-col">
      <DetailList
        details={[
          { label: 'Time', value: changeTime(change.at) },
          { label: 'Collection', value: change.collection },
          { label: '_id', value: key && <code className="font-mono">{key}</code> },
          { label: 'New name', value: change.renamedTo }
        ]}
      />
      <div className="border-border min-h-0 flex-1 border-t">
        <VirtualTree
          rows={rows}
          getRowId={({ id }) => id}
          renderRow={row => <Row row={row} onToggle={toggle} />}
          estimateRowSize={() => LINE_HEIGHT}
          isVisible={isVisible}
          className="h-full overflow-y-auto"
        />
      </div>
    </div>
  );
}

function Row({
  row,
  onToggle
}: {
  readonly row: DetailRow;
  readonly onToggle: (id: string) => void;
}) {
  switch (row.kind) {
    case 'title':
      return (
        <p className="text-text-secondary m-0 px-3 pt-2 pb-1 text-xs font-medium break-words">
          {row.text}
        </p>
      );
    case 'line':
      return <LineRow line={row.line} onToggle={onToggle} />;
    case 'field':
      return (
        <table className="w-full table-fixed border-collapse text-xs">
          <tbody>
            <tr data-testid="mongo-change-field" data-changed={row.isChanged}>
              <th className="border-border-subtle w-1/5 border-b px-3 py-1 text-left align-top font-mono font-normal break-words">
                {row.name}
              </th>
              <VersionCell value={row.before} isChanged={row.isChanged} />
              <VersionCell value={row.after} isChanged={row.isChanged} />
            </tr>
          </tbody>
        </table>
      );
    default:
      return row satisfies never;
  }
}

function LineRow({
  line,
  onToggle
}: {
  readonly line: DocumentLine;
  readonly onToggle: (id: string) => void;
}) {
  const isOpen = line.toggle === 'open';
  return (
    <div
      className="flex items-start pr-3 pl-2 font-mono text-xs leading-5"
      style={{ marginLeft: line.depth * INDENT_PX }}
    >
      <span className="w-5 shrink-0">
        {line.toggle && (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${line.key?.slice(0, -1) ?? 'item'}`}
            onClick={() => onToggle(line.id)}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </Button>
        )}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap select-text">
        {line.key !== undefined && <span className="text-text-primary">{line.key} </span>}
        <span className={valueColour(line.valueKind)}>{line.text}</span>
        {line.note && <span className="text-text-muted ml-2 italic">{line.note}</span>}
      </span>
    </div>
  );
}
