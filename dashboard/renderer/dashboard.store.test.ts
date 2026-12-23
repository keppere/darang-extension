import { beforeEach, describe, expect, it } from 'vitest';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import { serializeDashboard } from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from './dashboard.store';

describe('dashboard store persistence & dirty state', () => {
  const tabId = 'tab-dashboard-1';
  const widgetId = 'widget-1';

  const sampleWidgetWithRunState: DashboardWidget = {
    id: widgetId,
    title: 'Orders Over Time',
    type: 'line',
    sql: 'SELECT date, count FROM orders',
    x: 0,
    y: 0,
    w: 6,
    h: 4,
    xAxisColumn: 'date',
    yAxisColumns: ['count'],
    output: {
      rows: [
        { date: '2026-01-01', count: 10 },
        { date: '2026-01-02', count: 20 }
      ],
      fields: [
        { name: 'date', type: 'text', nullable: false },
        { name: 'count', type: 'integer', nullable: false }
      ],
      executionTimeMs: 42
    },
    isRunning: true,
    error: 'Previous execution timed out'
  };

  const sampleDocWithRunState: DashboardDocument = {
    version: 1,
    metadata: {
      title: 'Sales Dashboard',
      defaultConnectionId: 'conn-1',
      defaultDatabase: 'db-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    timeRange: { from: 'now-1h', to: 'now', relative: '1h' },
    refreshInterval: 'off',
    variables: [],
    widgets: [sampleWidgetWithRunState]
  };

  beforeEach(() => {
    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
  });

  it('loadDashboard stores widgets without run state and isDirty is false', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);

    const storedDoc = useDashboardStore.getState().getDocument(tabId);
    expect(storedDoc).toBeDefined();
    expect(storedDoc?.widgets).toHaveLength(1);

    const storedWidget = storedDoc!.widgets[0];
    expect('output' in storedWidget).toBe(false);
    expect('isRunning' in storedWidget).toBe(false);
    expect('error' in storedWidget).toBe(false);
    expect(storedWidget.output).toBeUndefined();
    expect(storedWidget.isRunning).toBeUndefined();
    expect(storedWidget.error).toBeUndefined();
    expect(storedWidget.title).toBe('Orders Over Time');

    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });

  it('setWidgetOutput, setWidgetRunning, and setWidgetError do not make the document dirty', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);

    expect(store.isDirty(tabId)).toBe(false);

    // 1. setWidgetOutput
    store.setWidgetOutput(tabId, widgetId, {
      rows: [{ date: '2026-01-03', count: 30 }],
      fields: [{ name: 'date', type: 'text', nullable: false }],
      executionTimeMs: 12
    });
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
    expect(useDashboardStore.getState().getDocument(tabId)?.widgets[0].output?.rows).toHaveLength(
      1
    );

    // 2. setWidgetRunning
    store.setWidgetRunning(tabId, widgetId, true);
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
    expect(useDashboardStore.getState().getDocument(tabId)?.widgets[0].isRunning).toBe(true);

    // 3. setWidgetError
    store.setWidgetError(tabId, widgetId, 'Network error');
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
    expect(useDashboardStore.getState().getDocument(tabId)?.widgets[0].error).toBe('Network error');
  });

  it('opening a dashboard whose widgets inherited their connection names it without an edit', () => {
    const store = useDashboardStore.getState();
    const text = JSON.stringify(sampleDocWithRunState);
    store.loadDashboard(tabId, sampleDocWithRunState, text);

    expect(store.getDocument(tabId)?.widgets[0]).toMatchObject({
      connectionId: 'conn-1',
      database: 'db-1'
    });
    expect(store.isDirty(tabId)).toBe(false);
    expect(store.canUndo(tabId)).toBe(false);
    expect(useDashboardStore.getState().savedTexts[tabId]).toBe(text);
  });

  it('a save of an earlier snapshot leaves the edits made since dirty', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);
    store.updateWidgetConfig(tabId, widgetId, { title: 'Written' });
    const written = store.getDocument(tabId);
    store.updateWidgetConfig(tabId, widgetId, { title: 'Newer' });

    store.markSaved(tabId, written);
    expect(store.isDirty(tabId)).toBe(true);
    expect(useDashboardStore.getState().savedTexts[tabId]).toBe(serializeDashboard(written!));
  });

  it('a new widget keeps the source it was given', () => {
    const store = useDashboardStore.getState();
    store.createDashboard(tabId, 'conn-1', 'main');
    store.addWidget(tabId, 'line', { connectionId: 'conn-2', database: 'sales' });
    expect(store.getDocument(tabId)?.widgets[0]).toMatchObject({
      connectionId: 'conn-2',
      database: 'sales'
    });
  });

  it('updateWidgetConfig makes the document dirty', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);

    expect(store.isDirty(tabId)).toBe(false);

    store.updateWidgetConfig(tabId, widgetId, { title: 'Renamed Chart' });
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(true);
    expect(useDashboardStore.getState().getDocument(tabId)?.widgets[0].title).toBe('Renamed Chart');

    // Marking saved clears dirty flag
    useDashboardStore.getState().markSaved(tabId);
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });

  it('createDashboard creates a clean document', () => {
    const store = useDashboardStore.getState();
    store.createDashboard(tabId, 'conn-1', 'main');

    expect(store.isDirty(tabId)).toBe(false);
    const doc = store.getDocument(tabId);
    expect(doc?.metadata.title).toBe('Untitled Dashboard');
    expect(doc?.widgets).toEqual([]);
  });

  it('loadDashboard tolerates documents with missing optional fields and remains clean', () => {
    const minimalDoc = {
      version: 1,
      metadata: {
        title: 'Minimal Dashboard',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    } as unknown as DashboardDocument;

    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, minimalDoc);

    expect(store.isDirty(tabId)).toBe(false);
    const stored = store.getDocument(tabId);
    expect(stored?.widgets).toEqual([]);
    expect(stored?.refreshInterval).toBe('off');
  });

  it('setLoadError and clearLoadError manage load errors for tabs', () => {
    const store = useDashboardStore.getState();
    expect(useDashboardStore.getState().loadErrors[tabId]).toBeUndefined();

    store.setLoadError(tabId, 'File not found');
    expect(useDashboardStore.getState().loadErrors[tabId]).toBe('File not found');

    store.clearLoadError(tabId);
    expect(useDashboardStore.getState().loadErrors[tabId]).toBeUndefined();
  });

  it('removeDashboard clears loadErrors', () => {
    const store = useDashboardStore.getState();
    store.setLoadError(tabId, 'The file is not valid JSON');
    expect(useDashboardStore.getState().loadErrors[tabId]).toBe('The file is not valid JSON');

    store.removeDashboard(tabId);
    expect(useDashboardStore.getState().loadErrors[tabId]).toBeUndefined();
  });
  it('setWidgetOutput stamps lastRunAt without making the document dirty', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);
    store.setWidgetOutput(tabId, widgetId, {
      rows: [{ date: '2026-01-03', count: 30 }],
      fields: [{ name: 'date', type: 'text', nullable: false }],
      executionTimeMs: 5
    });
    const widget = useDashboardStore.getState().getDocument(tabId)!.widgets[0];
    expect(typeof widget.lastRunAt).toBe('number');
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });
  it('loadDashboard migrates a v1 document: 1h/off defaults are cleared, other overrides stay', () => {
    const v1 = {
      ...sampleDocWithRunState,
      version: 1 as const,
      widgets: [
        { ...sampleWidgetWithRunState, id: 'a', timeRange: '1h', refreshInterval: 'off' },
        { ...sampleWidgetWithRunState, id: 'b', timeRange: '7d', refreshInterval: '30s' }
      ]
    };
    useDashboardStore.getState().loadDashboard(tabId, v1);
    const stored = useDashboardStore.getState().getDocument(tabId)!;
    expect(stored.version).toBe(2);
    expect(stored.widgets[0].timeRange).toBeUndefined();
    expect(stored.widgets[0].refreshInterval).toBeUndefined();
    expect(stored.widgets[1].timeRange).toBe('7d');
    expect(stored.widgets[1].refreshInterval).toBe('30s');
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });

  it('setDashboardTimezone stores the zone, local clears it, and both dirty the document', () => {
    const store = useDashboardStore.getState();
    store.createDashboard(tabId);
    store.setDashboardTimezone(tabId, 'UTC');
    expect(useDashboardStore.getState().getDocument(tabId)!.metadata.timezone).toBe('UTC');
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(true);
    store.setDashboardTimezone(tabId, 'local');
    expect(useDashboardStore.getState().getDocument(tabId)!.metadata.timezone).toBeUndefined();
  });

  it('clearWidgetOverrides removes every widget time range and refresh interval', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, {
      ...sampleDocWithRunState,
      version: 2,
      widgets: [{ ...sampleWidgetWithRunState, timeRange: '7d', refreshInterval: '30s' }]
    });
    store.clearWidgetOverrides(tabId);
    const w = useDashboardStore.getState().getDocument(tabId)!.widgets[0];
    expect('timeRange' in w).toBe(false);
    expect('refreshInterval' in w).toBe(false);
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(true);
  });
  it('setDashboardTimezone treats an empty string as local', () => {
    const store = useDashboardStore.getState();
    store.createDashboard(tabId);
    store.setDashboardTimezone(tabId, 'Asia/Tokyo');
    store.setDashboardTimezone(tabId, '');
    expect(useDashboardStore.getState().getDocument(tabId)!.metadata.timezone).toBeUndefined();
  });
  it('updateWidgetLayouts moves several widgets in one update and dirties the document once', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, {
      ...sampleDocWithRunState,
      version: 2,
      widgets: [
        { ...sampleWidgetWithRunState, id: 'a', x: 0, y: 0, w: 6, h: 3 },
        { ...sampleWidgetWithRunState, id: 'b', x: 6, y: 0, w: 6, h: 3 },
        { ...sampleWidgetWithRunState, id: 'c', x: 0, y: 3, w: 6, h: 3 }
      ]
    });
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);

    store.updateWidgetLayouts(tabId, [
      { id: 'a', x: 2, y: 1, w: 4, h: 2 },
      { id: 'c', x: 0, y: 5, w: 6, h: 3 }
    ]);

    const widgets = useDashboardStore.getState().getDocument(tabId)!.widgets;
    expect(widgets[0]).toMatchObject({ id: 'a', x: 2, y: 1, w: 4, h: 2 });
    expect(widgets[1]).toMatchObject({ id: 'b', x: 6, y: 0, w: 6, h: 3 });
    expect(widgets[2]).toMatchObject({ id: 'c', x: 0, y: 5 });
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(true);
  });

  it('updateWidgetLayouts with nothing to change leaves the document clean', () => {
    const store = useDashboardStore.getState();
    store.loadDashboard(tabId, sampleDocWithRunState);
    store.updateWidgetLayouts(tabId, []);
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });

  describe('absolute time range persistence', () => {
    it('setDashboardTimeRange stores absolute range without relative and marks dirty', () => {
      const store = useDashboardStore.getState();
      store.createDashboard(tabId);
      expect(store.isDirty(tabId)).toBe(false);

      const absRange = {
        from: '2025-01-01T00:00:00.000Z',
        to: '2025-01-02T00:00:00.000Z'
      };
      store.setDashboardTimeRange(tabId, absRange);

      const doc = store.getDocument(tabId);
      expect(doc?.timeRange).toEqual(absRange);
      expect(doc?.timeRange?.relative).toBeUndefined();
      expect(store.isDirty(tabId)).toBe(true);
    });

    it('round-trips a document with an absolute time range (.ddb format)', () => {
      const ddbFixtureJson = JSON.stringify({
        version: 2,
        metadata: {
          title: 'Incident Analysis 2025-01',
          defaultConnectionId: 'conn-1',
          defaultDatabase: 'main',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          timezone: 'America/New_York'
        },
        timeRange: {
          from: '2025-01-01T00:00:00.000Z',
          to: '2025-01-02T00:00:00.000Z'
        },
        refreshInterval: 'off',
        variables: [],
        widgets: [
          {
            id: 'w1',
            title: 'Logs in window',
            type: 'table',
            sql: 'SELECT * FROM logs WHERE $__timeFilter(created_at)',
            x: 0,
            y: 0,
            w: 6,
            h: 4
          }
        ]
      });

      const parsedDoc = JSON.parse(ddbFixtureJson) as DashboardDocument;
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, parsedDoc);

      const loaded = store.getDocument(tabId);
      expect(loaded).toBeDefined();
      expect(loaded?.timeRange).toEqual({
        from: '2025-01-01T00:00:00.000Z',
        to: '2025-01-02T00:00:00.000Z'
      });
      expect(loaded?.timeRange?.relative).toBeUndefined();
      expect(store.isDirty(tabId)).toBe(false);

      // Serialize back to .ddb string
      const serialized = serializeDashboard(loaded!);
      const reloadedDoc = JSON.parse(serialized) as DashboardDocument;
      expect(reloadedDoc.timeRange).toEqual({
        from: '2025-01-01T00:00:00.000Z',
        to: '2025-01-02T00:00:00.000Z'
      });
      expect(reloadedDoc.timeRange?.relative).toBeUndefined();
      expect(reloadedDoc.version).toBe(2);
      expect(reloadedDoc.metadata.timezone).toBe('America/New_York');
    });
  });

  describe('undo / redo history', () => {
    it('initial state has empty history and cannot undo or redo', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);

      expect(store.canUndo(tabId)).toBe(false);
      expect(store.canRedo(tabId)).toBe(false);
      expect(store.history[tabId]?.past).toEqual([]);
      expect(store.history[tabId]?.future).toEqual([]);
    });

    it('records one step per committed action and clears redo on a new action', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);

      // Action 1: update layout
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 2, y: 1, w: 4, h: 2 }]);
      expect(store.canUndo(tabId)).toBe(true);
      expect(store.canRedo(tabId)).toBe(false);
      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(1);

      // Action 2: update title
      store.updateWidgetConfig(tabId, widgetId, { title: 'Updated Title' });
      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(2);

      // Undo once
      const inv1 = store.undo(tabId);
      expect(inv1).toEqual([]); // layout/title presentation only
      expect(store.getDocument(tabId)?.widgets[0].title).toBe('Orders Over Time');
      expect(store.canUndo(tabId)).toBe(true);
      expect(store.canRedo(tabId)).toBe(true);
      expect(useDashboardStore.getState().history[tabId]?.future).toHaveLength(1);

      // A new committed action clears future
      store.addWidget(tabId, 'bar');
      expect(store.canRedo(tabId)).toBe(false);
      expect(useDashboardStore.getState().history[tabId]?.future).toEqual([]);
    });

    it('caps past history stack at 30 steps', () => {
      const store = useDashboardStore.getState();
      store.createDashboard(tabId);

      // Perform 35 committed actions
      for (let i = 0; i < 35; i++) {
        useDashboardStore.getState().setDashboardTitle(tabId, `Title ${i}`);
      }

      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(30);

      // Undoing 30 times exhausts the past stack
      for (let i = 0; i < 30; i++) {
        expect(useDashboardStore.getState().canUndo(tabId)).toBe(true);
        useDashboardStore.getState().undo(tabId);
      }
      expect(useDashboardStore.getState().canUndo(tabId)).toBe(false);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(true);
    });

    it('layout-only undo restores document and re-attaches existing widget output', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);

      // Attach output
      const output = {
        rows: [{ date: '2026-01-01', count: 100 }],
        fields: [{ name: 'date', type: 'text', nullable: false }],
        executionTimeMs: 15
      };
      store.setWidgetOutput(tabId, widgetId, output);

      // Move widget layout (layout-only action)
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 4, y: 2, w: 6, h: 4 }]);
      expect(store.getDocument(tabId)?.widgets[0].x).toBe(4);

      // Undo
      const invalidated = store.undo(tabId);
      expect(invalidated).toEqual([]); // Not invalidated
      const widget = store.getDocument(tabId)?.widgets[0];
      expect(widget?.x).toBe(0);
      expect(widget?.y).toBe(0);
      expect(widget?.output).toEqual(output); // Output preserved!
    });

    it('data-invalidating undo (query text change) clears output and returns invalidated widget id', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);

      // Attach initial output
      const initialOutput = {
        rows: [{ date: '2026-01-01', count: 100 }],
        fields: [{ name: 'date', type: 'text', nullable: false }],
        executionTimeMs: 15
      };
      store.setWidgetOutput(tabId, widgetId, initialOutput);

      // Change SQL query
      store.updateWidgetConfig(tabId, widgetId, {
        sql: 'SELECT date, sum(amount) FROM sales GROUP BY date'
      });

      // Attach new output from sales query
      const salesOutput = {
        rows: [{ date: '2026-01-01', sum: 5000 }],
        fields: [{ name: 'date', type: 'text', nullable: false }],
        executionTimeMs: 25
      };
      store.setWidgetOutput(tabId, widgetId, salesOutput);

      // Undo back across the data-invalidating change
      const invalidated = store.undo(tabId);
      expect(invalidated).toEqual([widgetId]);
      const restored = store.getDocument(tabId)?.widgets[0];
      expect(restored?.sql).toBe('SELECT date, count FROM orders');
      expect(restored?.output).toBeUndefined(); // Cleared, so charts do not show wrong data
    });

    it('time range, connection, variables, maxRows and transformations are data-invalidating', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);

      const output = {
        rows: [{ date: '2026-01-01', count: 100 }],
        fields: [{ name: 'date', type: 'text', nullable: false }],
        executionTimeMs: 10
      };

      // 1. Time range
      store.setWidgetOutput(tabId, widgetId, output);
      store.setDashboardTimeRange(tabId, { from: 'now-24h', to: 'now', relative: '24h' });
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();

      // 2. Connection
      store.setWidgetOutput(tabId, widgetId, output);
      store.updateWidgetConfig(tabId, widgetId, { connectionId: 'conn-2', database: 'db-2' });
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();

      // 3. Dashboard variables
      store.setWidgetOutput(tabId, widgetId, output);
      store.setDashboardVariables(tabId, [
        { name: 'env', type: 'custom', options: ['prod', 'dev'], value: 'prod' }
      ]);
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();

      // 4. Max rows
      store.setWidgetOutput(tabId, widgetId, output);
      store.updateWidgetConfig(tabId, widgetId, { maxRows: 50 });
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();

      // 5. Transformations
      store.setWidgetOutput(tabId, widgetId, output);
      store.updateWidgetConfig(tabId, widgetId, {
        transformations: [{ id: 'filterByValue', options: {} }]
      });
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();
    });

    it('changing the query language is data-invalidating', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      const output = {
        rows: [{ date: '2026-01-01', count: 100 }],
        fields: [{ name: 'date', type: 'text', nullable: false }],
        executionTimeMs: 10
      };
      store.updateWidgetConfig(tabId, widgetId, { queryMode: 'esql' });
      store.setWidgetOutput(tabId, widgetId, output);
      expect(store.undo(tabId)).toEqual([widgetId]);
      expect(store.getDocument(tabId)?.widgets[0].output).toBeUndefined();
    });

    it('undoing back to the last saved hash makes isDirty false', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      expect(store.isDirty(tabId)).toBe(false);

      // Step 1: move widget
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 2, y: 0, w: 6, h: 4 }]);
      expect(store.isDirty(tabId)).toBe(true);

      // Save at Step 1
      store.markSaved(tabId);
      expect(store.isDirty(tabId)).toBe(false);

      // Step 2: change title
      store.updateWidgetConfig(tabId, widgetId, { title: 'Renamed Again' });
      expect(store.isDirty(tabId)).toBe(true);

      // Undo back to Step 1 (the saved state)
      store.undo(tabId);
      expect(store.getDocument(tabId)?.widgets[0].title).toBe('Orders Over Time');
      expect(store.isDirty(tabId)).toBe(false); // Clean again!

      // Undo back to Step 0 (before save)
      store.undo(tabId);
      expect(store.getDocument(tabId)?.widgets[0].x).toBe(0);
      expect(store.isDirty(tabId)).toBe(true); // Dirty relative to Step 1

      // Redo back to Step 1 (the saved state)
      store.redo(tabId);
      expect(store.getDocument(tabId)?.widgets[0].x).toBe(2);
      expect(store.isDirty(tabId)).toBe(false); // Clean again!
    });

    it('a layout commit that changes nothing is not a step and keeps the redo stack', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 3, y: 0, w: 6, h: 4 }]);
      store.undo(tabId);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(true);

      // Releasing a widget where it already is.
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 0, y: 0, w: 6, h: 4 }]);
      store.setDashboardTitle(tabId, 'Sales Dashboard');

      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(0);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(true);
      expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
    });

    it('picking a variable value is not a step, and undo keeps the picked value', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      store.setDashboardVariables(tabId, [
        { name: 'env', type: 'custom', options: ['prod', 'dev'], value: 'prod' }
      ]);
      store.updateWidgetLayouts(tabId, [{ id: widgetId, x: 2, y: 0, w: 6, h: 4 }]);
      store.undo(tabId);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(true);

      store.updateDashboardVariableValue(tabId, 'env', 'dev');
      // The pick neither added a step nor cleared the redo stack.
      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(1);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(true);

      // Redo the layout and undo it again: the viewer's pick survives both.
      store.redo(tabId);
      expect(store.getDocument(tabId)?.variables?.[0].value).toBe('dev');
      store.undo(tabId);
      expect(store.getDocument(tabId)?.variables?.[0].value).toBe('dev');
    });

    it('a presentation undo keeps a widget error and its running state', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      store.updateWidgetConfig(tabId, widgetId, { title: 'Renamed' });
      store.setWidgetError(tabId, widgetId, 'relation "orders" does not exist');

      const invalidated = store.undo(tabId);

      expect(invalidated).toEqual([]);
      const widget = store.getDocument(tabId)?.widgets[0];
      expect(widget?.title).toBe('Orders Over Time');
      expect(widget?.error).toBe('relation "orders" does not exist');

      store.setWidgetRunning(tabId, widgetId, true);
      store.redo(tabId);
      expect(store.getDocument(tabId)?.widgets[0].isRunning).toBe(true);
    });

    it('removeDashboard drops the undo and redo history for that tab', () => {
      const store = useDashboardStore.getState();
      store.loadDashboard(tabId, sampleDocWithRunState);
      store.updateWidgetConfig(tabId, widgetId, { title: 'Change 1' });
      store.updateWidgetConfig(tabId, widgetId, { title: 'Change 2' });
      store.undo(tabId);

      expect(useDashboardStore.getState().history[tabId]?.past).toHaveLength(1);
      expect(useDashboardStore.getState().history[tabId]?.future).toHaveLength(1);

      store.removeDashboard(tabId);
      expect(useDashboardStore.getState().history[tabId]).toBeUndefined();
      expect(useDashboardStore.getState().canUndo(tabId)).toBe(false);
      expect(useDashboardStore.getState().canRedo(tabId)).toBe(false);
    });
  });

  describe('loadDashboard layout normalisation', () => {
    it('loadDashboard on the hostile layout gives non-overlapping, in-grid, bounded boxes and isDirty false', () => {
      const store = useDashboardStore.getState();
      const hostileDoc: DashboardDocument = {
        version: 2,
        metadata: { title: 'Hostile Layout', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        widgets: [
          // Overlapping box A at (0, 0, 4, 3)
          {
            id: 'box-overlap-a',
            title: 'Overlap A',
            type: 'line',
            sql: 'SELECT 1',
            x: 0,
            y: 0,
            w: 4,
            h: 3
          },
          // Overlapping box B also at (0, 0, 4, 3)
          {
            id: 'box-overlap-b',
            title: 'Overlap B',
            type: 'bar',
            sql: 'SELECT 2',
            x: 0,
            y: 0,
            w: 4,
            h: 3
          },
          // Past the right edge (x: 10, w: 6 -> extends to 16 > 12)
          {
            id: 'box-past-edge',
            title: 'Past Edge',
            type: 'pie',
            sql: 'SELECT 3',
            x: 10,
            y: 0,
            w: 6,
            h: 2
          },
          // w:0, h:0, x:-2
          {
            id: 'box-zero-dim',
            title: 'Zero Dim',
            type: 'line',
            sql: 'SELECT 4',
            x: -2,
            y: 1,
            w: 0,
            h: 0
          },
          // Without x/y/w/h
          {
            id: 'box-no-coords',
            title: 'No Coords',
            type: 'metric',
            sql: 'SELECT 5'
          } as DashboardWidget,
          // Fractions
          {
            id: 'box-fractions',
            title: 'Fractions',
            type: 'gauge',
            sql: 'SELECT 6',
            x: 2.4,
            y: 1.7,
            w: 4.2,
            h: 3.8
          },
          // y: 1000000
          {
            id: 'box-huge-y',
            title: 'Huge Y',
            type: 'table',
            sql: 'SELECT 7',
            x: 0,
            y: 1000000,
            w: 4,
            h: 2
          }
        ]
      };

      store.loadDashboard('hostile-tab', hostileDoc);

      expect(store.isDirty('hostile-tab')).toBe(false);

      const loaded = store.getDocument('hostile-tab');
      expect(loaded).toBeDefined();
      const widgets = loaded!.widgets;
      expect(widgets).toHaveLength(7);

      // Check bounds and integer coordinates
      for (const w of widgets) {
        expect(Number.isInteger(w.x)).toBe(true);
        expect(Number.isInteger(w.y)).toBe(true);
        expect(Number.isInteger(w.w)).toBe(true);
        expect(Number.isInteger(w.h)).toBe(true);

        expect(w.w).toBeGreaterThanOrEqual(2);
        expect(w.w).toBeLessThanOrEqual(12);
        expect(w.h).toBeGreaterThanOrEqual(2);
        expect(w.x).toBeGreaterThanOrEqual(0);
        expect(w.x + w.w).toBeLessThanOrEqual(12);
        expect(w.y).toBeGreaterThanOrEqual(0);
      }

      // Check no overlaps
      for (let i = 0; i < widgets.length; i++) {
        for (let j = i + 1; j < widgets.length; j++) {
          const a = widgets[i];
          const b = widgets[j];
          const hasOverlap =
            a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
          expect(hasOverlap).toBe(false);
        }
      }

      // Check huge y box is bounded (capped at total layout height, well below 1000000)
      const hugeYWidget = widgets.find(w => w.id === 'box-huge-y');
      expect(hugeYWidget).toBeDefined();
      expect(hugeYWidget!.y).toBeLessThanOrEqual(18);

      // Check no data is lost
      expect(widgets.map(w => w.title)).toEqual([
        'Overlap A',
        'Overlap B',
        'Past Edge',
        'Zero Dim',
        'No Coords',
        'Fractions',
        'Huge Y'
      ]);
      expect(widgets.map(w => w.sql)).toEqual([
        'SELECT 1',
        'SELECT 2',
        'SELECT 3',
        'SELECT 4',
        'SELECT 5',
        'SELECT 6',
        'SELECT 7'
      ]);
    });

    it('a valid layout is unchanged and in the same order', () => {
      const store = useDashboardStore.getState();
      const validDoc: DashboardDocument = {
        version: 2,
        metadata: { title: 'Valid Layout', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        widgets: [
          { id: 'w1', title: 'Top Left', type: 'line', sql: 'SELECT 1', x: 0, y: 0, w: 6, h: 3 },
          { id: 'w2', title: 'Top Right', type: 'bar', sql: 'SELECT 2', x: 6, y: 0, w: 6, h: 3 },
          { id: 'w3', title: 'Bottom', type: 'pie', sql: 'SELECT 3', x: 0, y: 3, w: 12, h: 4 }
        ]
      };

      store.loadDashboard('valid-tab', validDoc);

      expect(store.isDirty('valid-tab')).toBe(false);
      const loaded = store.getDocument('valid-tab');
      expect(loaded!.widgets).toEqual(validDoc.widgets);
    });
  });
});
