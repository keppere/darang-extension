import type { HostConnectionSummary } from '@host/renderer/query';
import { Combobox } from '@host/renderer/ui';

interface DatasourceOptionProps {
  connectionId: string;
  setConnectionId: (c: string) => void;
  database: string;
  setDatabase: (db: string) => void;
  configs: readonly HostConnectionSummary[];
  databases: string[];
  loadingDbs: boolean;
}

export function DatasourceOption({
  connectionId,
  setConnectionId,
  database,
  setDatabase,
  configs,
  databases,
  loadingDbs
}: DatasourceOptionProps) {
  return (
    <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
      <span className="text-text-secondary text-xs font-semibold">Datasource Connection</span>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Connection</label>
        <Combobox
          options={[
            { value: '', label: '(Inherit Dashboard default)' },
            ...configs.map(c => ({ value: c.id, label: c.name }))
          ]}
          value={connectionId}
          onChange={val => {
            setConnectionId(val);
            setDatabase('');
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Database</label>
        <Combobox
          disabled={loadingDbs}
          placeholder={loadingDbs ? 'Loading databases…' : 'Select database...'}
          options={[
            { value: '', label: '(Default database)' },
            ...databases.map(db => ({ value: db, label: db }))
          ]}
          value={database}
          onChange={setDatabase}
        />
      </div>
    </div>
  );
}
