import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveTimeRange,
  replaceTimeVariables,
  parseIntervalToSeconds,
  expandVariables,
  expandTimeGroupMacro,
  expandQuery,
  detectWidgetType,
  formatValue,
  getThresholdColor,
  calculateLegendStats,
  applyTransformations,
  normalizeTimezone,
  zonedParts,
  zonedWallClockToDate,
  formatTimestamp,
  isIsoInstant,
  isValidAbsoluteRange,
  formatWallClock,
  parseWallClockToDate,
  formatTimeRangeLabel
} from './dashboard.js';
import type {
  DashboardVariable,
  DashboardWidgetOutput,
  GlobalTimeRange
} from '@shared/types/query.types.js';

describe('dashboard.ts utilities', () => {
  describe('resolveTimeRange', () => {
    // The test and the code read the clock one after the other, which a busy computer can hold up.
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date('2026-07-06T10:07:00Z') });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should resolve standard quick ranges correctly', () => {
      const now = new Date();

      const { from: f5m, to: t5m } = resolveTimeRange('5m');
      expect(t5m.getTime()).toBeLessThanOrEqual(now.getTime() + 100);
      expect(f5m.getTime()).toBeLessThanOrEqual(t5m.getTime());
      // Difference should be around 5 minutes (300,000 ms)
      expect(t5m.getTime() - f5m.getTime()).toBeCloseTo(5 * 60 * 1000, -2);

      const { from: f1h, to: t1h } = resolveTimeRange('1h');
      expect(t1h.getTime() - f1h.getTime()).toBeCloseTo(60 * 60 * 1000, -2);

      const { from: f30d, to: t30d } = resolveTimeRange('30d');
      expect(t30d.getTime() - f30d.getTime()).toBeCloseTo(30 * 24 * 60 * 60 * 1000, -3);
    });

    it('should resolve relative now-X ranges', () => {
      const { from: fNowM, to: tNowM } = resolveTimeRange('now-15m');
      expect(tNowM.getTime() - fNowM.getTime()).toBeCloseTo(15 * 60 * 1000, -2);

      const { from: fNowH, to: tNowH } = resolveTimeRange('now-6h');
      expect(tNowH.getTime() - fNowH.getTime()).toBeCloseTo(6 * 3600 * 1000, -2);

      const { from: fNowD, to: tNowD } = resolveTimeRange('now-7d');
      expect(tNowD.getTime() - fNowD.getTime()).toBeCloseTo(7 * 86400 * 1000, -3);
    });

    it('should resolve "so far" ranges', () => {
      const { from, to } = resolveTimeRange('today');
      expect(from.getHours()).toBe(0);
      expect(from.getMinutes()).toBe(0);
      expect(from.getSeconds()).toBe(0);
      expect(from.getMilliseconds()).toBe(0);
      expect(to.getTime()).toBeGreaterThan(from.getTime());
    });

    it('should resolve previous periods', () => {
      const { from: fYest, to: tYest } = resolveTimeRange('yesterday');
      expect(fYest.getHours()).toBe(0);
      expect(fYest.getMinutes()).toBe(0);
      expect(fYest.getSeconds()).toBe(0);
      expect(tYest.getHours()).toBe(23);
      expect(tYest.getMinutes()).toBe(59);
      expect(tYest.getSeconds()).toBe(59);
      expect(tYest.getMilliseconds()).toBe(999);
      expect(tYest.getTime() - fYest.getTime()).toBeCloseTo(24 * 3600 * 1000 - 1, -2);
    });

    describe('month end clamping and elapsed time', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('should clamp Mar 31 now-1M to Feb 28', () => {
        vi.setSystemTime(new Date(2026, 2, 31, 12, 0, 0));
        const { from } = resolveTimeRange('now-1M');
        expect(from.getFullYear()).toBe(2026);
        expect(from.getMonth()).toBe(1);
        expect(from.getDate()).toBe(28);
        expect(from.getHours()).toBe(12);
      });

      it('should clamp 1y on Feb 29 leap year to Feb 28', () => {
        vi.setSystemTime(new Date(2024, 1, 29, 15, 30, 0));
        const { from } = resolveTimeRange('1y');
        expect(from.getFullYear()).toBe(2023);
        expect(from.getMonth()).toBe(1);
        expect(from.getDate()).toBe(28);
        expect(from.getHours()).toBe(15);
        expect(from.getMinutes()).toBe(30);
      });

      it('should produce exactly 3600000 ms elapsed range for 1h and now-1h across a DST jump', () => {
        // Pin a DST zone: in UTC the old wall-clock arithmetic would pass too. The US clocks
        // jump 02:00 -> 03:00 on 2026-03-08 (07:00 UTC), so "now" 03:30 EDT minus 1 h of wall
        // clock lands on a time that does not exist.
        const previousTz = process.env.TZ;
        process.env.TZ = 'America/New_York';
        try {
          const now = new Date('2026-03-08T07:30:00Z');
          const wallClock = new Date(now.getTime());
          wallClock.setHours(wallClock.getHours() - 1);
          // Guard: proves this environment really applied the zone (the old method is off by 1 h).
          expect(now.getTime() - wallClock.getTime()).not.toBe(3_600_000);

          vi.setSystemTime(now);
          const { from: from1h, to: to1h } = resolveTimeRange('1h');
          expect(to1h.getTime() - from1h.getTime()).toBe(3_600_000);

          const { from: fromNow1h, to: toNow1h } = resolveTimeRange('now-1h');
          expect(toNow1h.getTime() - fromNow1h.getTime()).toBe(3_600_000);
        } finally {
          if (previousTz === undefined) delete process.env.TZ;
          else process.env.TZ = previousTz;
        }
      });
    });
  });

  describe('replaceTimeVariables', () => {
    it('should replace time macros with formatted timestamp string literals', () => {
      const fromDate = new Date(2026, 6, 6, 10, 15, 30); // July 6, 2026, 10:15:30
      const toDate = new Date(2026, 6, 6, 11, 15, 30); // July 6, 2026, 11:15:30

      const sql = 'SELECT * FROM metrics WHERE timestamp BETWEEN $__timeFrom() AND $__timeTo()';
      const replaced = replaceTimeVariables(sql, fromDate, toDate);
      expect(replaced).toBe(
        "SELECT * FROM metrics WHERE timestamp BETWEEN '2026-07-06 10:15:30' AND '2026-07-06 11:15:30'"
      );
    });
  });

  describe('parseIntervalToSeconds', () => {
    it('should parse numeric seconds', () => {
      expect(parseIntervalToSeconds('45')).toBe(45);
    });

    it('should parse interval abbreviations', () => {
      expect(parseIntervalToSeconds('30s')).toBe(30);
      expect(parseIntervalToSeconds('5m')).toBe(300);
      expect(parseIntervalToSeconds('3h')).toBe(10800);
      expect(parseIntervalToSeconds('2d')).toBe(172800);
    });

    it('should fallback to 3600 for invalid formats', () => {
      expect(parseIntervalToSeconds('invalid')).toBe(3600);
    });
  });

  describe('expandVariables', () => {
    it('should replace global $__from and $__to with epoch millisecond numbers', () => {
      const fromDate = new Date(1780000000000);
      const toDate = new Date(1780000050000);
      const sql = 'SELECT * FROM data WHERE time >= $__from AND time <= $__to';
      const expanded = expandVariables(sql, [], fromDate, toDate);
      expect(expanded).toBe(
        'SELECT * FROM data WHERE time >= 1780000000000 AND time <= 1780000050000'
      );
    });

    it('should replace custom template variables', () => {
      const variables: DashboardVariable[] = [
        { name: 'group_by', options: ['day', 'hour'], value: 'day' },
        { name: 'status', options: ['active', 'inactive'], value: 'active' }
      ];
      const sql =
        "SELECT COUNT(*), $group_by FROM users WHERE status = '$status' GROUP BY $group_by";
      const expanded = expandVariables(sql, variables, new Date(), new Date());
      expect(expanded).toBe("SELECT COUNT(*), day FROM users WHERE status = 'active' GROUP BY day");
    });

    it('should handle multi-select variables with ${var:sqlquote} and ${var:csv} specifiers', () => {
      const variables: DashboardVariable[] = [
        {
          name: 'status',
          options: ['active', 'pending', 'deleted'],
          value: ['active', 'pending'],
          multi: true
        },
        { name: 'env', options: ['prod', 'staging'], value: ['prod', 'staging'], multi: true }
      ];
      const sql =
        'SELECT * FROM users WHERE status IN (${status:sqlquote}) AND env IN (${env:csv})';
      const expanded = expandVariables(sql, variables, new Date(), new Date());
      expect(expanded).toBe(
        "SELECT * FROM users WHERE status IN ('active', 'pending') AND env IN (prod,staging)"
      );
    });

    it("should escape single-value quotes so O'Brien becomes O''Brien and query stays valid", () => {
      const variables: DashboardVariable[] = [
        { name: 'name', options: ["O'Brien"], value: "O'Brien" }
      ];
      const sql = "SELECT * FROM users WHERE name = '$name'";
      const expanded = expandVariables(sql, variables, new Date(), new Date());
      expect(expanded).toBe("SELECT * FROM users WHERE name = 'O''Brien'");
    });

    it('should escape backslashes for MySQL dialect while leaving them alone in PostgreSQL', () => {
      const variables: DashboardVariable[] = [{ name: 'val', options: ["a\\'b"], value: "a\\'b" }];
      const sql = "SELECT '$val'";
      const expandedMySql = expandVariables(sql, variables, new Date(), new Date(), 'mysql');
      expect(expandedMySql).toBe("SELECT 'a\\\\''b'");

      const expandedPg = expandVariables(sql, variables, new Date(), new Date(), 'postgresql');
      expect(expandedPg).toBe("SELECT 'a\\''b'");
    });

    it('should leave raw format untouched without escaping', () => {
      const variables: DashboardVariable[] = [{ name: 'val', options: ["a\\'b"], value: "a\\'b" }];
      const sql = "SELECT '${val:raw}'";
      const expandedRaw = expandVariables(sql, variables, new Date(), new Date(), 'mysql');
      expect(expandedRaw).toBe("SELECT 'a\\'b'");
    });

    it('should escape each element in sqlquote and multi-select variables', () => {
      const variables: DashboardVariable[] = [
        { name: 'items', options: ["O'Brien", "a\\'b"], value: ["O'Brien", "a\\'b"], multi: true }
      ];
      const sqlquoteSql = 'SELECT * FROM t WHERE col IN (${items:sqlquote})';
      const expandedSqlquote = expandVariables(
        sqlquoteSql,
        variables,
        new Date(),
        new Date(),
        'mysql'
      );
      expect(expandedSqlquote).toBe("SELECT * FROM t WHERE col IN ('O''Brien', 'a\\\\''b')");

      const multiSql = 'SELECT * FROM t WHERE col IN ($items)';
      const expandedMulti = expandVariables(multiSql, variables, new Date(), new Date(), 'mysql');
      expect(expandedMulti).toBe("SELECT * FROM t WHERE col IN ('O''Brien', 'a\\\\''b')");
    });

    it('should not re-expand a value that contains other variables or macros in expandVariables', () => {
      const variables: DashboardVariable[] = [
        {
          name: 'payload',
          options: ['$other', '${other}', '$__from', '$__timeFrom()'],
          value: '$other ${other} $__from $__timeFrom()'
        },
        { name: 'other', options: ['REPLACED'], value: 'REPLACED' }
      ];
      const fromDate = new Date(1700000000000);
      const toDate = new Date(1700003600000);
      const sql = "SELECT '$payload'";
      const expanded = expandVariables(sql, variables, fromDate, toDate);
      expect(expanded).toBe("SELECT '$other ${other} $__from $__timeFrom()'");
    });

    it('should not clobber prefix variables: $a / $a_b and ${id} / ${id2}', () => {
      const variables: DashboardVariable[] = [
        { name: 'a', options: ['1'], value: '1' },
        { name: 'a_b', options: ['2'], value: '2' },
        { name: 'id', options: ['A'], value: 'A' },
        { name: 'id2', options: ['B'], value: 'B' }
      ];
      const sql = 'SELECT $a, $a_b, ${id}, ${id2}';
      const expanded = expandVariables(sql, variables, new Date(), new Date());
      expect(expanded).toBe('SELECT 1, 2, A, B');
    });
  });

  describe('expandTimeGroupMacro', () => {
    it('should translate $__timeGroup for MySQL dialect', () => {
      const sql = 'SELECT $__timeGroup(created_at, 1h), COUNT(*) FROM users GROUP BY 1';
      const expanded = expandTimeGroupMacro(sql, 'mysql');
      expect(expanded).toBe(
        'SELECT FROM_UNIXTIME(UNIX_TIMESTAMP(created_at) DIV 3600 * 3600), COUNT(*) FROM users GROUP BY 1'
      );
    });

    it('should translate $__timeGroup for PostgreSQL dialect', () => {
      const sql = 'SELECT $__timeGroup(created_at, 15m), COUNT(*) FROM users GROUP BY 1';
      const expanded = expandTimeGroupMacro(sql, 'postgresql');
      expect(expanded).toBe(
        'SELECT to_timestamp(floor(extract(epoch from created_at) / 900) * 900), COUNT(*) FROM users GROUP BY 1'
      );
    });

    it('should not let a trailing fill argument swallow the interval (3-arg form)', () => {
      const sql = 'SELECT $__timeGroup(created_at,5m,0) AS t FROM users GROUP BY 1';
      const expanded = expandTimeGroupMacro(sql, 'mysql');
      // Must resolve to 300s (5 minutes), not fall back to the 3600s default that
      // results if the ",0" fill arg is swallowed into the interval capture.
      expect(expanded).toBe(
        'SELECT FROM_UNIXTIME(UNIX_TIMESTAMP(created_at) DIV 300 * 300) AS t FROM users GROUP BY 1'
      );
    });

    it('should handle a quoted interval alongside a fill argument', () => {
      const sql = "SELECT $__timeGroup(created_at, '1h', 0) AS t FROM users GROUP BY 1";
      const expanded = expandTimeGroupMacro(sql, 'postgresql');
      expect(expanded).toBe(
        'SELECT to_timestamp(floor(extract(epoch from created_at) / 3600) * 3600) AS t FROM users GROUP BY 1'
      );
    });
  });

  describe('expandQuery', () => {
    it('should combine variable replacement, time variables, and dialect grouping', () => {
      const fromDate = new Date(2026, 6, 6, 10, 0, 0);
      const toDate = new Date(2026, 6, 6, 11, 0, 0);
      const variables: DashboardVariable[] = [
        { name: 'host', options: ['web-01', 'web-02'], value: 'web-01' }
      ];
      const sql = `
        SELECT $__timeGroup(time, 5m) AS t, COUNT(*)
        FROM logs
        WHERE host = '$host'
          AND time BETWEEN $__timeFrom() AND $__timeTo()
        GROUP BY 1
      `;
      const compiled = expandQuery(sql, variables, fromDate, toDate, 'postgresql');
      expect(compiled).toContain("host = 'web-01'");
      expect(compiled).toContain("time BETWEEN '2026-07-06 10:00:00' AND '2026-07-06 11:00:00'");
      expect(compiled).toContain('to_timestamp(floor(extract(epoch from time) / 300) * 300)');
    });

    it('should compile a CTE query with a custom group-by variable and 3-arg $__timeGroup', () => {
      const fromDate = new Date(2026, 6, 6, 10, 0, 0);
      const toDate = new Date(2026, 6, 6, 11, 0, 0);
      const variables: DashboardVariable[] = [
        { name: 'my_group_by', options: ['1m', '5m', '1h', '1d'], value: '5m' }
      ];
      const sql = `
        WITH customer_order AS (
          SELECT custorder.orderdate, orderid
          FROM custorder
          WHERE custorder.orderdate BETWEEN $__timeFrom() + INTERVAL 7 HOUR
            AND $__timeTo() + INTERVAL 7 HOUR
        )
        SELECT
          customer_order.orderdate AS time,
          SUM(custorderitem.full_price) AS total
        FROM customer_order
        INNER JOIN custorderitem ON custorderitem.orderid = customer_order.orderid
        GROUP BY $__timeGroup(time,$my_group_by,0)
      `;
      const compiled = expandQuery(sql, variables, fromDate, toDate, 'mysql');

      // No leftover unresolved macro/variable tokens.
      expect(compiled).not.toMatch(/\$__|\$my_group_by/);
      // CTE structure untouched.
      expect(compiled).toContain('WITH customer_order AS');
      // Time bounds substituted with the arithmetic left intact.
      expect(compiled).toContain("BETWEEN '2026-07-06 10:00:00' + INTERVAL 7 HOUR");
      expect(compiled).toContain("AND '2026-07-06 11:00:00' + INTERVAL 7 HOUR");
      // Grouped by the variable's actual value (5m = 300s), not the 1h fallback.
      expect(compiled).toContain('FROM_UNIXTIME(UNIX_TIMESTAMP(time) DIV 300 * 300)');
    });

    it('should not re-expand variable values containing $other, ${other}, $__from, or $__timeFrom()', () => {
      const variables: DashboardVariable[] = [
        {
          name: 'payload',
          options: ['$other', '${other}', '$__from', '$__timeFrom()'],
          value: '$other ${other} $__from $__timeFrom()'
        },
        { name: 'other', options: ['INJECTED'], value: 'INJECTED' }
      ];
      const fromDate = new Date(1700000000000);
      const toDate = new Date(1700003600000);
      const sql = "SELECT '$payload'";
      const compiled = expandQuery(sql, variables, fromDate, toDate, 'postgresql');
      expect(compiled).toBe("SELECT '$other ${other} $__from $__timeFrom()'");
    });
  });

  describe('expandQuery for MongoDB', () => {
    const from = new Date('2026-12-26T14:42:10.000Z');
    const to = new Date('2026-12-26T15:42:10.000Z');
    const compile = (query: string) =>
      expandQuery(query, [], from, to, 'mongodb', 'Asia/Phnom_Penh');

    it('writes moments, not local times in quotes', () => {
      expect(compile('db.sales.find({ at: { $gte: $__timeFrom(), $lt: ${__timeTo()} } })')).toBe(
        'db.sales.find({ at: { $gte: ISODate("2026-12-26T14:42:10.000Z"), $lt: ISODate("2026-12-26T15:42:10.000Z") } })'
      );
    });

    it('writes the time filter as a field of the filter', () => {
      const range =
        '{ $gte: ISODate("2026-12-26T14:42:10.000Z"), $lte: ISODate("2026-12-26T15:42:10.000Z") }';
      expect(compile('db.sales.find({ $__timeFilter(at) })')).toBe(
        `db.sales.find({ at: ${range} })`
      );
      expect(compile('db.sales.find({ $__timeFilter(meta.at) })')).toBe(
        `db.sales.find({ "meta.at": ${range} })`
      );
    });
  });

  describe('detectWidgetType', () => {
    it('should default to table if output is empty/null', () => {
      expect(detectWidgetType(null)).toBe('table');
      expect(detectWidgetType({ rows: [], fields: [], executionTimeMs: 0 })).toBe('table');
    });

    it('should detect stat widget for 1x1 result', () => {
      const output: DashboardWidgetOutput = {
        rows: [{ count: 42 }],
        fields: [{ name: 'count', type: 'integer', nullable: true }],
        executionTimeMs: 10
      };
      expect(detectWidgetType(output)).toBe('stat');
    });

    it('should detect logs widget if message and time columns exist', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { timestamp: '2026-07-06T10:00:00Z', message: 'Ready' },
          { timestamp: '2026-07-06T10:01:00Z', message: 'Fatal' }
        ],
        fields: [
          { name: 'timestamp', type: 'datetime', nullable: true },
          { name: 'message', type: 'string', nullable: true }
        ],
        executionTimeMs: 12
      };
      expect(detectWidgetType(output)).toBe('logs');
    });

    it('should detect timeseries if temporal and numeric columns exist', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { date: '2026-07-06T10:00:00Z', cpu: 45.2 },
          { date: '2026-07-06T10:01:00Z', cpu: 52.8 }
        ],
        fields: [
          { name: 'date', type: 'datetime', nullable: true },
          { name: 'cpu', type: 'float', nullable: true }
        ],
        executionTimeMs: 15
      };
      expect(detectWidgetType(output)).toBe('timeseries');
    });

    it('should detect statetimeline if temporal and categorical columns exist', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { date: '2026-07-06T10:00:00Z', state: 'active' },
          { date: '2026-07-06T10:01:00Z', state: 'idle' }
        ],
        fields: [
          { name: 'date', type: 'datetime', nullable: true },
          { name: 'state', type: 'string', nullable: true }
        ],
        executionTimeMs: 15
      };
      expect(detectWidgetType(output)).toBe('statetimeline');
    });

    it.each([
      [3, 'pie'],
      [8, 'bar']
    ])('draws the counts of a search for %i months as a %s chart', (count, chart) => {
      const months = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November'];
      const output: DashboardWidgetOutput = {
        rows: months.slice(0, count).map((month, i) => ({
          aggregation: 'per_month',
          key_as_string: `${month} 2026`,
          key: 1775001600000 + i * 2592000000,
          doc_count: i + 3
        })),
        fields: [
          { name: 'aggregation', type: 'text', nullable: true },
          { name: 'key_as_string', type: 'text', nullable: true },
          { name: 'key', type: 'integer', nullable: true },
          { name: 'doc_count', type: 'integer', nullable: true }
        ],
        executionTimeMs: 20
      };
      expect(detectWidgetType(output)).toBe(chart);
    });

    it('should detect pie chart if low-cardinality categorical aggregates exist', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { device: 'desktop', count: 120 },
          { device: 'mobile', count: 85 },
          { device: 'tablet', count: 12 }
        ],
        fields: [
          { name: 'device', type: 'string', nullable: true },
          { name: 'count', type: 'integer', nullable: true }
        ],
        executionTimeMs: 20
      };
      expect(detectWidgetType(output)).toBe('pie');
    });

    it('compares several numbers of named rows with bars: a scatter chart has no place for names', () => {
      const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July'];
      const output: DashboardWidgetOutput = {
        rows: months.map((month, i) => ({ month, iced: 40 + i * 30, hot: 430 - i * 30 })),
        fields: [
          { name: 'month', type: 'VARCHAR', nullable: true },
          { name: 'iced', type: 'BIGINT', nullable: true },
          { name: 'hot', type: 'BIGINT', nullable: true }
        ],
        executionTimeMs: 20
      };
      expect(detectWidgetType(output)).toBe('bar');
    });

    it('keeps a scatter chart when the names are not the first column, which is the one along the bottom', () => {
      const output: DashboardWidgetOutput = {
        rows: Array.from({ length: 8 }, (_, i) => ({
          weight: 50 + i,
          height: 160 + i,
          who: `p${i}`
        })),
        fields: [
          { name: 'weight', type: 'DOUBLE', nullable: true },
          { name: 'height', type: 'DOUBLE', nullable: true },
          { name: 'who', type: 'VARCHAR', nullable: true }
        ],
        executionTimeMs: 20
      };
      expect(detectWidgetType(output)).toBe('xy');
    });

    it('draws numbers without names as a scatter chart', () => {
      const output: DashboardWidgetOutput = {
        rows: Array.from({ length: 8 }, (_, i) => ({ weight: 50 + i, height: 160 + i })),
        fields: [
          { name: 'weight', type: 'DOUBLE', nullable: true },
          { name: 'height', type: 'DOUBLE', nullable: true }
        ],
        executionTimeMs: 20
      };
      expect(detectWidgetType(output)).toBe('xy');
    });

    it('should detect bar chart if high-cardinality categorical aggregates exist', () => {
      const output: DashboardWidgetOutput = {
        rows: Array.from({ length: 15 }, (_, i) => ({
          country: `country-${i}`,
          sales: 100 + i * 5
        })),
        fields: [
          { name: 'country', type: 'string', nullable: true },
          { name: 'sales', type: 'integer', nullable: true }
        ],
        executionTimeMs: 30
      };
      expect(detectWidgetType(output)).toBe('bar');
    });
  });

  describe('formatValue / formatUnitValue', () => {
    it('should format currencies correctly', () => {
      expect(formatValue(1500, 'usd', 2)).toBe('$1,500.00');
      expect(formatValue(250.5, 'eur', 2)).toBe('€250.50');
      expect(formatValue(100, '$', 0)).toBe('$100');
    });

    it('should format percentages correctly', () => {
      expect(formatValue(85.456, 'percent', 1)).toBe('85.5%');
      expect(formatValue(50, '%', 0)).toBe('50%');
    });

    it('should format bytes and durations correctly', () => {
      expect(formatValue(1048576, 'bytes', 1)).toBe('1.0 MB');
      expect(formatValue(500, 'ms', 0)).toBe('500 ms');
      expect(formatValue(120, 's', 0)).toBe('2 min');
    });

    it('should format short numbers correctly', () => {
      expect(formatValue(1500000, 'short', 1)).toBe('1.5M');
      expect(formatValue(2500, 'short', 1)).toBe('2.5K');
    });
  });

  describe('getThresholdColor', () => {
    it('should evaluate absolute threshold steps correctly', () => {
      const thresholds = {
        mode: 'absolute' as const,
        steps: [
          { value: null, color: 'green' },
          { value: 50, color: 'yellow' },
          { value: 80, color: 'red' }
        ]
      };
      expect(getThresholdColor(20, thresholds, 100)).toBe('green');
      expect(getThresholdColor(55, thresholds, 100)).toBe('yellow');
      expect(getThresholdColor(95, thresholds, 100)).toBe('red');
    });

    it('should evaluate percentage threshold steps correctly', () => {
      const thresholds = {
        mode: 'percentage' as const,
        steps: [
          { value: null, color: 'green' },
          { value: 75, color: 'red' }
        ]
      };
      expect(getThresholdColor(50, thresholds, 200)).toBe('green'); // 50 / 200 = 25% < 75%
      expect(getThresholdColor(160, thresholds, 200)).toBe('red'); // 160 / 200 = 80% >= 75%
    });
  });

  describe('calculateLegendStats', () => {
    it('should calculate avg, min, max, sum, last, and count', () => {
      const rows = [{ val: 10 }, { val: 20 }, { val: 30 }, { val: 40 }];
      const stats = calculateLegendStats(rows, 'val');
      expect(stats.min).toBe(10);
      expect(stats.max).toBe(40);
      expect(stats.sum).toBe(100);
      expect(stats.avg).toBe(25);
      expect(stats.last).toBe(40);
      expect(stats.count).toBe(4);
    });
  });

  describe('applyTransformations groupByAggregate', () => {
    it('should count non-null and non-undefined values on text columns', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { dept: 'eng', status: 'active' },
          { dept: 'eng', status: 'pending' },
          { dept: 'eng', status: null },
          { dept: 'eng', status: undefined },
          { dept: 'sales', status: 'active' }
        ],
        fields: [
          { name: 'dept', type: 'string', nullable: true },
          { name: 'status', type: 'string', nullable: true }
        ],
        executionTimeMs: 10
      };

      const result = applyTransformations(output, [
        {
          id: 'groupByAggregate',
          options: {
            groupByColumns: ['dept'],
            aggregateColumn: 'status',
            aggregateFunction: 'count'
          }
        }
      ]);

      expect(result?.rows).toEqual([
        { dept: 'eng', status_count: 2 },
        { dept: 'sales', status_count: 1 }
      ]);
    });

    it('should handle min/max over 200,000 rows without throwing RangeError', () => {
      const largeRows = Array.from({ length: 200_000 }, (_, i) => ({
        group: 'all',
        val: i + 1
      }));
      const largeOutput: DashboardWidgetOutput = {
        rows: largeRows,
        fields: [
          { name: 'group', type: 'string', nullable: true },
          { name: 'val', type: 'number', nullable: true }
        ],
        executionTimeMs: 50
      };

      const minResult = applyTransformations(largeOutput, [
        {
          id: 'groupByAggregate',
          options: {
            groupByColumns: ['group'],
            aggregateColumn: 'val',
            aggregateFunction: 'min'
          }
        }
      ]);
      expect(minResult?.rows[0]?.val_min).toBe(1);

      const maxResult = applyTransformations(largeOutput, [
        {
          id: 'groupByAggregate',
          options: {
            groupByColumns: ['group'],
            aggregateColumn: 'val',
            aggregateFunction: 'max'
          }
        }
      ]);
      expect(maxResult?.rows[0]?.val_max).toBe(200_000);
    });

    it('should preserve existing numeric behaviour for sum and avg', () => {
      const output: DashboardWidgetOutput = {
        rows: [
          { dept: 'eng', score: 10 },
          { dept: 'eng', score: 20 },
          { dept: 'eng', score: 'invalid' }
        ],
        fields: [
          { name: 'dept', type: 'string', nullable: true },
          { name: 'score', type: 'number', nullable: true }
        ],
        executionTimeMs: 5
      };

      const sumResult = applyTransformations(output, [
        {
          id: 'groupByAggregate',
          options: {
            groupByColumns: ['dept'],
            aggregateColumn: 'score',
            aggregateFunction: 'sum'
          }
        }
      ]);
      expect(sumResult?.rows[0]?.score_sum).toBe(30);

      const avgResult = applyTransformations(output, [
        {
          id: 'groupByAggregate',
          options: {
            groupByColumns: ['dept'],
            aggregateColumn: 'score',
            aggregateFunction: 'avg'
          }
        }
      ]);
      expect(avgResult?.rows[0]?.score_avg).toBe(15);
    });
  });

  describe('normalizeTimezone', () => {
    it('should return undefined for undefined, empty string, local, or invalid zones', () => {
      expect(normalizeTimezone(undefined)).toBeUndefined();
      expect(normalizeTimezone('')).toBeUndefined();
      expect(normalizeTimezone('local')).toBeUndefined();
      expect(normalizeTimezone('Not/AZone')).toBeUndefined();
    });

    it('should return the zone id for valid zones', () => {
      expect(normalizeTimezone('UTC')).toBe('UTC');
      expect(normalizeTimezone('Asia/Tokyo')).toBe('Asia/Tokyo');
      expect(normalizeTimezone('America/New_York')).toBe('America/New_York');
    });
  });

  describe('timezone-aware time ranges', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should resolve "today" in UTC, Asia/Tokyo, and America/New_York with machine pinned to America/New_York', () => {
      const previousTz = process.env.TZ;
      process.env.TZ = 'America/New_York';
      try {
        const now = new Date('2026-03-31T16:30:00Z');
        vi.setSystemTime(now);

        const utcRange = resolveTimeRange('today', 'UTC');
        expect(utcRange.from.toISOString()).toBe('2026-03-31T00:00:00.000Z');
        expect(utcRange.to.toISOString()).toBe('2026-03-31T16:30:00.000Z');

        const tokyoRange = resolveTimeRange('today', 'Asia/Tokyo');
        // In Tokyo (UTC+9), 2026-03-31 16:30Z is 2026-04-01 01:30 JST.
        // Start of "today" in Tokyo is 2026-04-01 00:00:00 JST, which is 2026-03-31 15:00:00Z.
        expect(tokyoRange.from.toISOString()).toBe('2026-03-31T15:00:00.000Z');
        expect(tokyoRange.to.toISOString()).toBe('2026-03-31T16:30:00.000Z');

        const nyRange = resolveTimeRange('today', 'America/New_York');
        // In NY (EDT, UTC-4), 2026-03-31 16:30Z is 2026-03-31 12:30 EDT.
        // Start of "today" in NY is 2026-03-31 00:00:00 EDT, which is 2026-03-31 04:00:00Z.
        expect(nyRange.from.toISOString()).toBe('2026-03-31T04:00:00.000Z');
        expect(nyRange.to.toISOString()).toBe('2026-03-31T16:30:00.000Z');
      } finally {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
      }
    });

    it('should start thisWeek on Monday in the zone even when machine and zone dates are on different days', () => {
      const previousTz = process.env.TZ;
      process.env.TZ = 'America/New_York';
      try {
        // At 2026-03-29T21:00:00Z:
        // In America/New_York (EDT, UTC-4): 2026-03-29 17:00 (Sunday, day 29)
        // In UTC: 2026-03-29 21:00 (Sunday, day 29)
        // In Asia/Tokyo (JST, UTC+9): 2026-03-30 06:00 (Monday, day 30!)
        const now = new Date('2026-03-29T21:00:00Z');
        vi.setSystemTime(now);

        const tokyoRange = resolveTimeRange('thisWeek', 'Asia/Tokyo');
        // Tokyo's thisWeek starts on Monday 2026-03-30 00:00:00 JST = 2026-03-29 15:00:00Z
        expect(tokyoRange.from.toISOString()).toBe('2026-03-29T15:00:00.000Z');
        expect(tokyoRange.to.toISOString()).toBe('2026-03-29T21:00:00.000Z');

        const utcRange = resolveTimeRange('thisWeek', 'UTC');
        // UTC's thisWeek starts on Monday 2026-03-23 00:00:00Z
        expect(utcRange.from.toISOString()).toBe('2026-03-23T00:00:00.000Z');
        expect(utcRange.to.toISOString()).toBe('2026-03-29T21:00:00.000Z');
      } finally {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
      }
    });

    it('should resolve previousMonth in UTC as Feb 1 00:00:00.000Z to Feb 28 23:59:59.999Z for now = Mar 15', () => {
      vi.setSystemTime(new Date('2026-03-15T10:00:00Z'));
      const { from, to } = resolveTimeRange('previousMonth', 'UTC');
      expect(from.toISOString()).toBe('2026-02-01T00:00:00.000Z');
      expect(to.toISOString()).toBe('2026-02-28T23:59:59.999Z');
    });

    it('should resolve now-1M on Mar 31 12:00 in UTC to Feb 28 12:00 in UTC', () => {
      vi.setSystemTime(new Date('2026-03-31T12:00:00Z'));
      const { from, to } = resolveTimeRange('now-1M', 'UTC');
      expect(from.toISOString()).toBe('2026-02-28T12:00:00.000Z');
      expect(to.toISOString()).toBe('2026-03-31T12:00:00.000Z');
    });

    it('should handle DST gap and DST overlap in America/New_York with exact today and valid zonedWallClockToDate', () => {
      const tz = 'America/New_York';

      // 1. Spring-forward gap (2026-03-08): clocks jump 02:00 -> 03:00 EST to EDT
      vi.setSystemTime(new Date('2026-03-08T15:00:00Z')); // 11:00 EDT
      const gapToday = resolveTimeRange('today', tz);
      // Midnight 2026-03-08 in America/New_York was EST (UTC-5), so 05:00:00Z
      expect(gapToday.from.toISOString()).toBe('2026-03-08T05:00:00.000Z');

      // zonedWallClockToDate for non-gap hours must match wall clock exactly
      for (const hour of [0, 1, 3, 4, 12, 23]) {
        const d = zonedWallClockToDate(
          { year: 2026, month: 3, day: 8, hour, minute: 30, second: 0 },
          tz
        );
        const parts = zonedParts(d, tz);
        expect(parts.hour).toBe(hour);
        expect(parts.minute).toBe(30);
      }

      // Inside gap: 02:30 does not exist. First valid instant after it is 03:00:00 EDT (07:00:00Z)
      const gapInstant = zonedWallClockToDate(
        { year: 2026, month: 3, day: 8, hour: 2, minute: 30, second: 0 },
        tz
      );
      expect(gapInstant.toISOString()).toBe('2026-03-08T07:00:00.000Z');
      expect(zonedParts(gapInstant, tz).hour).toBe(3);

      // 2. Fall-back overlap (2026-11-01): clocks repeat 01:00 -> 02:00 EDT to EST
      vi.setSystemTime(new Date('2026-11-01T15:00:00Z')); // 10:00 EST
      const overlapToday = resolveTimeRange('today', tz);
      // Midnight 2026-11-01 in America/New_York was EDT (UTC-4), so 04:00:00Z
      expect(overlapToday.from.toISOString()).toBe('2026-11-01T04:00:00.000Z');

      // Ambiguous 01:30 must pick the first occurrence (EDT, UTC-4 -> 05:30Z, not EST -> 06:30Z)
      const overlapInstant = zonedWallClockToDate(
        { year: 2026, month: 11, day: 1, hour: 1, minute: 30, second: 0 },
        tz
      );
      expect(overlapInstant.toISOString()).toBe('2026-11-01T05:30:00.000Z');
      expect(zonedParts(overlapInstant, tz).hour).toBe(1);
    });
  });

  describe('timezone-aware replaceTimeVariables and expandQuery', () => {
    it('should format timestamps in UTC and in Asia/Tokyo, and remain unchanged for local/undefined', () => {
      const fromDate = new Date('2026-03-31T16:30:00Z');
      const toDate = new Date('2026-03-31T18:45:00Z');

      const sql = 'SELECT * FROM metrics WHERE time BETWEEN $__timeFrom() AND $__timeTo()';

      const inUtc = replaceTimeVariables(sql, fromDate, toDate, 'UTC');
      expect(inUtc).toBe(
        "SELECT * FROM metrics WHERE time BETWEEN '2026-03-31 16:30:00' AND '2026-03-31 18:45:00'"
      );

      const inTokyo = replaceTimeVariables(sql, fromDate, toDate, 'Asia/Tokyo');
      // 16:30 UTC = 01:30 next day in Tokyo (+9)
      // 18:45 UTC = 03:45 next day in Tokyo (+9)
      expect(inTokyo).toBe(
        "SELECT * FROM metrics WHERE time BETWEEN '2026-04-01 01:30:00' AND '2026-04-01 03:45:00'"
      );

      const inLocal = replaceTimeVariables(sql, fromDate, toDate, 'local');
      const inUndefined = replaceTimeVariables(sql, fromDate, toDate);
      const inInvalid = replaceTimeVariables(sql, fromDate, toDate, 'Not/AZone');

      expect(inLocal).toBe(inUndefined);
      expect(inInvalid).toBe(inUndefined);
    });

    it('should format expandQuery with time zone in UTC and Asia/Tokyo', () => {
      const fromDate = new Date('2026-03-31T16:30:00Z');
      const toDate = new Date('2026-03-31T18:45:00Z');
      const sql = 'SELECT * FROM logs WHERE $__timeFilter(created_at)';

      const compiledUtc = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'UTC');
      expect(compiledUtc).toBe(
        "SELECT * FROM logs WHERE created_at BETWEEN '2026-03-31 16:30:00' AND '2026-03-31 18:45:00'"
      );

      const compiledTokyo = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'Asia/Tokyo');
      expect(compiledTokyo).toBe(
        "SELECT * FROM logs WHERE created_at BETWEEN '2026-04-01 01:30:00' AND '2026-04-01 03:45:00'"
      );

      const compiledLocal = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'local');
      const compiledUndefined = expandQuery(sql, [], fromDate, toDate, 'postgresql');
      const compiledInvalid = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'Invalid/Zone');

      expect(compiledLocal).toBe(compiledUndefined);
      expect(compiledInvalid).toBe(compiledUndefined);
    });

    it('should format timestamps with formatTimestamp helper', () => {
      const d = new Date('2026-03-31T16:30:45Z');
      expect(formatTimestamp(d, 'UTC')).toBe('2026-03-31 16:30:45');
      expect(formatTimestamp(d, 'Asia/Tokyo')).toBe('2026-04-01 01:30:45');
      expect(formatTimestamp(d, 'local')).toBe(formatTimestamp(d));
      expect(formatTimestamp(d, 'Invalid/Zone')).toBe(formatTimestamp(d));
    });
  });

  describe('dashboard time macros across a DST fall-back hour (issue #242)', () => {
    it('widens printed bounds to cover 01:15 and 01:45 for Last 1 hour across America/New_York fall-back', () => {
      // At 2026-11-01T06:30:00Z in America/New_York (01:30 EST, repeated hour).
      // Window is 05:30Z (01:30 EDT) to 06:30Z (01:30 EST).
      const tz = 'America/New_York';
      const from = new Date('2026-11-01T05:30:00Z');
      const to = new Date('2026-11-01T06:30:00Z');

      const sql = 'SELECT * FROM metrics WHERE ts BETWEEN $__timeFrom() AND $__timeTo()';
      const replaced = replaceTimeVariables(sql, from, to, tz);
      expect(replaced).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-11-01 01:00:00' AND '2026-11-01 02:00:00'"
      );

      // Verify that printed bounds cover both passes (01:15 and 01:45)
      const fromMatch = replaced.match(/BETWEEN '([^']+)' AND '([^']+)'/);
      expect(fromMatch).not.toBeNull();
      const [, fromStr, toStr] = fromMatch!;
      expect(fromStr <= '2026-11-01 01:15:00').toBe(true);
      expect(toStr >= '2026-11-01 01:15:00').toBe(true);
      expect(fromStr <= '2026-11-01 01:45:00').toBe(true);
      expect(toStr >= '2026-11-01 01:45:00').toBe(true);

      // Also check expandQuery with $__timeFilter
      const filterSql = 'SELECT * FROM logs WHERE $__timeFilter(created_at)';
      const expanded = expandQuery(filterSql, [], from, to, 'postgresql', tz);
      expect(expanded).toBe(
        "SELECT * FROM logs WHERE created_at BETWEEN '2026-11-01 01:00:00' AND '2026-11-01 02:00:00'"
      );
    });

    it('widens printed bounds for Last 3 hours to cover 01:45 (first pass)', () => {
      const tz = 'America/New_York';
      // From 03:30Z (23:30 EDT on 10-31) to 06:30Z (01:30 EST on 11-01)
      const from = new Date('2026-11-01T03:30:00Z');
      const to = new Date('2026-11-01T06:30:00Z');

      const sql = 'SELECT * FROM metrics WHERE ts BETWEEN $__timeFrom() AND $__timeTo()';
      const replaced = replaceTimeVariables(sql, from, to, tz);
      expect(replaced).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-10-31 23:30:00' AND '2026-11-01 02:00:00'"
      );

      const fromMatch = replaced.match(/BETWEEN '([^']+)' AND '([^']+)'/);
      expect(fromMatch).not.toBeNull();
      const [, fromStr, toStr] = fromMatch!;
      expect(fromStr <= '2026-11-01 01:45:00').toBe(true);
      expect(toStr >= '2026-11-01 01:45:00').toBe(true);
    });

    it('leaves bounds unchanged when window is entirely before or entirely after the transition', () => {
      const tz = 'America/New_York';
      const sql = 'SELECT * FROM metrics WHERE ts BETWEEN $__timeFrom() AND $__timeTo()';

      // Entirely before transition (EDT, UTC-4)
      const fromBefore = new Date('2026-11-01T04:00:00Z');
      const toBefore = new Date('2026-11-01T05:00:00Z');
      const replacedBefore = replaceTimeVariables(sql, fromBefore, toBefore, tz);
      expect(replacedBefore).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-11-01 00:00:00' AND '2026-11-01 01:00:00'"
      );

      // Entirely after transition (EST, UTC-5)
      const fromAfter = new Date('2026-11-01T07:00:00Z');
      const toAfter = new Date('2026-11-01T08:00:00Z');
      const replacedAfter = replaceTimeVariables(sql, fromAfter, toAfter, tz);
      expect(replacedAfter).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-11-01 02:00:00' AND '2026-11-01 03:00:00'"
      );
    });

    it('leaves bounds unchanged for non-DST zones (UTC, Asia/Tokyo)', () => {
      const sql = 'SELECT * FROM metrics WHERE ts BETWEEN $__timeFrom() AND $__timeTo()';
      const from = new Date('2026-11-01T05:30:00Z');
      const to = new Date('2026-11-01T06:30:00Z');

      const replacedUtc = replaceTimeVariables(sql, from, to, 'UTC');
      expect(replacedUtc).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-11-01 05:30:00' AND '2026-11-01 06:30:00'"
      );

      const replacedTokyo = replaceTimeVariables(sql, from, to, 'Asia/Tokyo');
      expect(replacedTokyo).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-11-01 14:30:00' AND '2026-11-01 15:30:00'"
      );
    });

    it('widens printed bounds across Europe/London 2026-10-25 fall-back', () => {
      const tz = 'Europe/London';
      // London falls back from 02:00 BST to 01:00 GMT on 2026-10-25 at 01:00 UTC.
      // From 00:30Z (01:30 BST) to 01:30Z (01:30 GMT)
      const from = new Date('2026-10-25T00:30:00Z');
      const to = new Date('2026-10-25T01:30:00Z');

      const sql = 'SELECT * FROM metrics WHERE ts BETWEEN $__timeFrom() AND $__timeTo()';
      const replaced = replaceTimeVariables(sql, from, to, tz);
      expect(replaced).toBe(
        "SELECT * FROM metrics WHERE ts BETWEEN '2026-10-25 01:00:00' AND '2026-10-25 02:00:00'"
      );

      const fromMatch = replaced.match(/BETWEEN '([^']+)' AND '([^']+)'/);
      expect(fromMatch).not.toBeNull();
      const [, fromStr, toStr] = fromMatch!;
      expect(fromStr <= '2026-10-25 01:15:00').toBe(true);
      expect(toStr >= '2026-10-25 01:15:00').toBe(true);
      expect(fromStr <= '2026-10-25 01:45:00').toBe(true);
      expect(toStr >= '2026-10-25 01:45:00').toBe(true);
    });
  });
  describe('expandVariables: the place of a variable decides how its value is written (DB-14)', () => {
    const expand = (
      sql: string,
      value: string | string[],
      dialect = 'postgresql',
      mode?: 'esql' | 'dsl'
    ) => {
      const variables = [{ name: 'v', options: [], value }];
      return expandVariables(sql, variables, new Date(0), new Date(1000), dialect, mode);
    };

    it('quotes what a column is compared with, one value of a list too', () => {
      expect(expand('a = $v', 'alpha')).toBe("a = 'alpha'");
      expect(expand('a IN ($v)', ['alpha'])).toBe("a IN ('alpha')");
      expect(expand('a IN (1, $v)', 'alpha')).toBe("a IN (1, 'alpha')");
      expect(expand('a LIKE $v', 'al%')).toBe("a LIKE 'al%'");
      expect(expand('a >= $v', '2026-12-30')).toBe("a >= '2026-12-30'");
      expect(expand('a = $v AND b = 1', '12.5')).toBe('a = 12.5 AND b = 1');
      expect(expand('zip = $v', '00123')).toBe("zip = '00123'");
    });

    it('leaves names and numbers bare elsewhere, and nothing else', () => {
      expect(expand('ORDER BY $v LIMIT 5', 't.created_at')).toBe('ORDER BY t.created_at LIMIT 5');
      expect(expand('LIMIT $v', '10')).toBe('LIMIT 10');
      expect(expand('LIMIT $v', '1; DROP TABLE x')).toBe("LIMIT '1; DROP TABLE x'");
      expect(expand('ORDER BY ${v:raw}', 'a DESC')).toBe('ORDER BY a DESC');
    });

    it('never lets a value end the string or name it stands in', () => {
      expect(expand('a = $v', "' OR 1=1 --")).toBe("a = ''' OR 1=1 --'");
      expect(expand("a = '$v'", "' OR 1=1 --")).toBe("a = ''' OR 1=1 --'");
      expect(expand('SELECT "$v"', 'a" FROM x --')).toBe('SELECT "a"" FROM x --"');
      expect(expand("a = E'$v'", "\\' OR 1=1 --")).toBe("a = E'\\\\'' OR 1=1 --'");
      expect(expand('a = "$v"', '\\" OR 1=1 #', 'mysql')).toBe('a = "\\\\"" OR 1=1 #"');
      expect(expand('SELECT 1 -- $v', '\nDROP TABLE x')).toBe('SELECT 1 -- ');
    });

    it('is not misled by a quote in a comment', () => {
      expect(expand("-- don't\nSELECT 1 WHERE a = $v", 'alpha')).toBe(
        "-- don't\nSELECT 1 WHERE a = 'alpha'"
      );
    });

    it('writes JSON strings in ES|QL, Query DSL and MongoDB', () => {
      const es = 'elasticsearch';
      expect(expand('FROM $v | LIMIT 1', 'logs-*', es, 'esql')).toBe('FROM "logs-*" | LIMIT 1');
      expect(expand('WHERE host == $v', 'a"b', es, 'esql')).toBe('WHERE host == "a\\"b"');
      expect(expand('GET $v/_search\n{"term":{"a":$v}}', 'logs', es, 'dsl')).toBe(
        'GET logs/_search\n{"term":{"a":"logs"}}'
      );
      expect(expand('db.$v.find({ a: $v })', 'users', 'mongodb')).toBe(
        'db.users.find({ a: "users" })'
      );
      expect(expand("db.c.find({ a: '$v' })", "x', $where: '1", 'mongodb')).toBe(
        "db.c.find({ a: 'x\\', $where: \\'1' })"
      );
    });
  });

  describe('expandVariables: only a bare $name is a variable', () => {
    const vars: DashboardVariable[] = [{ name: 'session', options: [], value: 'x' }];
    const from = new Date(0);
    const to = new Date(1000);

    it('leaves identifiers that contain a dollar sign alone', () => {
      expect(expandVariables('SELECT * FROM v$session', vars, from, to)).toBe(
        'SELECT * FROM v$session'
      );
      expect(expandVariables('SELECT $session', vars, from, to)).toBe('SELECT x');
      expect(expandVariables('SELECT * FROM t WHERE a = $session AND b = 1', vars, from, to)).toBe(
        "SELECT * FROM t WHERE a = 'x' AND b = 1"
      );
    });

    it('leaves dollar-quote tags alone', () => {
      const body: DashboardVariable[] = [{ name: 'body', options: [], value: 'x' }];
      expect(expandVariables('SELECT $body$ text $body$', body, from, to)).toBe(
        'SELECT $body$ text $body$'
      );
    });
  });

  describe('absolute time ranges', () => {
    describe('isIsoInstant', () => {
      it('validates ISO 8601 UTC instants', () => {
        expect(isIsoInstant('2025-01-01T00:00:00.000Z')).toBe(true);
        expect(isIsoInstant('2025-01-01T00:00:00Z')).toBe(true);
        expect(isIsoInstant('2025-12-31T23:59:59.999Z')).toBe(true);
        expect(isIsoInstant('2025-01-01')).toBe(false);
        expect(isIsoInstant('now-1h')).toBe(false);
        expect(isIsoInstant('invalid')).toBe(false);
        expect(isIsoInstant(null)).toBe(false);
        expect(isIsoInstant(undefined)).toBe(false);
        expect(isIsoInstant(12345678)).toBe(false);
      });
    });

    describe('isValidAbsoluteRange', () => {
      it('accepts strictly valid ISO range with from < to', () => {
        expect(isValidAbsoluteRange('2025-01-01T00:00:00.000Z/2025-01-02T00:00:00.000Z')).toBe(
          true
        );
        expect(isValidAbsoluteRange('2025-01-01T00:00:00Z/2025-01-01T01:00:00Z')).toBe(true);
      });

      it('rejects inverted bounds (from > to)', () => {
        expect(isValidAbsoluteRange('2025-01-02T00:00:00.000Z/2025-01-01T00:00:00.000Z')).toBe(
          false
        );
      });

      it('rejects equal bounds (from == to)', () => {
        expect(isValidAbsoluteRange('2025-01-01T00:00:00.000Z/2025-01-01T00:00:00.000Z')).toBe(
          false
        );
      });

      it('rejects malformed and non-ISO strings', () => {
        expect(isValidAbsoluteRange('2025-01-01/2025-01-02')).toBe(false);
        expect(isValidAbsoluteRange('now-1h/now')).toBe(false);
        expect(isValidAbsoluteRange('invalid/range')).toBe(false);
        expect(isValidAbsoluteRange('single-string')).toBe(false);
        expect(isValidAbsoluteRange('a/b/c')).toBe(false);
        expect(isValidAbsoluteRange('')).toBe(false);
        expect(isValidAbsoluteRange(null)).toBe(false);
        expect(isValidAbsoluteRange(undefined)).toBe(false);
      });
    });

    describe('parseWallClockToDate', () => {
      it('parses wall clock dates in UTC', () => {
        const d = parseWallClockToDate('2025-06-15 14:30:45', 'UTC');
        expect(d).not.toBeNull();
        expect(d!.toISOString()).toBe('2025-06-15T14:30:45.000Z');
      });

      it('parses wall clock dates with timezone offset', () => {
        // America/New_York is EDT (UTC-4) in June
        const d = parseWallClockToDate('2025-06-15 14:30:00', 'America/New_York');
        expect(d).not.toBeNull();
        expect(d!.toISOString()).toBe('2025-06-15T18:30:00.000Z');
      });

      it('defaults seconds to 0 when omitted', () => {
        const d = parseWallClockToDate('2025-06-15 14:30', 'UTC');
        expect(d).not.toBeNull();
        expect(d!.toISOString()).toBe('2025-06-15T14:30:00.000Z');
      });

      it('returns null for invalid calendar dates and bad values', () => {
        expect(parseWallClockToDate('2025-02-31 00:00:00', 'UTC')).toBeNull();
        expect(parseWallClockToDate('2025-13-01 00:00:00', 'UTC')).toBeNull();
        expect(parseWallClockToDate('2025-01-01 25:00:00', 'UTC')).toBeNull();
        expect(parseWallClockToDate('2025-01-01 12:65:00', 'UTC')).toBeNull();
        expect(parseWallClockToDate('not-a-date', 'UTC')).toBeNull();
      });
    });

    describe('formatWallClock and formatTimeRangeLabel', () => {
      const from = new Date('2025-06-15T10:00:00.000Z');
      const to = new Date('2025-06-15T18:00:00.000Z');

      it('formats wall clock with and without seconds', () => {
        expect(formatWallClock(from, 'UTC', false)).toBe('2025-06-15 10:00');
        expect(formatWallClock(from, 'UTC', true)).toBe('2025-06-15 10:00:00');
        expect(formatWallClock(to, 'UTC', false)).toBe('2025-06-15 18:00');
        expect(formatWallClock(from, 'America/New_York', false)).toBe('2025-06-15 06:00');
      });

      it('formats relative and absolute range labels', () => {
        expect(formatTimeRangeLabel('1h')).toBe('Last 1 hour');
        expect(formatTimeRangeLabel('24h')).toBe('Last 24 hours');
        expect(
          formatTimeRangeLabel('2025-06-15T10:00:00.000Z/2025-06-15T18:00:00.000Z', 'UTC')
        ).toBe('2025-06-15 10:00 → 2025-06-15 18:00 (UTC)');
        expect(
          formatTimeRangeLabel(
            '2025-06-15T10:00:00.000Z/2025-06-15T18:00:00.000Z',
            'America/New_York'
          )
        ).toBe('2025-06-15 06:00 → 2025-06-15 14:00 (America/New_York)');
        expect(formatTimeRangeLabel('custom-key')).toBe('custom-key');
      });
    });

    describe('resolveTimeRange with absolute ranges', () => {
      it('resolves valid ISO string range to exact boundaries', () => {
        const range = '2025-01-01T00:00:00.000Z/2025-01-02T12:00:00.000Z';
        const { from, to } = resolveTimeRange(range);
        expect(from.toISOString()).toBe('2025-01-01T00:00:00.000Z');
        expect(to.toISOString()).toBe('2025-01-02T12:00:00.000Z');
      });

      it('resolves GlobalTimeRange object with absolute bounds', () => {
        const rangeObj: GlobalTimeRange = {
          from: '2025-01-01T00:00:00.000Z',
          to: '2025-01-02T00:00:00.000Z'
        };
        const { from, to } = resolveTimeRange(rangeObj);
        expect(from.toISOString()).toBe('2025-01-01T00:00:00.000Z');
        expect(to.toISOString()).toBe('2025-01-02T00:00:00.000Z');
      });

      it('falls back to 1h default on invalid or inverted bounds', () => {
        const before = Date.now();
        const inverted = '2025-01-02T00:00:00.000Z/2025-01-01T00:00:00.000Z';
        const { from: fInv, to: tInv } = resolveTimeRange(inverted);
        expect(tInv.getTime()).toBeGreaterThanOrEqual(before);
        expect(tInv.getTime() - fInv.getTime()).toBeCloseTo(3600 * 1000, -2);

        const equal = '2025-01-01T00:00:00.000Z/2025-01-01T00:00:00.000Z';
        const { from: fEq, to: tEq } = resolveTimeRange(equal);
        expect(tEq.getTime() - fEq.getTime()).toBeCloseTo(3600 * 1000, -2);

        const malformed = 'not/a-valid-date';
        const { from: fMal, to: tMal } = resolveTimeRange(malformed);
        expect(tMal.getTime() - fMal.getTime()).toBeCloseTo(3600 * 1000, -2);
      });
    });

    describe('DST boundary handling in America/New_York', () => {
      it('handles spring forward (EST -> EDT) across boundary', () => {
        // Spring forward: 2024-03-10 at 02:00 EST jumps to 03:00 EDT
        // 06:00 UTC is 01:00 EST (UTC-5)
        // 08:00 UTC is 04:00 EDT (UTC-4)
        const range = '2024-03-10T06:00:00.000Z/2024-03-10T08:00:00.000Z';
        const { from, to } = resolveTimeRange(range, 'America/New_York');
        expect(from.toISOString()).toBe('2024-03-10T06:00:00.000Z');
        expect(to.toISOString()).toBe('2024-03-10T08:00:00.000Z');

        expect(formatTimestamp(from, 'America/New_York')).toBe('2024-03-10 01:00:00');
        expect(formatTimestamp(to, 'America/New_York')).toBe('2024-03-10 04:00:00');
        expect(formatTimestamp(from, 'UTC')).toBe('2024-03-10 06:00:00');
        expect(formatTimestamp(to, 'UTC')).toBe('2024-03-10 08:00:00');
      });

      it('handles fall back (EDT -> EST) across boundary', () => {
        // Fall back: 2024-11-03 at 02:00 EDT repeats 01:00 EST
        // 05:00 UTC is 01:00 EDT (UTC-4)
        // 07:00 UTC is 02:00 EST (UTC-5)
        const range = '2024-11-03T05:00:00.000Z/2024-11-03T07:00:00.000Z';
        const { from, to } = resolveTimeRange(range, 'America/New_York');
        expect(from.toISOString()).toBe('2024-11-03T05:00:00.000Z');
        expect(to.toISOString()).toBe('2024-11-03T07:00:00.000Z');

        expect(formatTimestamp(from, 'America/New_York')).toBe('2024-11-03 01:00:00');
        expect(formatTimestamp(to, 'America/New_York')).toBe('2024-11-03 02:00:00');
      });
    });

    describe('macros with absolute ranges and DST', () => {
      const fromDate = new Date('2024-03-10T06:00:00.000Z');
      const toDate = new Date('2024-03-10T08:00:00.000Z');

      it('expands $__timeFrom, $__timeTo, ${__from}, ${__to}, and $__timeFilter in UTC', () => {
        const sql =
          'SELECT * FROM t WHERE timestamp BETWEEN $__timeFrom() AND $__timeTo() AND ${__timeFilter(ts)} AND created_at >= ${__from} AND created_at <= ${__to}';
        const expanded = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'UTC');

        expect(expanded).toContain(
          "timestamp BETWEEN '2024-03-10 06:00:00' AND '2024-03-10 08:00:00'"
        );
        expect(expanded).toContain("ts BETWEEN '2024-03-10 06:00:00' AND '2024-03-10 08:00:00'");
        expect(expanded).toContain(`created_at >= ${fromDate.getTime()}`);
        expect(expanded).toContain(`created_at <= ${toDate.getTime()}`);
      });

      it('expands macros across DST in America/New_York', () => {
        const sql =
          'SELECT $__timeFrom() AS f, $__timeTo() AS t, ${__timeFrom()} AS bf, ${__timeTo()} AS bt, $__from AS ef, $__to AS et WHERE ${__timeFilter(event_time)}';
        const expanded = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'America/New_York');

        expect(expanded).toContain("SELECT '2024-03-10 01:00:00' AS f, '2024-03-10 04:00:00' AS t");
        expect(expanded).toContain("'2024-03-10 01:00:00' AS bf, '2024-03-10 04:00:00' AS bt");
        expect(expanded).toContain(`${fromDate.getTime()} AS ef, ${toDate.getTime()} AS et`);
        expect(expanded).toContain(
          "event_time BETWEEN '2024-03-10 01:00:00' AND '2024-03-10 04:00:00'"
        );
      });

      it('expands macros in local timezone', () => {
        const sql = 'SELECT * FROM t WHERE $__timeFilter(col) AND epoch >= $__from';
        const expanded = expandQuery(sql, [], fromDate, toDate, 'postgresql', 'local');
        const expectedFrom = formatTimestamp(fromDate, 'local');
        const expectedTo = formatTimestamp(toDate, 'local');

        expect(expanded).toContain(`col BETWEEN '${expectedFrom}' AND '${expectedTo}'`);
        expect(expanded).toContain(`epoch >= ${fromDate.getTime()}`);
      });
    });

    describe('ES|QL mode-aware macros and variable escaping', () => {
      const fromDate = new Date('2025-06-01T10:00:00.000Z');
      const toDate = new Date('2025-06-01T11:00:00.000Z');

      it('expands $__timeFrom() and $__timeTo() to double-quoted ISO 8601 with Z in ES|QL mode', () => {
        const esql = 'FROM logs | WHERE @timestamp >= $__timeFrom() AND @timestamp <= $__timeTo()';
        const expandedEsql = expandQuery(
          esql,
          [],
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'esql'
        );
        expect(expandedEsql).toBe(
          'FROM logs | WHERE @timestamp >= "2025-06-01T10:00:00Z" AND @timestamp <= "2025-06-01T11:00:00Z"'
        );

        // SQL mode comparison: single quotes
        const sql =
          'SELECT * FROM logs WHERE timestamp >= $__timeFrom() AND timestamp <= $__timeTo()';
        const expandedSql = expandQuery(sql, [], fromDate, toDate, 'elasticsearch', 'UTC', 'sql');
        expect(expandedSql).toBe(
          "SELECT * FROM logs WHERE timestamp >= '2025-06-01 10:00:00' AND timestamp <= '2025-06-01 11:00:00'"
        );
      });

      it('expands $__timeFilter(col) to >= and <= with double-quoted ISO strings in ES|QL mode', () => {
        const esql = 'FROM logs | WHERE ${__timeFilter(@timestamp)} | LIMIT 10';
        const expanded = expandQuery(
          esql,
          [],
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'esql'
        );
        expect(expanded).toBe(
          'FROM logs | WHERE @timestamp >= "2025-06-01T10:00:00Z" AND @timestamp <= "2025-06-01T11:00:00Z" | LIMIT 10'
        );
      });

      it('escapes dashboard variables for double-quoted ES|QL strings (backslash and double quotes, not SQL quotes)', () => {
        const variables: DashboardVariable[] = [
          { name: 'host', options: [], value: 'server"1\\prod' },
          { name: 'quoted_val', options: [], value: "O'Reilly" },
          { name: 'multi_env', options: [], value: ['prod', 'stage"2'] }
        ];

        const esql =
          'FROM logs | WHERE host == "$host" AND author == "$quoted_val" AND env IN ($multi_env) AND explicit == ${host:sqlquote}';
        const expanded = expandQuery(
          esql,
          variables,
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'esql'
        );

        // Backslash and double-quote escaped with backslash
        expect(expanded).toContain('host == "server\\"1\\\\prod"');
        // Single quote is NOT doubled in ES|QL double-quoted string
        expect(expanded).toContain('author == "O\'Reilly"');
        // Multi-select array quoted with double quotes
        expect(expanded).toContain('env IN ("prod", "stage\\"2")');
        // :sqlquote in ES|QL mode double-quotes
        expect(expanded).toContain('explicit == "server\\"1\\\\prod"');
      });

      it('escapes line breaks and tabs in an ES|QL variable value', () => {
        const variables: DashboardVariable[] = [
          { name: 'host', options: [], value: 'app-1\napp-2\r\tz' }
        ];
        const expanded = expandQuery(
          'FROM logs | WHERE host == "$host"',
          variables,
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'esql'
        );
        expect(expanded).toBe('FROM logs | WHERE host == "app-1\\napp-2\\r\\tz"');
      });

      it('keeps a Query DSL request valid JSON (ES-37)', () => {
        const variables: DashboardVariable[] = [
          { name: 'host', options: [], value: 'a"b' },
          { name: 'envs', options: [], value: ['x', "y'z"] }
        ];
        const expanded = expandQuery(
          'GET logs/_search\n{"query":{"bool":{"filter":[$__timeFilter(@timestamp),{"term":{"host":"$host"}},{"terms":{"env":[$envs]}},{"range":{"at":{"lt":$__timeTo()}}}]}}}',
          variables,
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'dsl'
        );
        const [line, body] = expanded.split('\n');
        expect(line).toBe('GET logs/_search');
        expect(JSON.parse(body).query.bool.filter).toEqual([
          { range: { '@timestamp': { gte: '2025-06-01T10:00:00Z', lte: '2025-06-01T11:00:00Z' } } },
          { term: { host: 'a"b' } },
          { terms: { env: ['x', "y'z"] } },
          { range: { at: { lt: '2025-06-01T11:00:00Z' } } }
        ]);
      });

      it('does not run SQL timeGroup expressions in ES|QL mode', () => {
        const esql = 'FROM logs | STATS count = COUNT(*) BY $__timeGroup(@timestamp, 1h)';
        const expanded = expandQuery(
          esql,
          [],
          fromDate,
          toDate,
          'elasticsearch',
          undefined,
          'esql'
        );
        // timeGroup is not expanded into SQL HISTOGRAM in ES|QL mode
        expect(expanded).toBe(esql);
      });
    });
  });
});
