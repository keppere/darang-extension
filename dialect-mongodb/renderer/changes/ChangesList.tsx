import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Badge, Button, VirtualTree } from '@host/renderer/ui';
import type { DocumentLine } from '@ext/dialect-mongodb/shared/documentRows';
import { useOpenNodes } from '../documents/openNodes';
import { valueColour } from '../documents/valueColour';
import { changeKey, changeRows, changeSummary, type ChangeRow } from './changeRows';
import type { ChangeEntry } from './changesState';

const INDENT_PX = 16;
/** Deeper objects and arrays start closed. */
const OPEN_DEPTH = 3;
/** Where the text of a change starts, after its arrow. */
const DETAIL_PX = 28;

const OPERATION_BADGES: Readonly<Record<string, 'success' | 'info' | 'error'>> = {
  insert: 'success',
  update: 'info',
  replace: 'info',
  delete: 'error'
};

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23'
});

export function ChangesList({
  entries,
  showsCollection,
  isVisible
}: {
  readonly entries: readonly ChangeEntry[];
  /** A whole database is watched. */
  readonly showsCollection: boolean;
  readonly isVisible: boolean;
}) {
  const [openEntries, setOpenEntries] = useState<ReadonlySet<number>>(() => new Set());
  const { isOpenTo, toggle } = useOpenNodes();
  const rows = useMemo(
    () => changeRows(entries, openEntries, isOpenTo(OPEN_DEPTH)),
    [entries, openEntries, isOpenTo]
  );
  const toggleEntry = (id: number) =>
    setOpenEntries(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="h-full min-h-0" data-testid="mongo-changes-list">
      <VirtualTree
        rows={rows}
        getRowId={row => row.id}
        renderRow={row => (
          <Row
            row={row}
            showsCollection={showsCollection}
            onToggleEntry={toggleEntry}
            onToggleLine={toggle}
          />
        )}
        estimateRowSize={row => (row.kind === 'change' ? 28 : 20)}
        isVisible={isVisible}
        className="h-full overflow-y-auto"
      />
    </div>
  );
}

function Row({
  row,
  showsCollection,
  onToggleEntry,
  onToggleLine
}: {
  readonly row: ChangeRow;
  readonly showsCollection: boolean;
  readonly onToggleEntry: (id: number) => void;
  readonly onToggleLine: (id: string) => void;
}) {
  switch (row.kind) {
    case 'change':
      return (
        <EntryRow
          entry={row.entry}
          isOpen={row.isOpen}
          showsCollection={showsCollection}
          onToggle={onToggleEntry}
        />
      );
    case 'title':
      return (
        <p
          className="text-text-secondary m-0 pt-1 pr-2 text-xs font-medium break-words"
          style={{ paddingLeft: DETAIL_PX }}
        >
          {row.text}
        </p>
      );
    case 'line':
      return <LineRow line={row.line} onToggle={onToggleLine} />;
    default:
      return row satisfies never;
  }
}

function EntryRow({
  entry,
  isOpen,
  showsCollection,
  onToggle
}: {
  readonly entry: ChangeEntry;
  readonly isOpen: boolean;
  readonly showsCollection: boolean;
  readonly onToggle: (id: number) => void;
}) {
  const { change } = entry;
  const Arrow = isOpen ? ChevronDown : ChevronRight;
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="mongo-change"
      data-operation={change.operation}
      aria-expanded={isOpen}
      className="border-border-subtle h-7 w-full justify-start gap-2 rounded-none border-b px-2 text-left font-normal"
      onClick={() => onToggle(entry.id)}
    >
      <Arrow size={12} className="shrink-0" aria-hidden="true" />
      <time
        dateTime={new Date(change.at).toISOString()}
        className="text-text-muted shrink-0 font-mono text-xs"
      >
        {TIME.format(change.at)}
      </time>
      <span className="w-20 shrink-0">
        <Badge variant={OPERATION_BADGES[change.operation] ?? 'warning'}>{change.operation}</Badge>
      </span>
      {showsCollection && (
        <span className="text-text-secondary max-w-48 shrink-0 truncate font-mono text-xs">
          {change.collection}
        </span>
      )}
      <span className="text-text-primary max-w-72 shrink-0 truncate font-mono text-xs">
        {changeKey(change)}
      </span>
      <span className="text-text-secondary min-w-0 flex-1 truncate font-mono text-xs">
        {changeSummary(change)}
      </span>
    </Button>
  );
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
      className="flex items-start pr-2 font-mono text-xs leading-5"
      style={{ paddingLeft: DETAIL_PX + line.depth * INDENT_PX }}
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
