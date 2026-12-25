import { useMemo, useState } from 'react';
import { Database, Download } from 'lucide-react';
import { AbcGrid } from '@host/renderer/grid';
import { formatBytesKB } from '@host/renderer/platform';
import { Button, ContextMenu, Select } from '@host/renderer/ui';
import { MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import type { HttpReplyTable, ReplyList } from '@ext/http/shared/replyTable';
import { isMasked } from '@ext/http/shared/tableValues';
import { httpApi } from '@ext/http/renderer/http.api';
import { exportTable, TABLE_FORMATS } from './exportTable';
import { gridOfRows } from './gridOfRows';
import { InsertDialog } from './InsertDialog';
import { useLoaded } from './useLoaded';

type ReadyTable = Extract<HttpReplyTable, { ok: true }>;

const NOTHING: [] = [];
const NOOP = () => undefined;

const counted = (count: number, one: string): string =>
  `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

const listLabel = ({ path, count, hasObjects }: ReplyList): string =>
  `${path} (${counted(count, hasObjects ? 'row' : 'value')})`;

function refusalOf({ reason }: Extract<HttpReplyTable, { ok: false }>): string {
  switch (reason) {
    case 'too-large':
      return `Only bodies up to ${formatBytesKB(MAX_FORMATTED_BYTES)} are shown as a table.`;
    case 'not-json':
      return 'This reply is not complete JSON, so it has no table.';
    case 'no-list':
      return 'There is no list in this reply, so it has no rows.';
    default:
      return reason satisfies never;
  }
}

/** What the table leaves out. */
function limitsOf({ rows, rowCount, columns, columnCount, lists, listCount }: ReadyTable): string {
  const part = (shown: number, all: number, one: string) =>
    shown < all ? [`the first ${shown.toLocaleString()} of ${counted(all, one)}`] : [];
  const parts = [
    ...part(rows.length, rowCount, 'row'),
    ...part(columns.length, columnCount, 'column'),
    ...part(lists.length, listCount, 'list')
  ];
  return parts.length === 0 ? '' : `This table has ${parts.join(' and ')}.`;
}

function ExportButton({ table, isDisabled }: { table: ReadyTable; isDisabled: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  return (
    <>
      <Button
        size="sm"
        icon={<Download size={13} />}
        disabled={isDisabled}
        aria-haspopup="menu"
        aria-expanded={menu !== undefined}
        onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom + 2 });
        }}
      >
        Export
      </Button>
      {menu && (
        <ContextMenu
          {...menu}
          items={TABLE_FORMATS.map(format => ({
            label: `${format.label}…`,
            onClick: () => void exportTable(table, table.path, format)
          }))}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}

/** A list of a JSON reply as rows, to read, export or insert into a database table. For another reply, mount anew. */
export function ReplyTable({ replyId }: { replyId: string }) {
  const [path, setPath] = useState<string>();
  const [isInserting, setIsInserting] = useState(false);
  const {
    value: table,
    error,
    isLoading
  } = useLoaded(JSON.stringify([replyId, path]), () => httpApi.readTable(replyId, path));
  const grid = useMemo(() => (table?.ok ? gridOfRows(table) : undefined), [table]);
  const hasMasked = useMemo(
    () => table?.ok === true && table.rows.some(row => row.some(isMasked)),
    [table]
  );

  if (error !== undefined) {
    return (
      <p role="alert" className="text-text-secondary p-4 text-xs">
        {error}
      </p>
    );
  }
  if (!table) return <p className="text-text-muted p-4 text-xs">Reading the rows…</p>;
  if (!table.ok || !grid) {
    return (
      <p className="text-text-secondary p-4 text-xs" data-testid="http-table-refusal">
        {table.ok ? '' : refusalOf(table)}
      </p>
    );
  }
  const limits = limitsOf(table);
  const isEmpty = table.rows.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="http-table">
      <div className="border-border-subtle flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="max-w-md min-w-40 flex-1">
          <Select
            size="sm"
            aria-label="List to show"
            data-testid="http-table-list"
            value={path ?? table.path}
            options={table.lists.map(list => ({ value: list.path, label: listLabel(list) }))}
            onChange={event => setPath(event.target.value)}
          />
        </div>
        {!isEmpty && (
          <div className="ml-auto flex items-center gap-1">
            <ExportButton table={table} isDisabled={isLoading} />
            <Button
              size="sm"
              icon={<Database size={13} />}
              disabled={isLoading}
              onClick={() => setIsInserting(true)}
            >
              Insert into a table…
            </Button>
          </div>
        )}
      </div>
      {(limits !== '' || hasMasked) && (
        <p role="note" className="text-text-secondary m-0 shrink-0 px-3 py-1.5 text-xs">
          {[limits, hasMasked ? 'Secrets are hidden here, and in an export.' : '']
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
      {isEmpty ? (
        <p className="text-text-muted p-4 text-xs">This list is empty.</p>
      ) : (
        <div className="min-h-0 flex-1">
          <AbcGrid
            key={table.path}
            fields={grid.fields}
            rows={grid.rows}
            pendingEdits={NOTHING}
            pendingDeletes={NOTHING}
            pendingInserts={NOTHING}
            editabilityContext={null}
            onCellValueChanged={NOOP}
            onPendingInsertCellChange={NOOP}
            onCellContextMenu={NOOP}
          />
        </div>
      )}
      {isInserting && <InsertDialog table={table} onClose={() => setIsInserting(false)} />}
    </div>
  );
}
