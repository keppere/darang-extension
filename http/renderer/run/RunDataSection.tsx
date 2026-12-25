import { useState } from 'react';
import { Database, FileSpreadsheet, X } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { DatabaseQuery, HttpRunData } from '@ext/http/shared/run/run.types';
import { QueryFields } from '../database/QueryFields';

function DataPreview({ data, notes }: { data: HttpRunData; notes: readonly string[] }) {
  const { columns, rowCount, firstRows } = data;
  return (
    <div className="flex flex-col gap-1" data-testid="http-run-data">
      <p className="text-text-secondary m-0 text-xs">
        {rowCount.toLocaleString('en')} {rowCount === 1 ? 'row' : 'rows'}, one iteration each. Use a
        column as <code className="font-mono">{`{{${columns[0]}}}`}</code>. The values are not
        hidden in the report.
      </p>
      {notes.map(note => (
        <p key={note} className="text-status-warning m-0 text-xs">
          {note}
        </p>
      ))}
      <div className="border-border-subtle max-h-48 overflow-auto rounded-md border">
        <table className="text-text-primary border-collapse text-xs">
          <caption className="sr-only">The first rows</caption>
          <thead>
            <tr>
              {columns.map(column => (
                <th
                  key={column}
                  scope="col"
                  className="border-border-subtle bg-bg-surface max-w-60 truncate border-b px-2 py-1 text-left font-semibold"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {firstRows.map((row, index) => (
              <tr key={index}>
                {row.map((value, at) => (
                  <td
                    key={columns[at]}
                    title={value}
                    className="border-border-subtle max-w-60 truncate border-b px-2 py-1 font-mono"
                  >
                    {value ?? <span className="text-text-muted italic">no value</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rowCount > firstRows.length && (
        <p className="text-text-muted m-0 text-xs">These are the first {firstRows.length}.</p>
      )}
    </div>
  );
}

interface RunDataSectionProps {
  data: HttpRunData | undefined;
  notes: readonly string[];
  isBusy: boolean;
  onPickFile: () => void;
  onAsk: (query: DatabaseQuery) => void;
  onRemove: () => void;
}

/** Where the rows of a run come from: a file, or a query on a saved connection. */
export function RunDataSection({
  data,
  notes,
  isBusy,
  onPickFile,
  onAsk,
  onRemove
}: RunDataSectionProps) {
  const [query, setQuery] = useState<DatabaseQuery>({ connectionId: '', sql: '' });
  const [isAsking, setIsAsking] = useState(false);
  const isFromFile = data !== undefined && !data.isFromQuery;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          icon={<FileSpreadsheet size={13} />}
          disabled={isBusy}
          onClick={onPickFile}
        >
          {isFromFile ? 'Choose another file…' : 'Choose a data file…'}
        </Button>
        <Button
          size="sm"
          icon={<Database size={13} />}
          aria-expanded={isAsking}
          disabled={isBusy}
          onClick={() => setIsAsking(!isAsking)}
        >
          Use a database query…
        </Button>
        {data && (
          <>
            <span className="text-text-secondary min-w-0 truncate text-xs">{data.name}</span>
            <Button
              variant="icon"
              size="sm"
              title="Run without the data"
              aria-label="Run without the data"
              disabled={isBusy}
              onClick={onRemove}
            >
              <X size={13} />
            </Button>
          </>
        )}
      </div>
      {isAsking && (
        <>
          <QueryFields
            of="the run"
            query={query}
            onChange={setQuery}
            placeholder="SELECT id, email FROM customers LIMIT 100"
          />
          <div>
            <Button
              size="sm"
              disabled={isBusy || query.connectionId === '' || query.sql.trim() === ''}
              onClick={() => onAsk(query)}
            >
              Get the rows
            </Button>
          </div>
        </>
      )}
      {data ? (
        <DataPreview data={data} notes={notes} />
      ) : (
        <p className="text-text-muted m-0 text-xs">
          CSV, JSON or a query, with a row for each iteration, whose columns are variables.
        </p>
      )}
    </div>
  );
}
