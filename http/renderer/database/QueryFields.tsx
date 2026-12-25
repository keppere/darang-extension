import { lazy, Suspense } from 'react';
import { isQueriedInSql } from '@host/renderer/dialects';
import { useHostScopedConnectionsKeeping } from '@host/renderer/query';
import { Input, Select } from '@host/renderer/ui';
import { useThemeBase } from '@host/renderer/uiState';
import type { DatabaseQuery } from '@ext/http/shared/run/run.types';

const SqlEditor = lazy(async () => ({
  default: (await import('@host/renderer/sqlEditor')).SqlEditor
}));

interface QueryFieldsProps {
  /** Whose query it is, for the labels: "the check", "the run". */
  of: string;
  query: DatabaseQuery;
  onChange: (query: DatabaseQuery) => void;
  placeholder: string;
}

/** A saved connection that is asked in SQL, and the query. One that is not here any more stays chosen and says so. */
export function QueryFields({ of, query, onChange, placeholder }: QueryFieldsProps) {
  const theme = useThemeBase();
  const { connectionId, database, sql } = query;
  const connections = useHostScopedConnectionsKeeping(connectionId || undefined);
  const chosen = connections.find(({ id }) => id === connectionId);
  const offered = connections.filter(
    ({ id, dialect }) => id === connectionId || isQueriedInSql(dialect)
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex gap-1">
        <Select
          size="sm"
          className="min-w-0 flex-1"
          aria-label={`Connection of ${of}`}
          value={connectionId}
          options={[
            ...(connectionId === '' ? [{ value: '', label: 'Choose a connection…' }] : []),
            ...(connectionId !== '' && !chosen
              ? [{ value: connectionId, label: 'A connection that is not here' }]
              : []),
            ...offered.map(({ id, name }) => ({ value: id, label: name }))
          ]}
          // The database of one connection means nothing on another.
          onChange={({ target }) =>
            onChange({ ...query, connectionId: target.value, database: undefined })
          }
        />
        <div className="w-40 shrink-0">
          <Input
            size="sm"
            aria-label={`Database of ${of}`}
            placeholder={chosen?.database || 'Its own database'}
            spellCheck={false}
            autoComplete="off"
            value={database ?? ''}
            onChange={({ target }) => onChange({ ...query, database: target.value || undefined })}
          />
        </div>
      </div>
      <div
        role="group"
        aria-label={`Query of ${of}`}
        className="border-border h-28 overflow-hidden rounded-md border"
      >
        <Suspense fallback={<p className="text-text-muted p-2 text-xs">Loading the editor…</p>}>
          <SqlEditor
            value={sql}
            onChange={text => onChange({ ...query, sql: text })}
            connectionId={chosen?.id}
            database={database ?? chosen?.database}
            theme={theme}
            placeholder={placeholder}
          />
        </Suspense>
      </div>
    </div>
  );
}
