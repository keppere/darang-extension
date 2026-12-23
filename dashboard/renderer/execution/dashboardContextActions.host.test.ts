import { describe, it, expect } from 'vitest';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import {
  widgetsFollowingDashboardTimeRange,
  widgetsReferencingVariable,
  globalTimeRangeFromKey,
  lastUpdatedAt,
  overriddenWidgetCount,
  refreshWidgets
} from './dashboardContextActions';

describe('dashboardContextActions', () => {
  const createWidget = (overrides?: Partial<DashboardWidget>): DashboardWidget => ({
    id: 'w1',
    title: 'Test',
    type: 'table',
    sql: 'SELECT 1',
    x: 0,
    y: 0,
    w: 6,
    h: 3,
    ...overrides
  });

  describe('widgetsFollowingDashboardTimeRange', () => {
    it('returns empty array when list is empty', () => {
      expect(widgetsFollowingDashboardTimeRange([])).toEqual([]);
    });

    it('filters out widgets with their own timeRange', () => {
      const w1 = createWidget({ id: 'w1', timeRange: '1h' });
      const w2 = createWidget({ id: 'w2', timeRange: undefined });
      const w3 = createWidget({ id: 'w3', timeRange: '24h' });
      const w4 = createWidget({ id: 'w4' });

      expect(widgetsFollowingDashboardTimeRange([w1, w2, w3, w4])).toEqual([w2, w4]);
    });

    it('returns all widgets when none have timeRange', () => {
      const w1 = createWidget({ id: 'w1' });
      const w2 = createWidget({ id: 'w2' });
      expect(widgetsFollowingDashboardTimeRange([w1, w2])).toEqual([w1, w2]);
    });
  });

  describe('widgetsReferencingVariable', () => {
    it('returns empty array when list is empty', () => {
      expect(widgetsReferencingVariable([], 'env')).toEqual([]);
    });

    it('returns only widgets that reference the variable in sql', () => {
      const w1 = createWidget({ id: 'w1', sql: 'SELECT * FROM users WHERE env = $env' });
      const w2 = createWidget({ id: 'w2', sql: 'SELECT * FROM orders WHERE status = ${status}' });
      const w3 = createWidget({ id: 'w3', sql: 'SELECT count(*) FROM logs' });

      expect(widgetsReferencingVariable([w1, w2, w3], 'env')).toEqual([w1]);
      expect(widgetsReferencingVariable([w1, w2, w3], 'status')).toEqual([w2]);
      expect(widgetsReferencingVariable([w1, w2, w3], 'missing')).toEqual([]);
    });

    it('finds references inside targets array', () => {
      const w1 = createWidget({
        id: 'w1',
        sql: 'SELECT 1',
        targets: [{ id: 't1', sql: 'SELECT * FROM metrics WHERE server = $server' }]
      });
      const w2 = createWidget({ id: 'w2', sql: 'SELECT 1' });

      expect(widgetsReferencingVariable([w1, w2], 'server')).toEqual([w1]);
    });
  });

  describe('globalTimeRangeFromKey', () => {
    it('constructs GlobalTimeRange with from, to, and relative set to key', () => {
      expect(globalTimeRangeFromKey('24h')).toEqual({
        from: '24h',
        to: 'now',
        relative: '24h'
      });
      expect(globalTimeRangeFromKey('today')).toEqual({
        from: 'today',
        to: 'now',
        relative: 'today'
      });
    });
  });

  describe('lastUpdatedAt', () => {
    it('returns undefined for empty list', () => {
      expect(lastUpdatedAt([])).toBeUndefined();
    });

    it('returns undefined when no widgets have lastRunAt', () => {
      const w1 = createWidget({ id: 'w1', lastRunAt: undefined });
      const w2 = createWidget({ id: 'w2', lastRunAt: undefined });
      expect(lastUpdatedAt([w1, w2])).toBeUndefined();
    });

    it('returns largest lastRunAt epoch ms among widgets', () => {
      const w1 = createWidget({ id: 'w1', lastRunAt: 1000 });
      const w2 = createWidget({ id: 'w2', lastRunAt: 5000 });
      const w3 = createWidget({ id: 'w3', lastRunAt: 2500 });
      const w4 = createWidget({ id: 'w4', lastRunAt: undefined });

      expect(lastUpdatedAt([w1, w2, w3, w4])).toBe(5000);
    });
  });

  describe('overriddenWidgetCount', () => {
    it('returns 0 for empty list', () => {
      expect(overriddenWidgetCount([])).toBe(0);
    });

    it('returns 0 when no widgets have overrides', () => {
      const w1 = createWidget({ id: 'w1' });
      const w2 = createWidget({ id: 'w2' });
      expect(overriddenWidgetCount([w1, w2])).toBe(0);
    });

    it('counts widgets that have timeRange or refreshInterval or both', () => {
      const w1 = createWidget({ id: 'w1', timeRange: '1h' });
      const w2 = createWidget({ id: 'w2', refreshInterval: '30s' });
      const w3 = createWidget({ id: 'w3', timeRange: '7d', refreshInterval: '1m' });
      const w4 = createWidget({ id: 'w4' });

      expect(overriddenWidgetCount([w1, w2, w3, w4])).toBe(3);
    });
  });

  describe('refreshWidgets', () => {
    it('returns empty array when widgets is empty', () => {
      expect(refreshWidgets([], { refreshInterval: '1m' })).toEqual([]);
    });

    it('preserves object identity when widget has its own override', () => {
      const w1 = createWidget({ id: 'w1', refreshInterval: '10s' });
      const doc: Pick<DashboardDocument, 'refreshInterval'> = { refreshInterval: '1m' };

      const result = refreshWidgets([w1], doc);
      expect(result[0]).toBe(w1);
      expect(result[0].refreshInterval).toBe('10s');
    });

    it('preserves object identity when widget refreshInterval already matches effective', () => {
      const w1 = createWidget({ id: 'w1', refreshInterval: '1m' });
      const doc: Pick<DashboardDocument, 'refreshInterval'> = { refreshInterval: '1m' };

      const result = refreshWidgets([w1], doc);
      expect(result[0]).toBe(w1);
    });

    it('replaces refreshInterval with dashboard interval when widget follows dashboard', () => {
      const w1 = createWidget({ id: 'w1', refreshInterval: undefined });
      const doc: Pick<DashboardDocument, 'refreshInterval'> = { refreshInterval: '5m' };

      const result = refreshWidgets([w1], doc);
      expect(result[0]).not.toBe(w1);
      expect(result[0].refreshInterval).toBe('5m');
      expect(result[0].id).toBe('w1');
    });

    it('preserves identity for unaffected widgets and updates affected widgets', () => {
      const wOverride = createWidget({ id: 'w1', refreshInterval: '15s' });
      const wFollowing = createWidget({ id: 'w2', refreshInterval: undefined });
      const doc: Pick<DashboardDocument, 'refreshInterval'> = { refreshInterval: '1m' };

      const result = refreshWidgets([wOverride, wFollowing], doc);
      expect(result[0]).toBe(wOverride);
      expect(result[1]).not.toBe(wFollowing);
      expect(result[1].refreshInterval).toBe('1m');
    });
  });
  describe('shadowing and bad timestamps', () => {
    const base = { title: 't', type: 'table' as const, x: 0, y: 0, w: 1, h: 1 };

    it('a widget that defines its own variable is not re-run for the dashboard one', () => {
      const shadowed = {
        ...base,
        id: 'a',
        sql: 'SELECT $env',
        variables: [{ name: 'env', options: [], value: 'staging' }]
      };
      const plain = { ...base, id: 'b', sql: 'SELECT $env' };
      expect(widgetsReferencingVariable([shadowed, plain], 'env').map(w => w.id)).toEqual(['b']);
    });

    it('lastUpdatedAt ignores a NaN timestamp', () => {
      expect(lastUpdatedAt([{ lastRunAt: NaN }, { lastRunAt: 5 }])).toBe(5);
      expect(lastUpdatedAt([{ lastRunAt: NaN }])).toBeUndefined();
    });
  });
});
