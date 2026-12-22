import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, Input } from '@host/renderer/ui';
import { formatKubeTime, useKubeZone } from '../kubeTime';
import { genericOverview, overviewFor } from '../overview/index';
import type { KubeClusterConfig, KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { KubeTableResult } from '@ext/kubernetes/shared/types';
import type { ObjectSummary } from '../objectSummary';
import type { KubeLinkTarget } from '../columns';
import type { OverviewSection, OverviewTable } from '../overview/types';
import { REMOVE } from '../editing';
import { saveCollapsed, savedCollapsed } from '../objectViewCache';
import { EditableCell } from './edit/EditableCell';
import { EditableMap } from './edit/EditableMap';
import { EditableTable } from './edit/EditableTable';
import { useOverviewEdit } from './edit/editContext';
import { KubeRelatedLists } from './KubeRelatedLists';
import { KubeMetricsPanel } from './metrics/KubeMetricsPanel';
import { KubeGrid, type KubeGridColumn } from './KubeGrid';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-overview');

const copyValue = (value: string) =>
  void bestEffort(navigator.clipboard.writeText(value), 'copy secret value', log);

const TONE = {
  ok: 'text-success',
  warn: 'text-warning',
  error: 'text-error',
  neutral: 'text-text-muted'
} as const;

export interface KubeOverviewSectionsProps {
  clusterId: string;
  refObj: KubeObjectRef;
  object: Record<string, unknown> | null;
  summary: ObjectSummary;
  cluster?: KubeClusterConfig;
  events: KubeTableResult | null;
  /** The tab, so a menu's "Events" can scroll to this section. */
  tabId?: string;
  eventsLoading?: boolean;
  onOpenLink: (link: { kind: string; name: string; namespace?: string }) => void;
  // Secrets
  revealed: Record<string, string>;
  setRevealed: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  secretEdit: { key: string; value: string; isNew: boolean } | null;
  setSecretEdit: (val: { key: string; value: string; isNew: boolean } | null) => void;
  editSecretKey: (key: string) => Promise<void>;
  revealSecretKey: (key: string) => Promise<void>;
  saveSecretKey: () => Promise<void>;
  deleteSecretKeyAction: (key: string) => Promise<void>;
  // Node drain
  drainLines?: string[];
  stopDrainRef?: RefObject<(() => void) | null>;
  drainPanelRef?: React.Ref<HTMLDivElement>;
  // Busy / locked
  busy: string | null;
  locked: boolean;
  lockedTitle?: string;
}

/**
 * One table of a section as a grid. The columns, rows and links are built once per table (not per render), so a live update of
 * the page does not hand the grid new arrays and reset its widths and selection.
 */
function SectionTable({
  table,
  title,
  clusterId,
  namespace,
  emptyText: sectionEmptyText
}: {
  table: OverviewTable;
  /** The section's name: the accessible name of the editing buttons (`Add Ports`). */
  title?: string;
  clusterId: string;
  namespace?: string;
  emptyText?: string;
}) {
  const columns = useMemo<KubeGridColumn[]>(
    () => table.headers.map((h, i) => ({ name: h, kind: table.kinds?.[i] ?? 'text' })),
    [table]
  );
  const rows = useMemo(
    () =>
      table.lines.map(line => {
        const row: Record<string, unknown> = {};
        table.headers.forEach((h, i) => {
          row[h] = line[i] ?? '';
        });
        return row;
      }),
    [table]
  );
  const links = useMemo(
    () =>
      table.links
        ? table.lines.map((_, lineIdx) => {
            const rowLinks: Record<string, KubeLinkTarget | undefined> = {};
            table.headers.forEach((h, i) => {
              rowLinks[h] = table.links?.[lineIdx]?.[i];
            });
            return rowLinks;
          })
        : undefined,
    [table]
  );
  const controller = useOverviewEdit();
  const emptyText = sectionEmptyText ?? (title ? `No ${title.toLowerCase()}` : 'No items');
  const grid = (
    <KubeGrid
      clusterId={clusterId}
      namespace={namespace}
      columns={columns}
      rows={rows}
      links={links}
      emptyText={emptyText}
    />
  );
  if (table.edit) {
    return (
      <EditableTable
        table={table}
        edit={table.edit}
        label={title}
        clusterId={clusterId}
        namespace={namespace}
        idle={grid}
        emptyText={emptyText}
      />
    );
  }
  // A custom resource's Key/Value table: the Value cells that can be changed are drawn as a list, in the look of a section's rows.
  const cellEdits = table.cellEdits;
  // A table of more columns (a ResourceQuota's Resource, Used, Hard, %) with some editable cells: the same grid, each editable
  // cell a control, the rest text.
  if (
    controller?.enabled &&
    table.headers.length > 2 &&
    cellEdits?.some(line => line?.some(Boolean))
  ) {
    return (
      <div
        role="table"
        aria-label={title}
        className="grid gap-x-4 gap-y-1 text-xs"
        style={{ gridTemplateColumns: `repeat(${table.headers.length}, minmax(0, max-content))` }}
      >
        {table.headers.map(h => (
          <div key={h} role="columnheader" className="text-text-muted font-medium">
            {h}
          </div>
        ))}
        {table.lines.map((line, i) =>
          table.headers.map((header, c) => {
            const cellEdit = cellEdits[i]?.[c];
            return (
              <div key={`${line[0]}-${i}-${header}`} role="cell" className="break-all">
                {cellEdit ? (
                  <EditableCell
                    edit={cellEdit}
                    display={line[c] ?? ''}
                    label={`${line[0]} ${header}`}
                  />
                ) : (
                  (line[c] ?? '')
                )}
              </div>
            );
          })
        )}
      </div>
    );
  }
  if (controller?.enabled && cellEdits?.some(line => line?.[1])) {
    return (
      <dl className="m-0 grid grid-cols-[minmax(140px,max-content)_1fr] gap-x-3 gap-y-1 text-xs">
        {table.lines.map((line, i) => {
          const cellEdit = cellEdits[i]?.[1];
          return (
            <div key={`${line[0]}-${i}`} className="contents">
              <dt className="text-text-muted break-all">{line[0]}</dt>
              <dd className="m-0 break-all">
                {cellEdit ? (
                  <EditableCell edit={cellEdit} display={line[1]} label={line[0]} />
                ) : (
                  line[1]
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }
  return grid;
}

export function KubeOverviewSections({
  clusterId,
  refObj,
  object,
  summary,
  events,
  tabId,
  eventsLoading,
  onOpenLink,
  revealed,
  setRevealed,
  secretEdit,
  setSecretEdit,
  editSecretKey,
  revealSecretKey,
  saveSecretKey,
  deleteSecretKeyAction,
  drainLines,
  stopDrainRef,
  drainPanelRef,
  busy,
  locked,
  lockedTitle
}: KubeOverviewSectionsProps) {
  const idle = busy === null;
  const editController = useOverviewEdit();
  /** How many pairs a key/value block has now: the draft's when it was edited, so a heading counts what the block shows. */
  const pairCount = (path: string[], fallback: Array<[string, string]>): number => {
    if (!editController?.enabled) return fallback.length;
    const value = editController.valueAt(path);
    if (value === REMOVE) return 0;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value).length
      : fallback.length;
  };

  // Retrieve per-kind overview spec if available
  const overviewSpec = useMemo(
    () => overviewFor(refObj.group, refObj.kind ?? ''),
    [refObj.group, refObj.kind]
  );

  // Ages in the overview keep moving; the clock is state so rendering stays pure.
  const zone = useKubeZone();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const sections = useMemo(() => {
    if (!object) return null;
    try {
      // A kind without a page of its own (a custom resource) gets its spec and status laid out as they are.
      const ctx = { now, zone };
      const made = overviewSpec
        ? overviewSpec.summarize(object, ctx)
        : genericOverview(object, ctx);
      return made.length > 0 ? made : null;
    } catch {
      return null;
    }
  }, [overviewSpec, object, now, zone]);

  // Which groups the person folded or unfolded: kept for the tab, so a page built again after going cold shows the same sections open.
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() =>
    tabId ? savedCollapsed(tabId) : {}
  );
  useEffect(() => {
    if (tabId) saveCollapsed(tabId, collapsedGroups);
  }, [tabId, collapsedGroups]);

  type GroupedSectionItem =
    | { type: 'grouped'; group: string; collapsed: boolean; sections: OverviewSection[] }
    | { type: 'single'; section: OverviewSection };

  const groupedSections = useMemo(() => {
    if (!sections) return [];
    const items: GroupedSectionItem[] = [];
    let currentGroup: { group: string; collapsed: boolean; sections: OverviewSection[] } | null =
      null;

    for (const s of sections) {
      if (s.group) {
        if (currentGroup && currentGroup.group === s.group) {
          currentGroup.sections.push(s);
        } else {
          currentGroup = {
            group: s.group,
            collapsed: !!s.collapsed,
            sections: [s]
          };
          items.push({
            type: 'grouped',
            group: currentGroup.group,
            collapsed: currentGroup.collapsed,
            sections: currentGroup.sections
          });
        }
      } else {
        currentGroup = null;
        items.push({ type: 'single', section: s });
      }
    }
    return items;
  }, [sections]);

  const toggleGroup = useCallback((groupKey: string, initialCollapsed: boolean) => {
    setCollapsedGroups(prev => {
      const current = prev[groupKey] ?? initialCollapsed;
      return { ...prev, [groupKey]: !current };
    });
  }, []);

  const renderSectionContent = (section: OverviewSection) => {
    const table = section.table;
    // When editing is enabled, mapEdit replaces both rows and table for this section.
    const mapEditing = !!section.mapEdit && !!editController?.enabled;
    return (
      <div className="flex flex-col gap-1.5">
        {section.title && (
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            {section.title}
          </div>
        )}
        {mapEditing ? (
          <EditableMap
            path={section.mapEdit!.path}
            label={section.mapEdit!.label}
            clusterId={clusterId}
            namespace={refObj.namespace}
            fallbackEntries={section.rows.map(r => [r.label, r.value])}
          />
        ) : (
          section.rows.length > 0 && (
            <dl className="m-0 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1 text-xs">
              {section.rows.map((row, rIdx) => {
                const shown = row.link ? (
                  <button
                    type="button"
                    className="text-accent font-inherit cursor-pointer border-0 bg-transparent p-0 text-left hover:underline"
                    onClick={() => onOpenLink(row.link!)}
                  >
                    {row.value}
                  </button>
                ) : (
                  <span className={row.tone ? TONE[row.tone] : undefined}>{row.value}</span>
                );
                return (
                  <div key={`${row.label}-${rIdx}`} className="contents">
                    <dt className="text-text-muted">{row.label}</dt>
                    <dd
                      className={`m-0 break-all ${row.mono ? 'font-mono' : ''}`}
                      title={row.title}
                    >
                      {row.edit ? (
                        <EditableCell
                          edit={row.edit}
                          display={shown}
                          label={row.label}
                          mono={row.mono}
                        />
                      ) : (
                        shown
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          )
        )}
        {!mapEditing && !table && section.rows.length === 0 && section.emptyText && (
          <div className="text-text-muted text-xs italic">{section.emptyText}</div>
        )}
        {table && !mapEditing && (
          <SectionTable
            table={table}
            title={section.title}
            clusterId={clusterId}
            namespace={refObj.namespace}
            emptyText={section.emptyText}
          />
        )}
      </div>
    );
  };

  // Common blocks extraction
  const labels = useMemo(() => {
    if (object?.metadata && typeof object.metadata === 'object') {
      const metaLabels = (object.metadata as Record<string, unknown>).labels;
      if (metaLabels && typeof metaLabels === 'object') {
        return Object.entries(metaLabels).map(([k, v]) => [k, String(v)] as [string, string]);
      }
    }
    return summary.labels;
  }, [object, summary.labels]);

  const annotations = useMemo(() => {
    if (object?.metadata && typeof object.metadata === 'object') {
      const metaAnn = (object.metadata as Record<string, unknown>).annotations;
      if (metaAnn && typeof metaAnn === 'object') {
        return Object.entries(metaAnn).map(([k, v]) => [k, String(v)] as [string, string]);
      }
    }
    return [];
  }, [object]);

  const conditions = useMemo(() => {
    if (object?.status && typeof object.status === 'object') {
      const conds = (object.status as Record<string, unknown>).conditions;
      if (Array.isArray(conds)) {
        return conds.map(c => ({
          type: String((c as Record<string, unknown>).type ?? ''),
          status: String((c as Record<string, unknown>).status ?? ''),
          reason: (c as Record<string, unknown>).reason
            ? String((c as Record<string, unknown>).reason)
            : undefined,
          message: (c as Record<string, unknown>).message
            ? String((c as Record<string, unknown>).message)
            : undefined,
          lastTransitionTime: (c as Record<string, unknown>).lastTransitionTime
            ? String((c as Record<string, unknown>).lastTransitionTime)
            : undefined
        }));
      }
    }
    return summary.conditions;
  }, [object, summary.conditions]);

  const owners = useMemo(() => {
    if (object?.metadata && typeof object.metadata === 'object') {
      const refs = (object.metadata as Record<string, unknown>).ownerReferences;
      if (Array.isArray(refs)) {
        return refs.map(o => ({
          kind: String((o as Record<string, unknown>).kind ?? ''),
          name: String((o as Record<string, unknown>).name ?? '')
        }));
      }
    }
    return summary.owners;
  }, [object, summary.owners]);

  const hasTransition = useMemo(() => conditions.some(c => !!c.lastTransitionTime), [conditions]);

  const conditionColumns: KubeGridColumn[] = useMemo(
    () => [
      { name: 'Type', kind: 'text' },
      { name: 'Status', kind: 'status' },
      { name: 'Reason', kind: 'text' },
      { name: 'Message', kind: 'text' },
      ...(hasTransition ? [{ name: 'Last Transition', kind: 'text' as const }] : [])
    ],
    [hasTransition]
  );

  const conditionRows = useMemo(
    () =>
      conditions.map(c => ({
        Type: c.type,
        Status: c.status,
        Reason: c.reason ?? '—',
        Message: c.message ?? '—',
        ...(hasTransition
          ? {
              'Last Transition': c.lastTransitionTime
                ? formatKubeTime(c.lastTransitionTime, zone)
                : '—'
            }
          : {})
      })),
    [conditions, hasTransition, zone]
  );

  const eventColumns: KubeGridColumn[] = useMemo(
    () => [
      { name: 'Type', kind: 'status' },
      { name: 'Reason', kind: 'text' },
      { name: 'Object', kind: 'text' },
      { name: 'Message', kind: 'text' },
      { name: 'Count', kind: 'number' },
      { name: 'Age', kind: 'age' }
    ],
    []
  );

  const eventRows = useMemo(() => {
    if (!events || !events.rows) return [];
    const at = (name: string) =>
      events.columns.findIndex(c => c.name.toLowerCase() === name.toLowerCase());
    return events.rows.map((row, i) => {
      const cellAt = (name: string) => {
        const idx = at(name);
        return idx >= 0 ? row[idx] : undefined;
      };
      const obj = events.objects?.[i];
      const type = String(cellAt('Type') ?? obj?.type ?? '');
      const reason = String(cellAt('Reason') ?? obj?.reason ?? '');
      const involvedObj = obj?.involvedObject as Record<string, unknown> | undefined;
      const objectStr = String(
        cellAt('Object') ??
          cellAt('Involved Object') ??
          (involvedObj?.name ? String(involvedObj.name) : '')
      );
      const message = String(cellAt('Message') ?? obj?.message ?? '');
      const countVal = cellAt('Count') ?? obj?.count ?? 1;
      const count = typeof countVal === 'number' ? countVal : Number(countVal) || 1;
      const age = String(
        obj?.lastTimestamp ||
          obj?.eventTime ||
          (obj?.metadata as Record<string, unknown> | undefined)?.creationTimestamp ||
          cellAt('Last Seen') ||
          cellAt('Age') ||
          ''
      );
      return {
        Type: type,
        Reason: reason,
        Object: objectStr,
        Message: message,
        Count: count,
        Age: age
      };
    });
  }, [events]);

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* Node drain progress */}
      {drainLines && drainLines.length > 0 && (
        <div className="border-border rounded border">
          <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1 text-xs">
            <span className="text-text-primary font-medium">Drain</span>
            {busy === 'drain' && (
              <Button
                size="sm"
                className="ml-auto"
                onClick={() => stopDrainRef?.current?.()}
                title="Stop waiting. The pods already asked still leave."
              >
                Stop waiting
              </Button>
            )}
          </div>
          <div
            ref={drainPanelRef}
            className="max-h-48 overflow-auto px-3 py-1.5 font-mono text-[11px] leading-5"
            aria-live="polite"
          >
            {drainLines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>
      )}

      {/* CPU and memory charts of the object (package M2); draws nothing for a kind without metrics. */}
      <KubeMetricsPanel clusterId={clusterId} object={object} />

      {/* Kind Overview Sections (from spec) or generic rows */}
      {sections ? (
        <div className="flex flex-col gap-4">
          {groupedSections.map((item, idx) => {
            if (item.type === 'single') {
              return <div key={idx}>{renderSectionContent(item.section)}</div>;
            }
            const groupKey = `${item.group}-${idx}`;
            const isCollapsed = collapsedGroups[groupKey] ?? item.collapsed;
            return (
              <div key={groupKey} className="border-border rounded border">
                <button
                  type="button"
                  className="hover:bg-bg-hover flex w-full cursor-pointer items-center justify-between border-0 bg-transparent px-3 py-2 text-left"
                  onClick={() => toggleGroup(groupKey, item.collapsed)}
                  aria-expanded={!isCollapsed}
                >
                  <span className="text-text-primary text-xs font-semibold">{item.group}</span>
                  {isCollapsed ? (
                    <ChevronRight size={14} className="text-text-muted" />
                  ) : (
                    <ChevronDown size={14} className="text-text-muted" />
                  )}
                </button>
                {!isCollapsed && (
                  <div className="border-border flex flex-col gap-3 border-t p-3">
                    {item.sections.map((s, sIdx) => (
                      <div key={sIdx}>{renderSectionContent(s)}</div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : summary.rows.length > 0 ? (
        <dl className="m-0 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1 text-xs">
          {summary.rows.map((row, index) => (
            <div key={`${row.label}${index}`} className="contents">
              <dt className="text-text-muted">{row.label}</dt>
              <dd className={`m-0 break-all ${row.mono ? 'font-mono' : ''}`} title={row.title}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {/* Secret Keys */}
      {summary.secretKeys && (
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] tracking-wide uppercase">Keys</div>
          <div className="text-text-muted text-xs">
            Values stay hidden until you ask for one, and are shown only here.
          </div>
          {summary.secretKeys.map(key => (
            <div
              key={key}
              className="border-border flex items-start gap-2 rounded border px-2 py-1 text-xs"
            >
              <span className="font-mono">{key}</span>
              {key in revealed ? (
                <>
                  <pre
                    className="bg-bg-elevated m-0 ml-auto max-h-48 max-w-[60%] min-w-0 flex-1 overflow-auto rounded px-2 py-1 font-mono break-all whitespace-pre-wrap select-text"
                    aria-label={`Value of ${key}`}
                  >
                    {revealed[key]}
                  </pre>
                  <div className="flex shrink-0 flex-col gap-1">
                    <Button size="sm" onClick={() => copyValue(revealed[key])}>
                      Copy
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        setRevealed(r => {
                          const { [key]: _hidden, ...rest } = r;
                          return rest;
                        })
                      }
                    >
                      Hide
                    </Button>
                  </div>
                </>
              ) : (
                <Button size="sm" className="ml-auto" onClick={() => void revealSecretKey(key)}>
                  Reveal
                </Button>
              )}
              <Button
                size="sm"
                disabled={locked || !idle}
                title={lockedTitle}
                onClick={() => void editSecretKey(key)}
              >
                Edit…
              </Button>
              <Button
                size="sm"
                disabled={locked || !idle}
                title={lockedTitle}
                onClick={() => void deleteSecretKeyAction(key)}
              >
                Remove…
              </Button>
            </div>
          ))}
          <div>
            <Button
              size="sm"
              disabled={locked || !idle || !!secretEdit}
              title={lockedTitle}
              onClick={() => setSecretEdit({ key: '', value: '', isNew: true })}
            >
              Add a key…
            </Button>
          </div>
          {secretEdit && (
            <div className="border-border flex flex-col gap-2 rounded border p-2">
              <Input
                size="sm"
                label="Key"
                value={secretEdit.key}
                disabled={!secretEdit.isNew}
                onChange={e => setSecretEdit({ ...secretEdit, key: e.target.value })}
                autoComplete="off"
                spellCheck={false}
              />
              <Input
                size="sm"
                label="Value"
                multiline
                rows={4}
                value={secretEdit.value}
                onChange={e => setSecretEdit({ ...secretEdit, value: e.target.value })}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!secretEdit.key.trim() || !idle}
                  loading={busy === 'secret'}
                  onClick={() => void saveSecretKey()}
                >
                  Save…
                </Button>
                <Button size="sm" onClick={() => setSecretEdit(null)} disabled={!idle}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Labels */}
      {(labels.length > 0 || editController?.enabled) && (
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            Labels ({pairCount(['metadata', 'labels'], labels)})
          </div>
          {editController?.enabled ? (
            <EditableMap
              path={['metadata', 'labels']}
              label="Labels"
              clusterId={clusterId}
              namespace={refObj.namespace}
              fallbackEntries={labels}
            />
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {labels.map(([k, v]) => (
                <span
                  key={k}
                  className="border-border bg-bg-surface text-text-primary rounded border px-2 py-0.5 font-mono text-[10px] break-all"
                >
                  <span className="text-text-muted">{k}=</span>
                  {v}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Annotations */}
      {(annotations.length > 0 || editController?.enabled) && (
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            Annotations ({pairCount(['metadata', 'annotations'], annotations)})
          </div>
          {editController?.enabled ? (
            <EditableMap
              path={['metadata', 'annotations']}
              label="Annotations"
              clusterId={clusterId}
              namespace={refObj.namespace}
              fallbackEntries={annotations}
            />
          ) : (
            <div className="border-border bg-bg-surface flex max-h-48 flex-col gap-1 overflow-y-auto rounded border p-2 font-mono text-[11px]">
              {annotations.map(([k, v]) => (
                <div
                  key={k}
                  className="border-border-subtle border-b pb-1 last:border-b-0 last:pb-0"
                >
                  <span className="text-text-muted font-medium">{k}: </span>
                  <span className="text-text-secondary break-all">{v}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Conditions */}
      {conditions.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            Conditions ({conditions.length})
          </div>
          <KubeGrid
            clusterId={clusterId}
            namespace={refObj.namespace}
            columns={conditionColumns}
            rows={conditionRows}
            emptyText="No conditions"
          />
        </div>
      )}

      {/* Controlled By / Owners */}
      {owners.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            Controlled By
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {owners.map((o, idx) => (
              <div
                key={`${o.kind}-${o.name}-${idx}`}
                className="border-border bg-bg-surface flex items-center gap-1.5 rounded border px-2 py-1 font-mono"
              >
                <span className="text-text-muted text-[11px]">{o.kind}</span>
                <button
                  type="button"
                  className="text-accent cursor-pointer border-0 bg-transparent p-0 font-mono text-xs hover:underline"
                  onClick={() =>
                    onOpenLink({
                      kind: o.kind,
                      name: o.name,
                      namespace: refObj.namespace
                    })
                  }
                >
                  {o.name}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Related Lists (Pods, Endpoints) */}
      <KubeRelatedLists clusterId={clusterId} refObj={refObj} object={object} />

      {/* Events */}
      <div data-kube-events={tabId} className="border-border flex flex-col gap-1.5 border-t pt-3">
        <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
          Events
        </div>
        {eventsLoading && (!events || events.rows.length === 0) ? (
          <div className="text-text-muted text-xs">Loading events…</div>
        ) : !events || events.rows.length === 0 ? (
          <div className="text-text-muted text-xs italic">No events found</div>
        ) : (
          <KubeGrid
            clusterId={clusterId}
            namespace={refObj.namespace}
            columns={eventColumns}
            rows={eventRows}
            emptyText="No events found"
          />
        )}
      </div>
    </div>
  );
}
