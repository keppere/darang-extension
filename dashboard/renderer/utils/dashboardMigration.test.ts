import { describe, it, expect } from 'vitest';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import {
  migrateDashboardDocument,
  withExplicitSources,
  CURRENT_DASHBOARD_VERSION
} from './dashboardMigration';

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

describe('withExplicitSources', () => {
  const inheriting = (widgets: DashboardWidget[], defaults = {}): DashboardDocument => {
    const base = doc(2, widgets);
    return {
      ...base,
      metadata: {
        ...base.metadata,
        defaultConnectionId: 'c-default',
        defaultDatabase: 'db-default',
        ...defaults
      }
    };
  };

  it('names what each widget already ran on', () => {
    const out = withExplicitSources(
      inheriting([
        widget('none'),
        widget('blank', { connectionId: '', database: '' }),
        widget('own database', { database: 'other' }),
        widget('own connection', { connectionId: 'c-own' }),
        widget('own both', { connectionId: 'c-own', database: 'other' })
      ])
    );
    expect(out.widgets.map(w => [w.connectionId, w.database])).toEqual([
      ['c-default', 'db-default'],
      ['c-default', 'db-default'],
      ['c-default', 'other'],
      ['c-own', 'db-default'],
      ['c-own', 'other']
    ]);
  });

  it('names the source of a query variable, and leaves the other variables alone', () => {
    const custom = { name: 'env', type: 'custom' as const, options: ['a'], value: 'a' };
    const query = { name: 'region', type: 'query' as const, options: [], value: '' };
    const out = withExplicitSources({ ...inheriting([]), variables: [custom, query] });
    expect(out.variables?.[0]).toEqual(custom);
    expect(out.variables?.[1]).toMatchObject({
      connectionId: 'c-default',
      database: 'db-default'
    });
  });

  it('leaves a widget without a connection when the dashboard has no default', () => {
    const none = { defaultConnectionId: undefined, defaultDatabase: undefined };
    const out = withExplicitSources(inheriting([widget('a')], none));
    expect(out.widgets[0].connectionId).toBeUndefined();
  });

  it('keeps an empty database empty once the sources are named: it means the connection’s own', () => {
    const named = withExplicitSources(inheriting([]));
    const out = withExplicitSources({
      ...named,
      widgets: [widget('a', { connectionId: 'c-own', database: '' })]
    });
    expect(out.widgets[0].database).toBe('');
  });

  it('still fills in a widget that an older version added to a dashboard with named sources', () => {
    const named = withExplicitSources(inheriting([]));
    const out = withExplicitSources({ ...named, widgets: [widget('added by 1.6')] });
    expect(out.widgets[0]).toMatchObject({ connectionId: 'c-default', database: 'db-default' });
  });

  it('does not change its input', () => {
    const input = inheriting([widget('a')]);
    const before = JSON.stringify(input);
    withExplicitSources(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});
