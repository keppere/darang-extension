import { create } from 'zustand';
import type {
  DashboardWidget,
  DashboardWidgetType,
  DashboardWidgetOutput,
  DashboardDocument,
  DashboardVariable,
  GlobalTimeRange
} from '@shared/types/query.types';
import {
  serializeDashboard,
  toPersistedDashboard
} from '@ext/dashboard/shared/dashboardSerialization';
import {
  migrateDashboardDocument,
  withExplicitSources,
  CURRENT_DASHBOARD_VERSION
} from '@ext/dashboard/renderer/utils/dashboardMigration';
import { normalizeLayout } from '@ext/dashboard/renderer/layout/gridLayout';

interface DashboardStore {
  /** All open dashboard documents, keyed by their tab ID */
  dashboards: Record<string, DashboardDocument>;
  /** Hash of the document at the last save, used for dirty detection */
  savedHashes: Record<string, string>;
  /**
   * The exact text each dashboard was last loaded from or saved as. A save sends it along, so one made from a version
   * another device has replaced is merged instead of written over it.
   */
  savedTexts: Record<string, string>;
  /** Why the last save of a tab failed; cleared by the next one that works. */
  saveErrors: Record<string, string>;
  /** Load errors per tab ID when opening or reading a dashboard fails */
  loadErrors: Record<string, string>;
  /** Per-tab undo/redo history stacks of sanitized document snapshots */
  history: Record<string, { past: DashboardDocument[]; future: DashboardDocument[] }>;

  // ── Undo / Redo ─────────────────────────────────────────────
  canUndo: (tabId: string) => boolean;
  canRedo: (tabId: string) => boolean;
  undo: (tabId: string) => string[];
  redo: (tabId: string) => string[];

  // ── Document lifecycle ──────────────────────────────────────
  createDashboard: (tabId: string, defaultConnectionId?: string, defaultDatabase?: string) => void;
  /** `savedText` is the stored text `doc` was read from. */
  loadDashboard: (tabId: string, doc: DashboardDocument, savedText?: string) => void;
  removeDashboard: (tabId: string) => void;
  setLoadError: (tabId: string, message: string) => void;
  clearLoadError: (tabId: string) => void;
  setDashboardTitle: (tabId: string, title: string) => void;
  setSaveError: (tabId: string, message: string) => void;
  clearSaveError: (tabId: string) => void;
  /** `savedDoc` is the snapshot that was written, when the dashboard may have changed since. */
  markSaved: (tabId: string, savedDoc?: DashboardDocument) => void;
  isDirty: (tabId: string) => boolean;
  getDocument: (tabId: string) => DashboardDocument | undefined;

  // ── Global Context Management (Time, Refresh & Variables) ───
  setDashboardTimeRange: (tabId: string, timeRange: GlobalTimeRange) => void;
  /** 'local' (default), 'UTC' or an IANA zone id. */
  setDashboardTimezone: (tabId: string, timezone: string) => void;
  /** Drop every widget's own time range and refresh so they all follow the dashboard. */
  clearWidgetOverrides: (tabId: string) => void;
  setDashboardRefreshInterval: (tabId: string, refreshInterval: string) => void;
  setDashboardVariables: (tabId: string, variables: DashboardVariable[]) => void;
  updateDashboardVariableValue: (tabId: string, name: string, value: string | string[]) => void;

  // ── Widget CRUD & Updates ────────────────────────────────────
  addWidget: (
    tabId: string,
    type: DashboardWidgetType,
    source?: Pick<DashboardWidget, 'connectionId' | 'database'>
  ) => void;
  /**
   * Like `addWidget`, but seeded from an already-known source (e.g. a query
   * result being visualized) rather than starting blank. Returns the new
   * widget's id so the caller can navigate to / configure it further.
   */
  addWidgetFromSource: (
    tabId: string,
    seed: Partial<DashboardWidget> & { type: DashboardWidgetType }
  ) => string;
  deleteWidget: (tabId: string, widgetId: string) => void;
  updateWidgetLayout: (
    tabId: string,
    widgetId: string,
    layout: { x: number; y: number; w: number; h: number }
  ) => void;
  /** Apply several layouts in one update, so a drag that pushes other widgets is one dirty change. */
  updateWidgetLayouts: (
    tabId: string,
    layouts: { id: string; x: number; y: number; w: number; h: number }[]
  ) => void;
  updateWidgetConfig: (tabId: string, widgetId: string, config: Partial<DashboardWidget>) => void;
  setWidgetOutput: (tabId: string, widgetId: string, output: DashboardWidgetOutput | null) => void;
  setWidgetRunning: (tabId: string, widgetId: string, running: boolean) => void;
  setWidgetError: (tabId: string, widgetId: string, error: string) => void;
  updateWidgetVariableValue: (tabId: string, widgetId: string, name: string, value: string) => void;
  duplicateWidget: (tabId: string, widgetId: string) => void;
}

export const MAX_HISTORY_STEPS = 30;

function withoutKey(record: Record<string, string>, key: string): Record<string, string> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** The persisted content without its edit timestamp, to tell a real change from a re-stamp. */
function contentHash(doc: DashboardDocument): string {
  const { metadata, ...rest } = toPersistedDashboard(doc);
  const { updatedAt: _updatedAt, ...meta } = metadata ?? {};
  return JSON.stringify({ ...rest, metadata: meta });
}

const GRID_COLUMNS = 12;

const isRunnable = (widget: DashboardWidget): boolean =>
  Boolean(widget.source || widget.sql?.trim());

/**
 * Determine whether an undo/redo transition between `currentDoc` and `targetDoc`
 * changes what a widget asks for (data-invalidating) versus presentation/layout only.
 */
export function isWidgetDataInvalidated(
  targetWidget: DashboardWidget,
  currentWidget: DashboardWidget | undefined,
  targetDoc: DashboardDocument,
  currentDoc: DashboardDocument
): boolean {
  if (!currentWidget) {
    // Newly introduced widget on undo/redo: if it has something to run, it needs to.
    return isRunnable(targetWidget);
  }

  if (JSON.stringify(targetWidget.source) !== JSON.stringify(currentWidget.source)) return true;
  // An extension's source gets the row limit and nothing else of the widget.
  if (targetWidget.source) return targetWidget.maxRows !== currentWidget.maxRows;

  // 1. Query text and mode
  if (targetWidget.sql !== currentWidget.sql) return true;
  if ((targetWidget.queryMode ?? 'sql') !== (currentWidget.queryMode ?? 'sql')) return true;

  // 2. Connection / Database
  if ((targetWidget.connectionId || '') !== (currentWidget.connectionId || '')) return true;
  if ((targetWidget.database || '') !== (currentWidget.database || '')) return true;

  // 3. Max rows
  if (targetWidget.maxRows !== currentWidget.maxRows) return true;

  // 4. Time range
  const targetTr = targetWidget.timeRange ?? targetDoc.timeRange;
  const currentTr = currentWidget.timeRange ?? currentDoc.timeRange;
  if (JSON.stringify(targetTr) !== JSON.stringify(currentTr)) return true;

  // 5. Timezone (influences time macro expansion if query has time macros or time range)
  const targetTz = targetDoc.metadata?.timezone || 'local';
  const currentTz = currentDoc.metadata?.timezone || 'local';
  if (targetTz !== currentTz) return true;

  // 6. Transformations
  if (
    JSON.stringify(targetWidget.transformations || []) !==
    JSON.stringify(currentWidget.transformations || [])
  ) {
    return true;
  }

  // 7. Widget-level variables
  if (
    JSON.stringify(targetWidget.variables || []) !== JSON.stringify(currentWidget.variables || [])
  ) {
    return true;
  }

  // 8. Dashboard-level variables
  if (JSON.stringify(targetDoc.variables || []) !== JSON.stringify(currentDoc.variables || [])) {
    return true;
  }

  return false;
}

/**
 * Find the first free (x, y) slot for a `w`×`h` widget on the 12-column grid,
 * scanning row-by-row then column-by-column so widgets tile left-to-right,
 * top-to-bottom (and backfill gaps left by deleted widgets) instead of always
 * stacking in a single column at x=0.
 */
function findNextGridPosition(
  widgets: { x: number; y: number; w: number; h: number }[],
  w: number,
  h: number
): { x: number; y: number } {
  const overlaps = (x: number, y: number) =>
    widgets.some(e => x < e.x + e.w && x + w > e.x && y < e.y + e.h && y + h > e.y);

  const maxY = widgets.reduce((m, wd) => Math.max(m, wd.y + wd.h), 0);
  for (let y = 0; y <= maxY; y++) {
    for (let x = 0; x <= GRID_COLUMNS - w; x++) {
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: 0, y: maxY };
}

function updateDoc(
  dashboards: Record<string, DashboardDocument>,
  tabId: string,
  updater: (doc: DashboardDocument) => DashboardDocument
): Record<string, DashboardDocument> {
  const doc = dashboards[tabId];
  if (!doc) return dashboards;
  return { ...dashboards, [tabId]: updater(doc) };
}

function commitDocUpdate(
  state: DashboardStore,
  tabId: string,
  updater: (doc: DashboardDocument) => DashboardDocument
): {
  dashboards: Record<string, DashboardDocument>;
  history: Record<string, { past: DashboardDocument[]; future: DashboardDocument[] }>;
} {
  const currentDoc = state.dashboards[tabId];
  if (!currentDoc) {
    return { dashboards: state.dashboards, history: state.history };
  }
  const nextDoc = updater(currentDoc);
  if (contentHash(currentDoc) === contentHash(nextDoc)) {
    // Nothing changed but the timestamp the updater stamped: no history step, no new dirty state.
    return { dashboards: state.dashboards, history: state.history };
  }
  const past = [
    ...(state.history?.[tabId]?.past ?? []),
    JSON.parse(JSON.stringify(toPersistedDashboard(currentDoc))) as DashboardDocument
  ];
  if (past.length > MAX_HISTORY_STEPS) {
    past.shift();
  }
  return {
    dashboards: { ...state.dashboards, [tabId]: nextDoc },
    history: {
      ...(state.history || {}),
      [tabId]: { past, future: [] }
    }
  };
}

/** Variable values are what the viewer picked, not part of an edit: a restore keeps the current ones. */
function carryVariableValues<T extends { name: string; value: unknown }>(
  target: T[] | undefined,
  current: T[] | undefined
): T[] | undefined {
  if (!target) return target;
  return target.map(v => {
    const live = current?.find(c => c.name === v.name);
    return live ? { ...v, value: live.value } : v;
  });
}

/**
 * The document that undo/redo shows for `target`, plus the widgets that must run again. Layout and
 * presentation steps keep each widget's output, error and running state so nothing flashes or
 * re-queries; a step that changes what a widget asks for drops the output and re-runs it.
 */
function restoreSnapshot(
  currentDoc: DashboardDocument,
  target: DashboardDocument
): { doc: DashboardDocument; invalidatedWidgetIds: string[] } {
  const targetWithLiveValues: DashboardDocument = {
    ...target,
    variables: carryVariableValues(target.variables, currentDoc.variables)
  };
  const invalidatedWidgetIds: string[] = [];
  const widgets = targetWithLiveValues.widgets.map(tw => {
    const cw = currentDoc.widgets.find(w => w.id === tw.id);
    const restored: DashboardWidget = {
      ...tw,
      variables: carryVariableValues(tw.variables, cw?.variables)
    };
    const invalidated = isWidgetDataInvalidated(restored, cw, targetWithLiveValues, currentDoc);
    if (!invalidated && cw) {
      return {
        ...restored,
        output: cw.output,
        isRunning: cw.isRunning,
        error: cw.error,
        lastRunAt: cw.lastRunAt
      };
    }
    if (invalidated && isRunnable(restored)) invalidatedWidgetIds.push(restored.id);
    return {
      ...restored,
      output: undefined,
      isRunning: false,
      error: undefined,
      lastRunAt: undefined
    };
  });
  return { doc: { ...targetWithLiveValues, widgets }, invalidatedWidgetIds };
}

function snapshotOf(doc: DashboardDocument): DashboardDocument {
  return JSON.parse(JSON.stringify(toPersistedDashboard(doc))) as DashboardDocument;
}

/** Move one step through a tab's history; returns the ids of the widgets to run again. */
function stepHistory(
  set: (fn: (s: DashboardStore) => Partial<DashboardStore>) => void,
  get: () => DashboardStore,
  tabId: string,
  direction: 'undo' | 'redo'
): string[] {
  const currentDoc = get().dashboards[tabId];
  const tabHistory = get().history?.[tabId];
  if (!currentDoc || !tabHistory) return [];
  const from = direction === 'undo' ? [...tabHistory.past] : [...tabHistory.future];
  const target = from.pop();
  if (!target) return [];
  const opposite = [
    ...(direction === 'undo' ? tabHistory.future : tabHistory.past),
    snapshotOf(currentDoc)
  ];
  if (opposite.length > MAX_HISTORY_STEPS) opposite.shift();

  const { doc, invalidatedWidgetIds } = restoreSnapshot(currentDoc, target);
  set(s => ({
    dashboards: { ...s.dashboards, [tabId]: doc },
    history: {
      ...(s.history || {}),
      [tabId]:
        direction === 'undo' ? { past: from, future: opposite } : { past: opposite, future: from }
    }
  }));
  return invalidatedWidgetIds;
}

/** The state of a tab that has just opened `doc`: nothing to save, nothing to undo. */
function openedDocument(
  state: DashboardStore,
  tabId: string,
  doc: DashboardDocument,
  savedText?: string
): Partial<DashboardStore> {
  const text = serializeDashboard(doc);
  return {
    dashboards: { ...state.dashboards, [tabId]: doc },
    savedHashes: { ...state.savedHashes, [tabId]: text },
    savedTexts: { ...state.savedTexts, [tabId]: savedText ?? text },
    saveErrors: withoutKey(state.saveErrors, tabId),
    loadErrors: withoutKey(state.loadErrors, tabId),
    history: { ...(state.history || {}), [tabId]: { past: [], future: [] } }
  };
}

export const useDashboardStore = create<DashboardStore>((set, get) => ({
  dashboards: {},
  savedHashes: {},
  savedTexts: {},
  saveErrors: {},
  loadErrors: {},
  history: {},

  canUndo: tabId => (get().history?.[tabId]?.past.length ?? 0) > 0,
  canRedo: tabId => (get().history?.[tabId]?.future.length ?? 0) > 0,

  undo: tabId => stepHistory(set, get, tabId, 'undo'),
  redo: tabId => stepHistory(set, get, tabId, 'redo'),

  createDashboard: (tabId, defaultConnectionId, defaultDatabase) => {
    const now = new Date().toISOString();
    const doc: DashboardDocument = {
      version: CURRENT_DASHBOARD_VERSION,
      metadata: {
        title: 'Untitled Dashboard',
        defaultConnectionId,
        defaultDatabase,
        sourcesExplicit: true,
        createdAt: now,
        updatedAt: now
      },
      timeRange: { from: 'now-1h', to: 'now', relative: '1h' },
      refreshInterval: 'off',
      variables: [],
      widgets: []
    };
    set(s => openedDocument(s, tabId, doc));
  },

  loadDashboard: (tabId, doc, savedText) => {
    const persisted = toPersistedDashboard(migrateDashboardDocument(doc));
    const now = new Date().toISOString();
    const normalizedDoc = withExplicitSources({
      ...persisted,
      // A hand-edited or older file may carry no metadata; callers read `metadata.title` directly.
      metadata: {
        ...persisted.metadata,
        title: persisted.metadata?.title || 'Untitled Dashboard',
        createdAt: persisted.metadata?.createdAt || now,
        updatedAt: persisted.metadata?.updatedAt || now
      },
      timeRange: persisted?.timeRange || { from: 'now-1h', to: 'now', relative: '1h' },
      refreshInterval: persisted?.refreshInterval || 'off',
      variables: persisted?.variables || [],
      widgets: normalizeLayout(persisted.widgets)
    });
    set(s => openedDocument(s, tabId, normalizedDoc, savedText));
  },

  removeDashboard: tabId => {
    set(s => {
      const dashboards = { ...s.dashboards };
      const history = { ...(s.history || {}) };
      delete dashboards[tabId];
      delete history[tabId];
      return {
        dashboards,
        savedHashes: withoutKey(s.savedHashes, tabId),
        savedTexts: withoutKey(s.savedTexts, tabId),
        saveErrors: withoutKey(s.saveErrors, tabId),
        loadErrors: withoutKey(s.loadErrors, tabId),
        history
      };
    });
  },

  setLoadError: (tabId, message) => {
    set(s => ({
      loadErrors: { ...s.loadErrors, [tabId]: message }
    }));
  },

  clearLoadError: tabId => {
    set(s => ({ loadErrors: withoutKey(s.loadErrors, tabId) }));
  },

  setDashboardTitle: (tabId, title) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, title, updatedAt: new Date().toISOString() }
      }))
    );
  },

  setSaveError: (tabId, message) => {
    if (!get().dashboards[tabId]) return;
    set(s => ({ saveErrors: { ...s.saveErrors, [tabId]: message } }));
  },

  clearSaveError: tabId => {
    set(s => ({ saveErrors: withoutKey(s.saveErrors, tabId) }));
  },

  markSaved: (tabId, savedDoc) => {
    const doc = get().dashboards[tabId];
    if (!doc) return;
    const text = serializeDashboard(savedDoc ?? doc);
    set(s => ({
      savedHashes: { ...s.savedHashes, [tabId]: text },
      savedTexts: { ...s.savedTexts, [tabId]: text },
      saveErrors: withoutKey(s.saveErrors, tabId)
    }));
  },

  isDirty: tabId => {
    const { dashboards, savedHashes } = get();
    const doc = dashboards[tabId];
    if (!doc) return false;
    return serializeDashboard(doc) !== (savedHashes[tabId] ?? '');
  },

  getDocument: tabId => get().dashboards[tabId],

  setDashboardTimeRange: (tabId, timeRange) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        timeRange,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() }
      }))
    );
  },

  setDashboardTimezone: (tabId, timezone) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: {
          ...doc.metadata,
          timezone: !timezone || timezone === 'local' ? undefined : timezone,
          updatedAt: new Date().toISOString()
        }
      }))
    );
  },

  clearWidgetOverrides: tabId => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
        widgets: doc.widgets.map(w => {
          const { timeRange: _timeRange, refreshInterval: _refreshInterval, ...rest } = w;
          return rest;
        })
      }))
    );
  },

  setDashboardRefreshInterval: (tabId, refreshInterval) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        refreshInterval,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() }
      }))
    );
  },

  setDashboardVariables: (tabId, variables) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        variables,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() }
      }))
    );
  },

  updateDashboardVariableValue: (tabId, name, value) => {
    // A filter pick is not an edit: it neither becomes an undo step nor clears the redo stack.
    set(s => ({
      dashboards: updateDoc(s.dashboards, tabId, doc => ({
        ...doc,
        variables: (doc.variables || []).map(v => (v.name === name ? { ...v, value } : v))
      }))
    }));
  },

  addWidget: (tabId, type, source) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => {
        const w = 6;
        const h = 3;
        const { x, y } = findNextGridPosition(doc.widgets, w, h);
        const newWidget: DashboardWidget = {
          id: crypto.randomUUID(),
          title: `New ${type.charAt(0).toUpperCase() + type.slice(1)} Chart`,
          type,
          sql: '',
          ...source,
          x,
          y,
          w,
          h,
          options: {
            smooth: true
          }
        };
        return {
          ...doc,
          metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
          widgets: [...doc.widgets, newWidget]
        };
      })
    );
  },

  addWidgetFromSource: (tabId, seed) => {
    const id = crypto.randomUUID();
    set(s =>
      commitDocUpdate(s, tabId, doc => {
        const w = seed.w ?? 6;
        const h = seed.h ?? 3;
        const { x, y } =
          seed.x !== undefined && seed.y !== undefined
            ? { x: seed.x, y: seed.y }
            : findNextGridPosition(doc.widgets, w, h);
        const newWidget: DashboardWidget = {
          title: `New ${seed.type.charAt(0).toUpperCase() + seed.type.slice(1)} Chart`,
          sql: '',
          options: { smooth: true },
          ...seed,
          id,
          x,
          y,
          w,
          h
        };
        return {
          ...doc,
          metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
          widgets: [...doc.widgets, newWidget]
        };
      })
    );
    return id;
  },

  deleteWidget: (tabId, widgetId) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
        widgets: doc.widgets.filter(w => w.id !== widgetId)
      }))
    );
  },

  updateWidgetLayout: (tabId, widgetId, layout) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
        widgets: doc.widgets.map(w => (w.id === widgetId ? { ...w, ...layout } : w))
      }))
    );
  },

  updateWidgetLayouts: (tabId, layouts) => {
    if (layouts.length === 0) return;
    const byId = new Map(layouts.map(l => [l.id, l]));
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
        widgets: doc.widgets.map(w => {
          const l = byId.get(w.id);
          return l ? { ...w, x: l.x, y: l.y, w: l.w, h: l.h } : w;
        })
      }))
    );
  },

  updateWidgetConfig: (tabId, widgetId, config) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => ({
        ...doc,
        metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
        widgets: doc.widgets.map(w => (w.id === widgetId ? { ...w, ...config } : w))
      }))
    );
  },

  setWidgetOutput: (tabId, widgetId, output) => {
    set(s => ({
      dashboards: updateDoc(s.dashboards, tabId, doc => ({
        ...doc,
        widgets: doc.widgets.map(w =>
          w.id === widgetId
            ? {
                ...w,
                output,
                isRunning: false,
                error: undefined,
                // A cleared output is not a run; only a real result stamps the time.
                lastRunAt: output ? Date.now() : w.lastRunAt
              }
            : w
        )
      }))
    }));
  },

  setWidgetRunning: (tabId, widgetId, running) => {
    set(s => ({
      dashboards: updateDoc(s.dashboards, tabId, doc => ({
        ...doc,
        widgets: doc.widgets.map(w => (w.id === widgetId ? { ...w, isRunning: running } : w))
      }))
    }));
  },

  setWidgetError: (tabId, widgetId, error) => {
    set(s => ({
      dashboards: updateDoc(s.dashboards, tabId, doc => ({
        ...doc,
        widgets: doc.widgets.map(w =>
          w.id === widgetId
            ? {
                ...w,
                output: { rows: [], fields: [], executionTimeMs: 0, error },
                error,
                isRunning: false
              }
            : w
        )
      }))
    }));
  },

  updateWidgetVariableValue: (tabId, widgetId, name, value) => {
    set(s => ({
      dashboards: updateDoc(s.dashboards, tabId, doc => ({
        ...doc,
        widgets: doc.widgets.map(w =>
          w.id === widgetId
            ? {
                ...w,
                variables: (w.variables || []).map(v => (v.name === name ? { ...v, value } : v))
              }
            : w
        )
      }))
    }));
  },

  duplicateWidget: (tabId, widgetId) => {
    set(s =>
      commitDocUpdate(s, tabId, doc => {
        const target = doc.widgets.find(w => w.id === widgetId);
        if (!target) return doc;

        let maxY = 0;
        for (const w of doc.widgets) {
          if (w.y + w.h > maxY) maxY = w.y + w.h;
        }

        const newWidget: DashboardWidget = {
          ...target,
          id: crypto.randomUUID(),
          title: `${target.title || 'Untitled Chart'} (Copy)`,
          x: target.x,
          y: maxY,
          output: undefined,
          error: undefined,
          isRunning: false
        };

        return {
          ...doc,
          metadata: { ...doc.metadata, updatedAt: new Date().toISOString() },
          widgets: [...doc.widgets, newWidget]
        };
      })
    );
  }
}));
