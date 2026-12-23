import { describe, it, expect } from 'vitest';
import { MIN_REFRESH_MS, parseRefreshIntervalMs, withJitter, isStale } from './refreshSchedule';

describe('refreshSchedule', () => {
  describe('MIN_REFRESH_MS', () => {
    it('is 5000 milliseconds', () => {
      expect(MIN_REFRESH_MS).toBe(5000);
    });
  });

  describe('parseRefreshIntervalMs', () => {
    it('parses all standard drawer options correctly', () => {
      expect(parseRefreshIntervalMs('off')).toBeNull();
      expect(parseRefreshIntervalMs('5s')).toBe(5_000);
      expect(parseRefreshIntervalMs('10s')).toBe(10_000);
      expect(parseRefreshIntervalMs('30s')).toBe(30_000);
      expect(parseRefreshIntervalMs('1m')).toBe(60_000);
      expect(parseRefreshIntervalMs('5m')).toBe(300_000);
      expect(parseRefreshIntervalMs('15m')).toBe(900_000);
      expect(parseRefreshIntervalMs('30m')).toBe(1_800_000);
      expect(parseRefreshIntervalMs('1h')).toBe(3_600_000);
      expect(parseRefreshIntervalMs('2h')).toBe(7_200_000);
    });

    it('parses other valid durations like 90s, hours, days, ms', () => {
      expect(parseRefreshIntervalMs('90s')).toBe(90_000);
      expect(parseRefreshIntervalMs('1d')).toBe(86_400_000);
      expect(parseRefreshIntervalMs('5000ms')).toBe(5_000);
      expect(parseRefreshIntervalMs('10000ms')).toBe(10_000);
    });

    it('handles case-insensitivity and surrounding whitespace', () => {
      expect(parseRefreshIntervalMs(' OFF ')).toBeNull();
      expect(parseRefreshIntervalMs('  5S  ')).toBe(5_000);
      expect(parseRefreshIntervalMs(' 1M ')).toBe(60_000);
      expect(parseRefreshIntervalMs(' 2H ')).toBe(7_200_000);
    });

    it('clamps sub-5s positive intervals to MIN_REFRESH_MS', () => {
      expect(parseRefreshIntervalMs('1s')).toBe(5_000);
      expect(parseRefreshIntervalMs('2s')).toBe(5_000);
      expect(parseRefreshIntervalMs('4s')).toBe(5_000);
      expect(parseRefreshIntervalMs('500ms')).toBe(5_000);
    });

    it('returns null for zero and negative intervals', () => {
      expect(parseRefreshIntervalMs('0s')).toBeNull();
      expect(parseRefreshIntervalMs('0m')).toBeNull();
      expect(parseRefreshIntervalMs('-1s')).toBeNull();
      expect(parseRefreshIntervalMs('-5s')).toBeNull();
    });

    it('returns null for empty, undefined, or unparsable values', () => {
      expect(parseRefreshIntervalMs(undefined)).toBeNull();
      expect(parseRefreshIntervalMs('')).toBeNull();
      expect(parseRefreshIntervalMs('   ')).toBeNull();
      expect(parseRefreshIntervalMs('garbage')).toBeNull();
      expect(parseRefreshIntervalMs('abc')).toBeNull();
      expect(parseRefreshIntervalMs('123')).toBeNull();
      expect(parseRefreshIntervalMs('invalid5s')).toBeNull();
    });
  });

  describe('withJitter', () => {
    it('computes exact bounds with injected random returning 0, 0.5, and 1', () => {
      const ms = 10_000;
      // random = 0 => factor = 1 - 0.1 = 0.9 => 9000
      expect(withJitter(ms, () => 0)).toBe(9_000);
      // random = 0.5 => factor = 1 + 0 = 1.0 => 10000
      expect(withJitter(ms, () => 0.5)).toBe(10_000);
      // random = 1 => factor = 1 + 0.1 = 1.1 => 11000
      expect(withJitter(ms, () => 1)).toBe(11_000);
    });

    it('never produces a value below MIN_REFRESH_MS', () => {
      // 5000 * 0.9 = 4500, but clamped to 5000
      expect(withJitter(5_000, () => 0)).toBe(5_000);
      expect(withJitter(1_000, () => 1)).toBe(5_000);
    });

    it('respects custom jitter ratio', () => {
      const ms = 10_000;
      expect(withJitter(ms, () => 0, 0.2)).toBe(8_000);
      expect(withJitter(ms, () => 1, 0.2)).toBe(12_000);
    });

    it('produces values within expected bounds when using default Math.random', () => {
      const ms = 10_000;
      for (let i = 0; i < 50; i++) {
        const jittered = withJitter(ms);
        expect(jittered).toBeGreaterThanOrEqual(9_000);
        expect(jittered).toBeLessThanOrEqual(11_000);
        expect(jittered).toBeGreaterThanOrEqual(MIN_REFRESH_MS);
      }
    });
  });

  describe('isStale', () => {
    it('returns true when lastRunAt is undefined', () => {
      expect(isStale(undefined, 5_000, 10_000)).toBe(true);
      expect(isStale(undefined, 60_000, 0)).toBe(true);
    });

    it('returns false when elapsed time is less than the interval', () => {
      const ms = 5_000;
      const lastRunAt = 10_000;
      expect(isStale(lastRunAt, ms, 14_999)).toBe(false);
      expect(isStale(lastRunAt, ms, 10_000)).toBe(false);
    });

    it('returns true when elapsed time equals or exceeds the interval', () => {
      const ms = 5_000;
      const lastRunAt = 10_000;
      expect(isStale(lastRunAt, ms, 15_000)).toBe(true);
      expect(isStale(lastRunAt, ms, 20_000)).toBe(true);
    });

    it('returns false when clock moves backwards', () => {
      const ms = 5_000;
      const lastRunAt = 10_000;
      expect(isStale(lastRunAt, ms, 8_000)).toBe(false);
    });
  });
});
