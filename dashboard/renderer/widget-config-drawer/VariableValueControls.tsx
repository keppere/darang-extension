import { useState, useEffect } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { DashboardVariable } from '@shared/types/query.types';
import { Combobox, MultiSelectCombobox, Input } from '@host/renderer/ui';
import {
  connectHostConnection,
  executeWidgetQuery,
  getHostConnection,
  isHostConnectionConnected
} from '@host/renderer/query';
import { expandVariables } from '@ext/dashboard/renderer/utils/dashboard';
import { assessWidgetSql } from '@host/shared/sql';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('dashboard-variables');

/** Option lists never need more than this many rows. */
const VARIABLE_OPTIONS_MAX_ROWS = 1_000;

interface Props {
  variables: DashboardVariable[];
  onChangeValue: (name: string, value: string | string[]) => void;
  defaultConnectionId?: string;
  defaultDatabase?: string;
  /** When provided, each row gets an edit (pencil) icon that calls this with the variable's index. */
  onEdit?: (index: number) => void;
  /** When provided, each row gets a delete (trash) icon that calls this with the variable's index. */
  onDelete?: (index: number) => void;
}

// Lets the user pick the active value for each dashboard variable — the same
// controls the old dashboard-level variables bar rendered, now available from
// inside the widget editor since every widget shares the same variable set.
export function VariableValueControls({
  variables,
  onChangeValue,
  defaultConnectionId,
  defaultDatabase,
  onEdit,
  onDelete
}: Props) {
  const [queryOptions, setQueryOptions] = useState<Record<string, string[]>>({});

  useEffect(() => {
    if (variables.length === 0) return;

    const fetchQueryVariables = async () => {
      const newOpts: Record<string, string[]> = {};

      for (const v of variables) {
        if (v.type === 'query' && v.querySql?.trim()) {
          const connId = v.connectionId || defaultConnectionId;
          if (!connId) continue;

          try {
            if (!isHostConnectionConnected(connId)) {
              await connectHostConnection(connId);
            }

            const dialect = getHostConnection(connId)?.dialect;
            if (!dialect) continue;
            const expandedSql = expandVariables(
              v.querySql,
              variables,
              new Date(),
              new Date(),
              dialect
            );
            // A variable's option query is user text too: read-only and bounded like a widget.
            if (!assessWidgetSql(expandedSql, dialect).allowed) continue;
            const res = await executeWidgetQuery({
              connectionId: connId,
              sql: expandedSql,
              database: defaultDatabase,
              runId: crypto.randomUUID(),
              maxRows: VARIABLE_OPTIONS_MAX_ROWS
            });

            if (res.rows && res.rows.length > 0) {
              const firstCol = res.fields[0]?.name;
              if (firstCol) {
                const fetched = res.rows.map(r => String(r[firstCol] ?? '')).filter(Boolean);
                newOpts[v.name] = Array.from(new Set(fetched));
              }
            }
          } catch (err) {
            log.error('Failed to run variable options query', err, { variable: v.name });
          }
        }
      }

      setQueryOptions(newOpts);
    };

    fetchQueryVariables();
  }, [variables, defaultConnectionId, defaultDatabase]);

  if (variables.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      {variables.map((v, i) => {
        const effectiveOptions =
          v.type === 'query' ? queryOptions[v.name] || v.options || [] : v.options || [];

        const comboboxOpts = [
          ...(v.includeAll ? [{ value: '$__all', label: 'All (*)' }] : []),
          ...effectiveOptions.map(opt => ({ value: opt, label: opt }))
        ];

        return (
          <div key={v.name} className="flex items-center justify-between gap-2">
            <label
              className="text-text-secondary min-w-0 shrink-0 truncate text-[11px] font-medium"
              title={`$${v.name}`}
            >
              {v.label || v.name}
            </label>
            <div className="flex min-w-0 shrink-0 items-center gap-1">
              <div className="w-32 shrink-0">
                {v.type === 'textbox' ? (
                  <Input
                    type="text"
                    value={String(v.value || '')}
                    onChange={e => onChangeValue(v.name, e.target.value)}
                    placeholder="Value..."
                    className="h-7! py-1! text-xs!"
                  />
                ) : v.multi ? (
                  <MultiSelectCombobox
                    options={comboboxOpts}
                    selectedValues={Array.isArray(v.value) ? v.value : v.value ? [v.value] : []}
                    onChange={vals => onChangeValue(v.name, vals)}
                    placeholder="Select..."
                  />
                ) : (
                  <Combobox
                    options={comboboxOpts}
                    value={String(Array.isArray(v.value) ? v.value[0] || '' : v.value || '')}
                    onChange={val => onChangeValue(v.name, val)}
                  />
                )}
              </div>
              {onEdit && (
                <button
                  type="button"
                  title="Edit variable"
                  onClick={() => onEdit(i)}
                  className="text-text-muted hover:text-accent hover:bg-bg-hover flex h-6 w-6 shrink-0 items-center justify-center rounded"
                >
                  <Pencil size={12} />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  title="Delete variable"
                  onClick={() => onDelete(i)}
                  className="text-text-muted hover:text-error hover:bg-bg-hover flex h-6 w-6 shrink-0 items-center justify-center rounded"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
