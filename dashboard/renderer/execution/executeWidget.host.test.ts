import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DialectId } from '@shared/types/connection.types';
import type { DashboardWidget, DashboardWidgetOutput } from '@shared/types/query.types';
import type { ExecuteWidgetParams, WidgetQueryResult } from '@host/renderer/query';
import { DashboardRunner } from './DashboardRunner';
import { runWidget, type WidgetRunDeps } from './executeWidget';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('executeWidget.runWidget', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createFakeDeps(runner: DashboardRunner, overrides?: Partial<WidgetRunDeps>) {
    const configs = new Map<string, { dialect: DialectId }>([
      ['conn-pg', { dialect: 'postgresql' }],
      ['conn-mysql', { dialect: 'mysql' }],
      ['conn-sqlite', { dialect: 'sqlite' }],
      ['conn-es', { dialect: 'elasticsearch' }],
      ['conn-mongo', { dialect: 'mongodb' }]
    ]);
    const connected = new Set<string>(['conn-pg', 'conn-mysql', 'conn-es', 'conn-mongo']);

    const executeWidgetCalls: ExecuteWidgetParams[] = [];
    const setRunningCalls: Array<{ widgetId: string; running: boolean }> = [];
    const setOutputCalls: Array<{ widgetId: string; output: DashboardWidgetOutput }> = [];
    const setErrorCalls: Array<{ widgetId: string; message: string }> = [];
    const connectCalls: string[] = [];

    const deps: WidgetRunDeps = {
      runner,
      getConnectionConfig: (id: string) => configs.get(id),
      isConnected: (id: string) => connected.has(id),
      connect: vi.fn(async (id: string) => {
        connectCalls.push(id);
        connected.add(id);
      }),
      executeWidget: vi.fn(async (params: ExecuteWidgetParams): Promise<WidgetQueryResult> => {
        executeWidgetCalls.push(params);
        return {
          rows: [{ id: 1 }],
          fields: [{ name: 'id', type: 'int', nullable: false }],
          executionTimeMs: 15,
          truncated: false,
          totalRows: 1
        };
      }),
      setRunning: vi.fn((widgetId: string, running: boolean) => {
        setRunningCalls.push({ widgetId, running });
      }),
      setOutput: vi.fn((widgetId: string, output: DashboardWidgetOutput) => {
        setOutputCalls.push({ widgetId, output });
      }),
      setError: vi.fn((widgetId: string, message: string) => {
        setErrorCalls.push({ widgetId, message });
      }),
      ...overrides
    };

    return {
      deps,
      configs,
      connected,
      executeWidgetCalls,
      setRunningCalls,
      setOutputCalls,
      setErrorCalls,
      connectCalls
    };
  }

  const baseWidget: DashboardWidget = {
    id: 'w1',
    title: 'Test Widget',
    type: 'table',
    sql: 'SELECT 1',
    connectionId: 'conn-pg',
    x: 0,
    y: 0,
    w: 6,
    h: 3
  };

  it('empty SQL returns, sends no query, and sets no error', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    const res = await runWidget(env.deps, { ...baseWidget, sql: '   ' });

    expect(res).toEqual({ status: 'skipped', reason: 'empty_sql' });
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toHaveLength(0);
    expect(env.setRunningCalls).toHaveLength(0);
  });

  it('sends a query in the only language of a dialect without SQL as it is, and refuses a write', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    const read = `db.orders.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])`;

    await runWidget(env.deps, { ...baseWidget, connectionId: 'conn-mongo', sql: read });
    expect(env.executeWidgetCalls.map(call => call.sql)).toEqual([read]);

    const write = await runWidget(env.deps, {
      ...baseWidget,
      connectionId: 'conn-mongo',
      sql: 'db.orders.deleteMany({})'
    });
    expect(write.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(1);
  });

  it('missing connection id sets error and sends no query', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    const res = await runWidget(env.deps, { ...baseWidget, connectionId: undefined });

    expect(res.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toEqual([
      {
        widgetId: 'w1',
        message: 'Choose a connection for this widget.'
      }
    ]);
  });

  it('missing connection config from store sets error and never falls back to mysql', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    const res = await runWidget(env.deps, { ...baseWidget, connectionId: 'unknown-id' });

    expect(res.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toEqual([
      {
        widgetId: 'w1',
        message: 'The connection for this widget was not found. Choose a connection for it.'
      }
    ]);
  });

  it('connects once per run when not connected', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    env.connected.delete('conn-pg');

    const res = await runWidget(env.deps, baseWidget);

    expect(res.status).toBe('ok');
    expect(env.connectCalls).toEqual(['conn-pg']);
    expect(env.executeWidgetCalls).toHaveLength(1);
    expect(env.setRunningCalls).toContainEqual({ widgetId: 'w1', running: true });
  });

  it('swallows a thrown connect error, sends no query and sets error', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    env.connected.delete('conn-pg');
    env.deps.connect = vi.fn().mockRejectedValue(new Error('Auth failed'));

    const res = await runWidget(env.deps, baseWidget);

    expect(res.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toEqual([
      {
        widgetId: 'w1',
        message: 'Could not connect: Auth failed'
      }
    ]);
  });

  it('guard blocks DELETE FROM t and sends no query', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    const res = await runWidget(env.deps, {
      ...baseWidget,
      sql: 'DELETE FROM users WHERE id = 1'
    });

    expect(res.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toHaveLength(1);
    expect(env.setErrorCalls[0].message).toContain('DELETE');
  });

  it('guard blocks EXPLAIN ANALYZE DELETE and sends no query', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    const res = await runWidget(env.deps, {
      ...baseWidget,
      sql: 'EXPLAIN ANALYZE DELETE FROM users WHERE id = 1'
    });

    expect(res.status).toBe('error');
    expect(env.executeWidgetCalls).toHaveLength(0);
    expect(env.setErrorCalls).toHaveLength(1);
    expect(env.setErrorCalls[0].message).toContain('DELETE');
  });

  it('success sets output with truncated and totalRows', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    env.deps.executeWidget = vi.fn().mockResolvedValue({
      rows: [{ id: 1 }, { id: 2 }],
      fields: [{ name: 'id', type: 'int', nullable: false }],
      affectedRows: 0,
      executionTimeMs: 42,
      truncated: true,
      totalRows: 150
    });

    const res = await runWidget(env.deps, baseWidget);

    expect(res.status).toBe('ok');
    expect(env.setOutputCalls).toEqual([
      {
        widgetId: 'w1',
        output: {
          rows: [{ id: 1 }, { id: 2 }],
          fields: [{ name: 'id', type: 'int', nullable: false }],
          affectedRows: 0,
          executionTimeMs: 42,
          truncated: true,
          totalRows: 150,
          sql: expect.any(String)
        }
      }
    ]);
    expect(env.setErrorCalls).toHaveLength(0);
  });

  it('clamps maxRows: 0 -> 1, 1e9 -> 100000, absent -> 10000', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);

    // 1. 0 -> 1
    await runWidget(env.deps, { ...baseWidget, maxRows: 0 });
    expect(env.executeWidgetCalls[0].maxRows).toBe(1);

    // 2. 1e9 -> 100000
    await runWidget(env.deps, { ...baseWidget, maxRows: 1e9 });
    expect(env.executeWidgetCalls[1].maxRows).toBe(100_000);

    // 3. absent (undefined) -> 10000
    await runWidget(env.deps, { ...baseWidget, maxRows: undefined });
    expect(env.executeWidgetCalls[2].maxRows).toBe(10_000);
  });

  it('timeout sets correct error message with timeout in seconds', async () => {
    const runner = new DashboardRunner({ timeoutMs: 1_000 });
    const d = createDeferred<WidgetQueryResult>();
    const env = createFakeDeps(runner, {
      executeWidget: vi.fn(() => d.promise)
    });

    const runPromise = runWidget(env.deps, baseWidget);

    await vi.advanceTimersByTimeAsync(1_000);
    const res = await runPromise;

    expect(res.status).toBe('timeout');
    expect(env.setErrorCalls).toEqual([
      {
        widgetId: 'w1',
        message: 'Timed out after 1 s. The server may still be running the query.'
      }
    ]);
    expect(env.setOutputCalls).toHaveLength(0);
  });

  it('superseded run does nothing to state (newer run owns state)', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 1 });
    const d1 = createDeferred<WidgetQueryResult>();
    const d2 = createDeferred<WidgetQueryResult>();

    const env = createFakeDeps(runner);
    env.deps.executeWidget = vi
      .fn()
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise);

    // Run 1 starts executing
    const p1 = runWidget(env.deps, baseWidget);

    // Run 2 supersedes Run 1
    const p2 = runWidget(env.deps, baseWidget);

    const res1 = await p1;
    expect(res1.status).toBe('superseded');
    expect(env.setOutputCalls).toHaveLength(0);
    expect(env.setErrorCalls).toHaveLength(0);

    // Now resolve Run 2
    d2.resolve({
      rows: [{ ok: true }],
      fields: [],
      executionTimeMs: 5,
      truncated: false,
      totalRows: 1
    });
    const res2 = await p2;
    expect(res2.status).toBe('ok');
    expect(env.setOutputCalls).toHaveLength(1);
  });

  it('10 widgets started together never exceed 4 concurrent executeWidget calls', async () => {
    const runner = new DashboardRunner({ maxConcurrent: 4 });
    let concurrent = 0;
    let maxConcurrent = 0;

    const env = createFakeDeps(runner, {
      executeWidget: vi.fn(async () => {
        concurrent++;
        if (concurrent > maxConcurrent) maxConcurrent = concurrent;
        await new Promise(r => setTimeout(r, 20));
        concurrent--;
        return {
          rows: [],
          fields: [],
          executionTimeMs: 20,
          truncated: false,
          totalRows: 0
        };
      })
    });

    const promises = Array.from({ length: 10 }, (_, i) =>
      runWidget(env.deps, { ...baseWidget, id: `w-${i}` })
    );

    await vi.advanceTimersByTimeAsync(10 * 20);
    const results = await Promise.all(promises);

    expect(maxConcurrent).toBe(4);
    expect(results).toHaveLength(10);
    results.forEach(res => {
      expect(res.status).toBe('ok');
    });
  });

  it('uses dashboard time range when widget has none', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));

    const widget: DashboardWidget = {
      ...baseWidget,
      timeRange: undefined,
      sql: 'SELECT * FROM events WHERE $__from'
    };

    await runWidget(env.deps, widget, { timeRange: '24h' });

    expect(env.executeWidgetCalls).toHaveLength(1);
    const expectedFrom = String(new Date('2026-07-27T12:00:00.000Z').getTime());
    expect(env.executeWidgetCalls[0].sql).toBe(`SELECT * FROM events WHERE ${expectedFrom}`);
  });

  it('widget time range overrides dashboard time range', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));

    const widget: DashboardWidget = {
      ...baseWidget,
      timeRange: '6h',
      sql: 'SELECT * FROM events WHERE $__from'
    };

    await runWidget(env.deps, widget, { timeRange: '24h' });

    expect(env.executeWidgetCalls).toHaveLength(1);
    const expectedFrom = String(new Date('2026-07-28T06:00:00.000Z').getTime());
    expect(env.executeWidgetCalls[0].sql).toBe(`SELECT * FROM events WHERE ${expectedFrom}`);
  });

  it('passes time zone to macros (UTC vs Asia/Tokyo with fixed system time)', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));

    const widget: DashboardWidget = {
      ...baseWidget,
      sql: 'SELECT * FROM events WHERE created_at = $__timeTo()'
    };

    // Run with UTC
    await runWidget(env.deps, widget, { timezone: 'UTC' });
    expect(env.executeWidgetCalls[0].sql).toBe(
      "SELECT * FROM events WHERE created_at = '2026-07-28 12:00:00'"
    );

    // Run with Asia/Tokyo (+9h)
    await runWidget(env.deps, widget, { timezone: 'Asia/Tokyo' });
    expect(env.executeWidgetCalls[1].sql).toBe(
      "SELECT * FROM events WHERE created_at = '2026-07-28 21:00:00'"
    );
  });

  it('unknown time zone behaves like local', async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));

    const widget: DashboardWidget = {
      ...baseWidget,
      sql: 'SELECT $__timeTo() AS t'
    };

    await runWidget(env.deps, widget, { timezone: 'local' });
    await runWidget(env.deps, widget, { timezone: 'Invalid/Zone' });

    expect(env.executeWidgetCalls).toHaveLength(2);
    expect(env.executeWidgetCalls[1].sql).toBe(env.executeWidgetCalls[0].sql);
  });
  it("a widget's own variable shadows a dashboard variable of the same name", async () => {
    const runner = new DashboardRunner();
    const env = createFakeDeps(runner);
    const widget: DashboardWidget = {
      ...baseWidget,
      sql: "SELECT * FROM t WHERE region = '$region'",
      variables: [{ name: 'region', options: [], value: 'EU' }]
    };

    await runWidget(env.deps, widget, {
      variables: [{ name: 'region', options: [], value: 'US' }]
    });

    expect(env.executeWidgetCalls[0].sql).toBe("SELECT * FROM t WHERE region = 'EU'");
  });
  it('a timeout cancels that one run on the server and says so', async () => {
    const runner = new DashboardRunner({ timeoutMs: 5_000 });
    const hang = createDeferred<WidgetQueryResult>();
    const env = createFakeDeps(runner, {
      executeWidget: vi.fn(() => hang.promise),
      cancelQuery: vi.fn().mockResolvedValue(true)
    });

    const run = runWidget(env.deps, baseWidget);
    await vi.advanceTimersByTimeAsync(5_001);
    await run;

    expect(env.deps.cancelQuery).toHaveBeenCalledTimes(1);
    const [connId, runId] = (env.deps.cancelQuery as ReturnType<typeof vi.fn>).mock.calls[0];
    const executed = (env.deps.executeWidget as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(connId).toBe(executed.connectionId);
    expect(runId).toBe(executed.runId);
    expect(env.setErrorCalls.at(-1)?.message).toContain('cancelled on the server');
  });

  it('a timeout whose cancel was not confirmed keeps the "may still be running" message', async () => {
    const runner = new DashboardRunner({ timeoutMs: 5_000 });
    const hang = createDeferred<WidgetQueryResult>();
    const env = createFakeDeps(runner, {
      executeWidget: vi.fn(() => hang.promise),
      cancelQuery: vi.fn().mockResolvedValue(false)
    });

    const run = runWidget(env.deps, baseWidget);
    await vi.advanceTimersByTimeAsync(5_001);
    await run;

    expect(env.setErrorCalls.at(-1)?.message).toContain('may still be running');
  });

  it('a newer run of the same widget cancels the older one, and a finished run is never cancelled', async () => {
    const runner = new DashboardRunner();
    const first = createDeferred<WidgetQueryResult>();
    const cancelQuery = vi.fn().mockResolvedValue(true);
    let call = 0;
    const env = createFakeDeps(runner, {
      executeWidget: vi.fn(() => {
        call++;
        return call === 1
          ? first.promise
          : Promise.resolve({
              rows: [],
              fields: [],
              executionTimeMs: 1,
              truncated: false,
              totalRows: 0
            } as WidgetQueryResult);
      }),
      cancelQuery
    });

    const run1 = runWidget(env.deps, baseWidget);
    await vi.advanceTimersByTimeAsync(0);
    await runWidget(env.deps, baseWidget); // supersedes run 1
    first.resolve({ rows: [], fields: [], executionTimeMs: 1, truncated: false, totalRows: 0 });
    await run1;

    expect(cancelQuery).toHaveBeenCalledTimes(1); // only the superseded run, once
  });

  describe('Elasticsearch widget execution and queryMode', () => {
    it('forwards mode="esql" for an Elasticsearch widget configured with queryMode="esql"', async () => {
      const runner = new DashboardRunner();
      const env = createFakeDeps(runner);

      const esWidget: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-1',
        connectionId: 'conn-es',
        queryMode: 'esql',
        sql: 'FROM logs | LIMIT 10'
      };

      await runWidget(env.deps, esWidget);

      expect(env.executeWidgetCalls).toHaveLength(1);
      expect(env.executeWidgetCalls[0].mode).toBe('esql');
      expect(env.executeWidgetCalls[0].sql).toBe('FROM logs | LIMIT 10');
      expect(env.setErrorCalls).toHaveLength(0);
    });

    it('runs a Query DSL search as one, and refuses a request that writes (ES-37)', async () => {
      const env = createFakeDeps(new DashboardRunner());
      const widget: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-dsl',
        connectionId: 'conn-es',
        queryMode: 'dsl',
        sql: 'GET logs/_search\n{"size":1}'
      };
      await runWidget(env.deps, widget);
      expect(env.executeWidgetCalls[0]).toMatchObject({ mode: 'dsl', sql: widget.sql });

      await runWidget(env.deps, { ...widget, sql: 'DELETE logs' });
      expect(env.executeWidgetCalls).toHaveLength(1);
      expect(env.setErrorCalls).toHaveLength(1);
    });

    it('defaults mode to "sql" for an Elasticsearch widget when queryMode is sql or omitted', async () => {
      const runner = new DashboardRunner();
      const env = createFakeDeps(runner);

      const esWidgetExplicitSql: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-sql',
        connectionId: 'conn-es',
        queryMode: 'sql',
        sql: 'SELECT 1'
      };

      await runWidget(env.deps, esWidgetExplicitSql);
      expect(env.executeWidgetCalls[0].mode).toBe('sql');

      const esWidgetOmitted: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-omitted',
        connectionId: 'conn-es',
        queryMode: undefined,
        sql: 'SELECT 1'
      };

      await runWidget(env.deps, esWidgetOmitted);
      expect(env.executeWidgetCalls[1].mode).toBe('sql');
    });

    it('omits mode for non-Elasticsearch widgets', async () => {
      const runner = new DashboardRunner();
      const env = createFakeDeps(runner);

      await runWidget(env.deps, baseWidget); // baseWidget is conn-pg (postgresql)

      expect(env.executeWidgetCalls).toHaveLength(1);
      expect(env.executeWidgetCalls[0].mode).toBeUndefined();
    });

    it('stores ES|QL result shape { rows, fields } on widget output cleanly', async () => {
      const runner = new DashboardRunner();
      const esqlOutput: WidgetQueryResult = {
        rows: [
          { host: 'srv-1', bytes: 1024 },
          { host: 'srv-2', bytes: 2048 }
        ],
        fields: [
          { name: 'host', type: 'keyword', nullable: false },
          { name: 'bytes', type: 'long', nullable: false }
        ],
        executionTimeMs: 25,
        truncated: false,
        totalRows: 2
      };

      const env = createFakeDeps(runner, {
        executeWidget: vi.fn(async () => esqlOutput)
      });

      const esWidget: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-data',
        connectionId: 'conn-es',
        queryMode: 'esql',
        sql: 'FROM system | LIMIT 2'
      };

      const result = await runWidget(env.deps, esWidget);
      expect(result.status).toBe('ok');
      expect(env.setOutputCalls).toHaveLength(1);
      expect(env.setOutputCalls[0].widgetId).toBe('w-es-data');
      expect(env.setOutputCalls[0].output.rows).toEqual([
        { host: 'srv-1', bytes: 1024 },
        { host: 'srv-2', bytes: 2048 }
      ]);
      expect(env.setOutputCalls[0].output.fields).toEqual([
        { name: 'host', type: 'keyword', nullable: false },
        { name: 'bytes', type: 'long', nullable: false }
      ]);
    });

    it('rejects destructive ES|QL commands via the ES|QL guard before execution', async () => {
      const runner = new DashboardRunner();
      const env = createFakeDeps(runner);

      const destructiveWidget: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-destructive',
        connectionId: 'conn-es',
        queryMode: 'esql',
        sql: 'DELETE /index'
      };

      const result = await runWidget(env.deps, destructiveWidget);
      expect(result.status).toBe('error');
      expect(env.executeWidgetCalls).toHaveLength(0);
      expect(env.setErrorCalls).toHaveLength(1);
      expect(env.setErrorCalls[0].message).toContain('Widgets can only run read-only queries');

      // Also verify invalid leaders (not FROM, ROW, SHOW)
      const invalidLeaderWidget: DashboardWidget = {
        ...baseWidget,
        id: 'w-es-invalid-leader',
        connectionId: 'conn-es',
        queryMode: 'esql',
        sql: 'STATS count() BY host'
      };

      const result2 = await runWidget(env.deps, invalidLeaderWidget);
      expect(result2.status).toBe('error');
      expect(env.setErrorCalls.at(-1)?.message).toContain('must start with FROM, ROW or SHOW');
    });
  });
});
