import type { DialectId } from '@shared/types/connection.types';

// ──────────────────────────────────────────────
// DuckdbQueryPlan — renders `EXPLAIN` output. DuckDB returns the plan as text, already laid out with box
// drawing characters, in a two-column result (`explain_key`, `explain_value`). A grid cell would wrap and clip
// it, so each plan is shown verbatim in a monospace block.
// ──────────────────────────────────────────────

/** True when a result is DuckDB `EXPLAIN` / `EXPLAIN ANALYZE` output (exact `explain_key, explain_value`). */
export function isDuckdbQueryPlan(
  fields: Array<{ name: string }>,
  dialect: DialectId | undefined
): boolean {
  return dialect === 'duckdb' && fields.map(f => f.name).join(',') === 'explain_key,explain_value';
}

export function DuckdbQueryPlan({ rows }: { rows: Array<Record<string, unknown>> }) {
  return (
    <div className="flex h-full flex-col gap-4 overflow-auto p-4">
      {rows.map((row, i) => (
        <section key={i} className="flex flex-col gap-1">
          <h3 className="text-text-muted text-xs font-medium">{String(row.explain_key ?? '')}</h3>
          <pre className="bg-bg-surface border-border text-text-primary rounded border p-3 text-xs leading-tight font-(--font-mono) whitespace-pre">
            {String(row.explain_value ?? '')}
          </pre>
        </section>
      ))}
    </div>
  );
}
