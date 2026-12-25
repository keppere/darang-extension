import type { DashboardWidgetSource } from '@shared/types/query.types';
import { Combobox } from '@host/renderer/ui';
import { useWidgetSources } from '@host/renderer/widgetSources';

const QUERY = '';

export interface DataFromOptionProps {
  source: DashboardWidgetSource | undefined;
  onChange: (source: DashboardWidgetSource | undefined) => void;
}

/** A database query, or a source an installed extension adds. Nothing to choose while there is none. */
export function DataFromOption({ source, onChange }: DataFromOptionProps) {
  const sources = useWidgetSources();
  if (sources.length === 0 && !source) return null;

  const isMissing = source !== undefined && !sources.some(({ id }) => id === source.kind);
  return (
    <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
      <Combobox
        label="Data from"
        value={source?.kind ?? QUERY}
        onChange={kind => {
          if (kind === (source?.kind ?? QUERY)) return;
          onChange(kind === QUERY ? undefined : { kind, config: {} });
        }}
        options={[
          { value: QUERY, label: 'Database query' },
          ...sources.map(({ id, label }) => ({ value: id, label })),
          ...(isMissing ? [{ value: source.kind, label: 'An extension that is not here' }] : [])
        ]}
      />
    </div>
  );
}
