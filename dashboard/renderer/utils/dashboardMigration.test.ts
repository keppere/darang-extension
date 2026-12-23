import { describe, it, expect } from 'vitest';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import { migrateDashboardDocument, CURRENT_DASHBOARD_VERSION } from './dashboardMigration';

function widget(id: string, extra: Partial<DashboardWidget> = {}): DashboardWidget {
  return { id, title: id, type: 'table', sql: 'SELECT 1', x: 0, y: 0, w: 4, h: 3, ...extra };
}

function doc(version: 1 | 2, widgets: DashboardWidget[]): DashboardDocument {
  return {
    version,
    metadata: {
      title: 'D',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    widgets
  };
}

describe('migrateDashboardDocument', () => {
  it('clears the old defaults 1h / off on a v1 document and bumps the version', () => {
    const out = migrateDashboardDocument(
      doc(1, [widget('a', { timeRange: '1h', refreshInterval: 'off' })])
    );
    expect(out.version).toBe(CURRENT_DASHBOARD_VERSION);
    expect('timeRange' in out.widgets[0]).toBe(false);
    expect('refreshInterval' in out.widgets[0]).toBe(false);
  });

  it('keeps every other value as an explicit override', () => {
    const out = migrateDashboardDocument(
      doc(1, [
        widget('a', { timeRange: '24h', refreshInterval: '30s' }),
        widget('b', { timeRange: '1h', refreshInterval: '5m' })
      ])
    );
    expect(out.widgets[0].timeRange).toBe('24h');
    expect(out.widgets[0].refreshInterval).toBe('30s');
    expect('timeRange' in out.widgets[1]).toBe(false);
    expect(out.widgets[1].refreshInterval).toBe('5m');
  });

  it('treats a document without a version as v1', () => {
    const d = doc(1, [widget('a', { timeRange: '1h' })]) as unknown as Record<string, unknown>;
    delete d.version;
    const out = migrateDashboardDocument(d as unknown as DashboardDocument);
    expect(out.version).toBe(2);
    expect('timeRange' in out.widgets[0]).toBe(false);
  });

  it('leaves a v2 document alone (same object)', () => {
    const d = doc(2, [widget('a', { timeRange: '1h' })]);
    expect(migrateDashboardDocument(d)).toBe(d);
  });

  it('does not mutate its input and tolerates odd shapes', () => {
    const d = doc(1, [widget('a', { timeRange: '1h' })]);
    const snapshot = JSON.stringify(d);
    migrateDashboardDocument(d);
    expect(JSON.stringify(d)).toBe(snapshot);

    const noWidgets = { version: 1, metadata: d.metadata } as unknown as DashboardDocument;
    expect(migrateDashboardDocument(noWidgets).widgets).toEqual([]);
    expect(migrateDashboardDocument(null as unknown as DashboardDocument)).toBeNull();
  });
  it('drops empty-string overrides', () => {
    const out = migrateDashboardDocument(
      doc(1, [widget('a', { timeRange: '', refreshInterval: '' })])
    );
    expect('timeRange' in out.widgets[0]).toBe(false);
    expect('refreshInterval' in out.widgets[0]).toBe(false);
  });
});
