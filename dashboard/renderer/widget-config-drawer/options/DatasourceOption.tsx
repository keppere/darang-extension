import type { HostConnectionSummary } from '@host/renderer/query';
import { Combobox } from '@host/renderer/ui';
import { useConnectionDatabases } from './useConnectionDatabases';

interface DatasourceOptionProps {
  connectionId: string;
  database: string;
  onChange: (source: { connectionId: string; database: string }) => void;
  configs: readonly HostConnectionSummary[];
}

/** The connection and database a widget or a query variable runs on. */
export function DatasourceOption({
  connectionId,
  database,
  onChange,
  configs
}: DatasourceOptionProps) {
  const { databases, isLoading, expectPick } = useConnectionDatabases(
    connectionId,
    database,
    preselected => onChange({ connectionId, database: preselected })
  );
  const connection = configs.find(c => c.id === connectionId);
  const isMissing = Boolean(connectionId) && !connection;
  const databaseOptions =
    !database || databases.includes(database) ? databases : [database, ...databases];

  return (
    <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
      <span className="text-text-secondary text-xs font-semibold">Datasource Connection</span>

      <Combobox
        label="Connection"
        placeholder="Choose a connection"
        error={
          isMissing ? 'The connection used here no longer exists. Choose a connection.' : undefined
        }
        options={configs.map(c => ({ value: c.id, label: c.name }))}
        value={connection ? connectionId : ''}
        onChange={id => {
          if (id === connectionId) return;
          expectPick(id);
          onChange({ connectionId: id, database: '' });
        }}
      />

      <Combobox
        label="Database"
        disabled={!connection || isLoading}
        placeholder={
          isLoading
            ? 'Loading databases…'
            : connection?.database && databases.includes(connection.database)
              ? `Connection default (${connection.database})`
              : 'Connection default'
        }
        options={databaseOptions.map(db => ({ value: db, label: db }))}
        value={connection ? database : ''}
        onChange={db => onChange({ connectionId, database: db })}
      />
    </div>
  );
}
