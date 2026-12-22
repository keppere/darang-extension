import { describe, expect, it } from 'vitest';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import {
  serializeDashboard,
  stripWidgetRunState,
  toPersistedDashboard,
  validateDashboardJson
} from './dashboardSerialization';

describe('dashboardSerialization', () => {
  const sampleWidget: DashboardWidget = {
    id: 'widget-1',
    title: 'Active Users',
    type: 'line',
    sql: 'SELECT date, count FROM users',
    x: 0,
    y: 0,
    w: 6,
    h: 4,
    xAxisColumn: 'date',
    yAxisColumns: ['count'],
    options: { smooth: true },
    output: {
      rows: [{ date: '2026-01-01', count: 42 }],
      fields: [
        { name: 'date', type: 'text', nullable: false },
        { name: 'count', type: 'integer', nullable: false }
      ],
      executionTimeMs: 15
    },
    isRunning: true,
    error: 'connection timeout'
  };

  const sampleDoc: DashboardDocument = {
    version: 1,
    metadata: {
      title: 'Metrics Dashboard',
      defaultConnectionId: 'conn-1',
      defaultDatabase: 'analytics',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z'
    },
    timeRange: { from: 'now-1h', to: 'now', relative: '1h' },
    refreshInterval: 'off',
    variables: [],
    widgets: [sampleWidget]
  };

  describe('stripWidgetRunState', () => {
    it('returns a copy without output, isRunning, and error keys', () => {
      const stripped = stripWidgetRunState(sampleWidget);

      expect('output' in stripped).toBe(false);
      expect('isRunning' in stripped).toBe(false);
      expect('error' in stripped).toBe(false);
      expect(stripped.id).toBe('widget-1');
      expect(stripped.title).toBe('Active Users');
      expect(stripped.sql).toBe('SELECT date, count FROM users');
      expect(stripped.options).toEqual({ smooth: true });
    });

    it('does not mutate the input widget', () => {
      const widgetCopy = JSON.parse(JSON.stringify(sampleWidget)) as DashboardWidget;
      stripWidgetRunState(widgetCopy);

      expect(widgetCopy.output).toBeDefined();
      expect(widgetCopy.isRunning).toBe(true);
      expect(widgetCopy.error).toBe('connection timeout');
    });
  });

  describe('toPersistedDashboard', () => {
    it('returns a copy with all widgets stripped of runtime execution state', () => {
      const persisted = toPersistedDashboard(sampleDoc);

      expect(persisted).not.toBe(sampleDoc);
      expect(persisted.widgets).toHaveLength(1);
      expect('output' in persisted.widgets[0]).toBe(false);
      expect('isRunning' in persisted.widgets[0]).toBe(false);
      expect('error' in persisted.widgets[0]).toBe(false);
      expect(persisted.metadata.title).toBe('Metrics Dashboard');
    });

    it('does not mutate the input document or its widgets', () => {
      const docCopy = JSON.parse(JSON.stringify(sampleDoc)) as DashboardDocument;
      toPersistedDashboard(docCopy);

      expect(docCopy.widgets[0].output).toBeDefined();
      expect(docCopy.widgets[0].isRunning).toBe(true);
      expect(docCopy.widgets[0].error).toBe('connection timeout');
    });

    it('tolerates widgets undefined and treats it as an empty array', () => {
      const docWithoutWidgets = {
        version: 1,
        metadata: {
          title: 'Empty Dashboard',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      } as unknown as DashboardDocument;

      const persisted = toPersistedDashboard(docWithoutWidgets);
      expect(persisted.widgets).toEqual([]);
    });
  });

  describe('serializeDashboard', () => {
    it('produces output where no widget contains output, isRunning, or error keys', () => {
      const json = serializeDashboard(sampleDoc);
      const parsed = JSON.parse(json) as DashboardDocument;

      expect(parsed.widgets).toHaveLength(1);
      expect('output' in parsed.widgets[0]).toBe(false);
      expect('isRunning' in parsed.widgets[0]).toBe(false);
      expect('error' in parsed.widgets[0]).toBe(false);
      expect(json).not.toContain('"output"');
      expect(json).not.toContain('"isRunning"');
      expect(json).not.toContain('"error"');
    });

    it('does not mutate the input document', () => {
      const docCopy = JSON.parse(JSON.stringify(sampleDoc)) as DashboardDocument;
      serializeDashboard(docCopy);

      expect(docCopy.widgets[0].output).toBeDefined();
      expect(docCopy.widgets[0].isRunning).toBe(true);
      expect(docCopy.widgets[0].error).toBe('connection timeout');
    });

    it('produces compact JSON by default and pretty-printed JSON when opts.pretty is true', () => {
      const compact = serializeDashboard(sampleDoc);
      const pretty = serializeDashboard(sampleDoc, { pretty: true });

      expect(compact).not.toContain('\n');
      expect(pretty).toContain('\n');
      expect(pretty).toBe(JSON.stringify(toPersistedDashboard(sampleDoc), null, 2));
      expect(compact).toBe(JSON.stringify(toPersistedDashboard(sampleDoc)));
    });

    it('round-trips through JSON.parse to a document equal to the stripped one', () => {
      const json = serializeDashboard(sampleDoc);
      const roundTripped = JSON.parse(json) as DashboardDocument;
      const expected = toPersistedDashboard(sampleDoc);

      expect(roundTripped).toEqual(expected);
    });

    it('does not throw when document widgets is undefined', () => {
      const docWithoutWidgets = {
        version: 1,
        metadata: {
          title: 'Empty Dashboard',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      } as unknown as DashboardDocument;

      expect(() => serializeDashboard(docWithoutWidgets)).not.toThrow();
      const parsed = JSON.parse(serializeDashboard(docWithoutWidgets)) as DashboardDocument;
      expect(parsed.widgets).toEqual([]);
    });

    it('tolerates a null document (a file that parsed to null) without throwing', () => {
      expect(() => toPersistedDashboard(null as unknown as DashboardDocument)).not.toThrow();
      expect(toPersistedDashboard(null as unknown as DashboardDocument).widgets).toEqual([]);
    });
  });

  describe('validateDashboardJson', () => {
    it('validates a valid dashboard object with widgets', () => {
      const json = JSON.stringify({
        version: 1,
        widgets: [{ id: 'w1', title: 'Chart', type: 'line', x: 0, y: 0, w: 6, h: 4 }]
      });
      const result = validateDashboardJson(json, 'file');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.doc.widgets).toHaveLength(1);
      }
    });

    it('considers an object with no widgets key to be valid', () => {
      const result = validateDashboardJson('{}', 'file');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.doc).toEqual({});
      }
    });

    it('rejects an invalid JSON string with appropriate source message', () => {
      const fileRes = validateDashboardJson('not json', 'file');
      expect(fileRes.ok).toBe(false);
      if (!fileRes.ok) {
        expect(fileRes.error).toBe('The file is not valid JSON');
      }

      const cloudRes = validateDashboardJson('not json', 'cloud');
      expect(cloudRes.ok).toBe(false);
      if (!cloudRes.ok) {
        expect(cloudRes.error).toBe('The cloud document is not valid JSON');
      }
    });

    it('rejects null with appropriate source message', () => {
      const fileRes = validateDashboardJson('null', 'file');
      expect(fileRes.ok).toBe(false);
      if (!fileRes.ok) {
        expect(fileRes.error).toBe('The dashboard file is not a valid dashboard object');
      }

      const cloudRes = validateDashboardJson('null', 'cloud');
      expect(cloudRes.ok).toBe(false);
      if (!cloudRes.ok) {
        expect(cloudRes.error).toBe('The cloud document is not a valid dashboard object');
      }
    });

    it('rejects an array with appropriate source message', () => {
      const fileRes = validateDashboardJson('[]', 'file');
      expect(fileRes.ok).toBe(false);
      if (!fileRes.ok) {
        expect(fileRes.error).toBe('The dashboard file is not a valid dashboard object');
      }

      const cloudRes = validateDashboardJson('[]', 'cloud');
      expect(cloudRes.ok).toBe(false);
      if (!cloudRes.ok) {
        expect(cloudRes.error).toBe('The cloud document is not a valid dashboard object');
      }
    });

    it('rejects widgets that is not an array with appropriate source message', () => {
      const fileRes = validateDashboardJson('{"widgets": "invalid"}', 'file');
      expect(fileRes.ok).toBe(false);
      if (!fileRes.ok) {
        expect(fileRes.error).toBe('The dashboard file has no widget list');
      }

      const cloudRes = validateDashboardJson('{"widgets": 123}', 'cloud');
      expect(cloudRes.ok).toBe(false);
      if (!cloudRes.ok) {
        expect(cloudRes.error).toBe('The cloud dashboard has no widget list');
      }
    });
  });
});

describe('lastRunAt is run state', () => {
  it('is stripped from persisted widgets and never serialized', () => {
    const widget = {
      id: 'w1',
      title: 'T',
      type: 'table',
      sql: 'SELECT 1',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      lastRunAt: 1_700_000_000_000,
      maxRows: 500
    } as DashboardWidget;
    const stripped = stripWidgetRunState(widget);
    expect('lastRunAt' in stripped).toBe(false);
    // maxRows is configuration and stays
    expect(stripped.maxRows).toBe(500);
  });
});
