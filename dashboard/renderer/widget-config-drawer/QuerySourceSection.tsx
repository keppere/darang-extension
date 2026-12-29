import type { HostConnectionSummary } from '@host/renderer/query';
import { SegmentedControl } from '@host/renderer/ui';
import { getConnectionCapabilities, offersQueryModeChoice } from '@host/renderer/dialects';
import type { WidgetQueryMode } from '@ext/dashboard/renderer/utils/dashboard';
import { QUERY_MODE_LABELS } from '@ext/dashboard/renderer/utils/queryModeText';
import { DatasourceOption } from './options';

export interface QuerySourceSectionProps {
  connectionId: string;
  database: string;
  setSource: (source: { connectionId: string; database: string }) => void;
  configs: readonly HostConnectionSummary[];
  queryMode?: WidgetQueryMode;
  setQueryMode?: (mode: WidgetQueryMode) => void;
  offersQueryModes?: boolean;
}

/** Where a widget's query runs, and in which language. */
export function QuerySourceSection({
  connectionId,
  database,
  setSource,
  configs,
  queryMode,
  setQueryMode,
  offersQueryModes
}: QuerySourceSectionProps) {
  // Widgets always run read-only; engines without a native read-only mode rely on the SQL
  // analysis alone, which the user is told here.
  const selected = configs.find(c => c.id === connectionId);
  const lexicalOnly =
    selected !== undefined &&
    getConnectionCapabilities(selected.dialect).nativeReadOnlyMode === 'none';
  const selectedOffersQueryModes =
    offersQueryModes ?? (selected !== undefined && offersQueryModeChoice(selected.dialect));

  return (
    <>
      <DatasourceOption
        connectionId={connectionId}
        database={database}
        onChange={setSource}
        configs={configs}
      />
      {lexicalOnly && (
        <p className="text-text-muted -mt-2 text-xs" data-testid="widget-readonly-note">
          Widget queries are read-only. This database type has no engine-level read-only mode, so
          they are checked by reading the query only.
        </p>
      )}

      {selectedOffersQueryModes && setQueryMode && (
        <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-3">
          <SegmentedControl<WidgetQueryMode>
            label="Query language"
            value={queryMode ?? 'sql'}
            onChange={setQueryMode}
            options={[
              { value: 'sql', label: QUERY_MODE_LABELS.sql },
              { value: 'esql', label: QUERY_MODE_LABELS.esql },
              { value: 'dsl', label: QUERY_MODE_LABELS.dsl }
            ]}
          />
        </div>
      )}
    </>
  );
}
