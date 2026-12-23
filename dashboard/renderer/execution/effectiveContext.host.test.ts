import { describe, it, expect } from 'vitest';
import {
  effectiveTimeRange,
  effectiveRefreshInterval,
  effectiveTimezone,
  hasWidgetOverrides
} from './effectiveContext';

const doc = {
  timeRange: { from: 'now-24h', to: 'now', relative: '24h' },
  refreshInterval: '1m',
  metadata: { timezone: 'UTC' }
};

describe('effective dashboard context', () => {
  it('a widget value wins over the dashboard', () => {
    expect(effectiveTimeRange({ timeRange: '7d' }, doc)).toBe('7d');
    expect(effectiveRefreshInterval({ refreshInterval: '30s' }, doc)).toBe('30s');
  });

  it('an absent widget value follows the dashboard', () => {
    expect(effectiveTimeRange({}, doc)).toBe('24h');
    expect(effectiveRefreshInterval({}, doc)).toBe('1m');
    expect(effectiveTimezone(doc)).toBe('UTC');
  });

  it('falls back to from, then to the old defaults', () => {
    expect(effectiveTimeRange({}, { timeRange: { from: 'now-6h', to: 'now' } })).toBe('now-6h');
    expect(effectiveTimeRange({}, undefined)).toBe('1h');
    expect(effectiveRefreshInterval({}, undefined)).toBe('off');
    expect(effectiveTimezone(undefined)).toBe('local');
  });

  it('reports overrides', () => {
    expect(hasWidgetOverrides({})).toBe(false);
    expect(hasWidgetOverrides({ timeRange: '7d' })).toBe(true);
    expect(hasWidgetOverrides({ refreshInterval: '30s' })).toBe(true);
  });

  describe('absolute time range', () => {
    const absDoc = {
      timeRange: {
        from: '2025-01-01T00:00:00.000Z',
        to: '2025-01-02T00:00:00.000Z'
      }
    };

    it('returns from/to joined when relative is undefined and both ends are ISO instants', () => {
      expect(effectiveTimeRange({}, absDoc)).toBe(
        '2025-01-01T00:00:00.000Z/2025-01-02T00:00:00.000Z'
      );
    });

    it('a widget relative override wins over an absolute dashboard range', () => {
      expect(effectiveTimeRange({ timeRange: '15m' }, absDoc)).toBe('15m');
    });

    it('relative property takes precedence when defined', () => {
      const mixedDoc = {
        timeRange: {
          from: '2025-01-01T00:00:00.000Z',
          to: '2025-01-02T00:00:00.000Z',
          relative: '6h'
        }
      };
      expect(effectiveTimeRange({}, mixedDoc)).toBe('6h');
    });

    it('falls back to from when bounds are not valid ISO instants', () => {
      const nonIsoDoc = {
        timeRange: {
          from: 'now-1h',
          to: 'now'
        }
      };
      expect(effectiveTimeRange({}, nonIsoDoc)).toBe('now-1h');
    });
  });
});
