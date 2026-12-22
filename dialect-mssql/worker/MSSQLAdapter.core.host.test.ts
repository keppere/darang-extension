import type { EventEmitter } from 'events';
import { describe, it, expect, vi } from 'vitest';
import { Pool } from 'tarn';
import type { Connection, Request } from 'tedious';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { MSSQLAdapterCore, type MssqlSession } from './MSSQLAdapter.core';

const testConfig: ConnectionConfig = {
  id: 'test',
  name: 'test',
  dialect: 'mssql',
  host: 'localhost',
  port: 1433,
  user: 'sa'
};

/** Fires a tedious event on a request (its typed `emit` overloads only accept full driver payloads). */
function emitOn(req: Request, event: string, ...args: unknown[]): void {
  const emitter: EventEmitter = req;
  emitter.emit(event, ...args);
}

/** A real pool that never opens a connection by itself, for the places a test needs a `Pool`. */
function createIdlePool(): Pool<Connection> {
  return new Pool<Connection>({
    create: async () => createMockConnection(),
    destroy: async () => {},
    min: 0,
    max: 1
  });
}

class TestableMSSQLAdapterCore extends MSSQLAdapterCore {
  declare public config: ConnectionConfig | null;
  declare public internalTxConn: Connection | null;
  declare public internalTxDatabase: string | null;

  public override getMetadataPool(database?: string): Pool<Connection> {
    return super.getMetadataPool(database);
  }

  public override executeOnConnection<T>(
    conn: Connection,
    sql: string,
    params: unknown[] | undefined,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    session?: MssqlSession,
    paramTypes?: (string | undefined)[],
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    return super.executeOnConnection<T>(
      conn,
      sql,
      params,
      onRowBatch,
      onFields,
      session,
      paramTypes,
      opts
    );
  }

  public getSessionsMap(): Map<string, MssqlSession> {
    return this.sessions;
  }

  public addSession(key: string, session: MssqlSession): void {
    this.sessions.set(key, session);
  }

  public openSession(key: string, database?: string) {
    return this.getOrCreateSession(key, database);
  }

  public getActiveQueriesMap() {
    return this.activeQueries;
  }

  public testExecuteOnConnection<T>(
    conn: Connection,
    sql: string,
    params?: unknown[],
    paramTypes?: (string | undefined)[],
    opts?: QueryExecOptions,
    onRowBatch?: (rows: T[], set?: number) => void
  ) {
    return opts
      ? this.executeOnConnection<T>(
          conn,
          sql,
          params,
          onRowBatch,
          undefined,
          undefined,
          paramTypes,
          opts
        )
      : this.executeOnConnection<T>(
          conn,
          sql,
          params,
          onRowBatch,
          undefined,
          undefined,
          paramTypes
        );
  }
}

function createMockConnection(inTransaction = false) {
  const conn = {
    inTransaction,
    close: vi.fn(),
    cancel: vi.fn(),
    execSqlBatch: vi.fn((req: Request) => {
      // Simulate request completion
      setTimeout(() => {
        emitOn(req, 'requestCompleted');
      }, 0);
    }),
    execSql: vi.fn((req: Request) => {
      setTimeout(() => {
        emitOn(req, 'requestCompleted');
      }, 0);
    }),
    on: vi.fn(),
    off: vi.fn()
  } as unknown as Connection;
  return conn;
}

describe('MSSQLAdapterCore — Session & Lifecycle', () => {
  it('identifies and releases idle sessions without transactions after 30 minutes', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    const now = Date.now();

    const mockConn1 = createMockConnection(false);
    const mockConn2 = createMockConnection(false);

    // Session 1: idle for 35 min (> 30 min)
    adapter.addSession('tab-1', {
      sessionKey: 'tab-1',
      database: 'master',
      conn: mockConn1,
      busy: false,
      lastUsedAt: now - 35 * 60 * 1000,
      tranIdleSince: null,
      currentRequest: null
    });

    // Session 2: idle for 10 min (< 30 min)
    adapter.addSession('tab-2', {
      sessionKey: 'tab-2',
      database: 'master',
      conn: mockConn2,
      busy: false,
      lastUsedAt: now - 10 * 60 * 1000,
      tranIdleSince: null,
      currentRequest: null
    });

    await adapter.checkIdleSessions(now);

    expect(adapter.getSessionsMap().has('tab-1')).toBe(false);
    expect(mockConn1.close).toHaveBeenCalled();

    expect(adapter.getSessionsMap().has('tab-2')).toBe(true);
    expect(mockConn2.close).not.toHaveBeenCalled();
  });

  it('tracks idle transactions and rolls them back after 60 minutes', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    const now = Date.now();

    const mockConn = createMockConnection(true);

    const session: MssqlSession = {
      sessionKey: 'tab-tx',
      database: 'master',
      conn: mockConn,
      busy: false,
      lastUsedAt: now - 5 * 60 * 1000,
      tranIdleSince: null,
      currentRequest: null
    };
    adapter.addSession('tab-tx', session);

    // First check: detects open transaction and stamps tranIdleSince to lastUsedAt
    await adapter.checkIdleSessions(now);
    expect(adapter.getSessionsMap().has('tab-tx')).toBe(true);
    expect(session.tranIdleSince).toBe(now - 5 * 60 * 1000);

    // Second check: 40 minutes later (total 40 min tran idle, < 60 min)
    await adapter.checkIdleSessions(now + 40 * 60 * 1000);
    expect(adapter.getSessionsMap().has('tab-tx')).toBe(true);

    // Third check: 65 minutes later (> 60 min tran idle) -> rolled back and released
    await adapter.checkIdleSessions(now + 65 * 60 * 1000);
    expect(adapter.getSessionsMap().has('tab-tx')).toBe(false);
    expect(mockConn.execSqlBatch).toHaveBeenCalled();
    expect(mockConn.close).toHaveBeenCalled();
  });

  it('does not reap busy sessions regardless of idle time', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    const now = Date.now();

    const mockConn = createMockConnection(false);
    adapter.addSession('tab-busy', {
      sessionKey: 'tab-busy',
      database: 'master',
      conn: mockConn,
      busy: true,
      lastUsedAt: now - 120 * 60 * 1000,
      tranIdleSince: null,
      currentRequest: null
    });

    await adapter.checkIdleSessions(now);
    expect(adapter.getSessionsMap().has('tab-busy')).toBe(true);
    expect(mockConn.close).not.toHaveBeenCalled();
  });

  it('releaseSession rolls back open transactions before closing connection', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    const mockConn = createMockConnection(true);

    adapter.addSession('tab-rel', {
      sessionKey: 'tab-rel',
      database: 'master',
      conn: mockConn,
      busy: false,
      lastUsedAt: Date.now(),
      tranIdleSince: null,
      currentRequest: null
    });

    await adapter.releaseSession('tab-rel');

    expect(mockConn.execSqlBatch).toHaveBeenCalled();
    expect(mockConn.close).toHaveBeenCalled();
    expect(adapter.getSessionsMap().has('tab-rel')).toBe(false);
  });

  describe('resolveSessionTransaction', () => {
    it('executes COMMIT TRAN; on pinned session when commit is true', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(true);
      adapter.addSession('tab-commit', {
        sessionKey: 'tab-commit',
        database: 'master',
        conn: mockConn,
        busy: false,
        lastUsedAt: Date.now(),
        tranIdleSince: null,
        currentRequest: null
      });

      let executedSql: string | undefined;
      vi.mocked(mockConn.execSqlBatch).mockImplementation((req: Request) => {
        executedSql = req.sqlTextOrProcedure;
        setTimeout(() => {
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      await adapter.resolveSessionTransaction('tab-commit', true);
      expect(executedSql).toBe('COMMIT TRAN;');
    });

    it('executes ROLLBACK TRAN; on pinned session when commit is false', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(true);
      adapter.addSession('tab-rollback', {
        sessionKey: 'tab-rollback',
        database: 'master',
        conn: mockConn,
        busy: false,
        lastUsedAt: Date.now(),
        tranIdleSince: null,
        currentRequest: null
      });

      let executedSql: string | undefined;
      vi.mocked(mockConn.execSqlBatch).mockImplementation((req: Request) => {
        executedSql = req.sqlTextOrProcedure;
        setTimeout(() => {
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      await adapter.resolveSessionTransaction('tab-rollback', false);
      expect(executedSql).toBe('ROLLBACK TRAN;');
    });

    it('does nothing when session is not in transaction or does not exist', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);
      adapter.addSession('tab-notx', {
        sessionKey: 'tab-notx',
        database: 'master',
        conn: mockConn,
        busy: false,
        lastUsedAt: Date.now(),
        tranIdleSince: null,
        currentRequest: null
      });

      await adapter.resolveSessionTransaction('tab-notx', true);
      expect(mockConn.execSqlBatch).not.toHaveBeenCalled();

      await adapter.resolveSessionTransaction('tab-nonexistent', true);
    });
  });

  describe('executeOnConnection — columnMetadata & lossy flags', () => {
    it('maps column metadata to standard SQL display types and flags lossy columns', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);

      vi.mocked(mockConn.execSqlBatch).mockImplementation((req: Request) => {
        setTimeout(() => {
          emitOn(req, 'columnMetadata', [
            { colName: 'id', type: { name: 'Int' }, flags: 0 },
            { colName: 'price', type: { name: 'Decimal' }, precision: 18, scale: 4, flags: 1 },
            { colName: 'created_at', type: { name: 'DateTime2' }, scale: 7, flags: 1 },
            { colName: 'offset_col', type: { name: 'DateTimeOffset' }, flags: 1 },
            { colName: 'geom', type: { name: 'UDT' }, udtInfo: { typeName: 'geometry' }, flags: 1 }
          ]);
          emitOn(req, 'row', [
            { value: 1 },
            { value: 123.45 },
            { value: new Date() },
            { value: new Date() },
            { value: Buffer.from('0102', 'hex') }
          ]);
          emitOn(req, 'done', 1);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      const result = await adapter.testExecuteOnConnection(mockConn, 'SELECT 1');
      const fields = result.fields;

      expect(fields).toHaveLength(5);
      expect(fields[0]).toMatchObject({ name: 'id', type: 'INT', nullable: false });
      expect(fields[0].isLossy).toBeUndefined();

      expect(fields[1]).toMatchObject({
        name: 'price',
        type: 'DECIMAL',
        nullable: true,
        isLossy: true
      });
      expect(fields[1].lossyReason).toContain('precision > 15');

      expect(fields[2]).toMatchObject({
        name: 'created_at',
        type: 'DATETIME2',
        nullable: true,
        isLossy: true
      });
      expect(fields[2].lossyReason).toContain('scale > 3');

      expect(fields[3]).toMatchObject({
        name: 'offset_col',
        type: 'DATETIMEOFFSET',
        nullable: true,
        isLossy: true
      });
      expect(fields[3].lossyReason).toContain('Timezone offset');

      expect(fields[4]).toMatchObject({ name: 'geom', type: 'GEOMETRY', nullable: true });
      expect(fields[4].isLossy).toBeUndefined();
    });
  });

  describe('enrichFieldsWithDescribe', () => {
    it('enriches field metadata with origin tables and flags non-editable columns', () => {
      const adapter = new TestableMSSQLAdapterCore();
      const fields: FieldInfo[] = [
        { name: 'id', type: 'INT', nullable: false },
        { name: 'full_name', type: 'NVARCHAR', nullable: true },
        { name: 'ident', type: 'INT', nullable: false },
        { name: 'version', type: 'VARBINARY', nullable: false }
      ];
      const describeRows = [
        {
          column_ordinal: 1,
          name: 'id',
          is_hidden: false,
          is_nullable: false,
          source_database: 'master',
          source_schema: 'dbo',
          source_table: 'users',
          source_column: 'id',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: true,
          is_updateable: true,
          system_type_name: 'int'
        },
        {
          column_ordinal: 2,
          name: 'full_name',
          is_hidden: false,
          is_nullable: true,
          source_database: 'master',
          source_schema: 'dbo',
          source_table: 'users',
          source_column: 'full_name',
          is_identity_column: false,
          is_computed_column: true,
          is_part_of_unique_key: false,
          is_updateable: false,
          system_type_name: 'nvarchar(100)'
        },
        {
          column_ordinal: 3,
          name: 'ident',
          is_hidden: false,
          is_nullable: false,
          source_database: 'master',
          source_schema: 'dbo',
          source_table: 'users',
          source_column: 'ident',
          is_identity_column: true,
          is_computed_column: false,
          is_part_of_unique_key: false,
          is_updateable: false,
          system_type_name: 'int'
        },
        {
          column_ordinal: 4,
          name: 'version',
          is_hidden: false,
          is_nullable: false,
          source_database: 'master',
          source_schema: 'dbo',
          source_table: 'users',
          source_column: 'version',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: false,
          is_updateable: false,
          system_type_name: 'rowversion'
        }
      ];

      adapter.enrichFieldsWithDescribe(fields, describeRows);

      expect(fields[0].orgTable).toBe('users');
      expect(fields[0].orgName).toBe('id');
      expect(fields[0].isPrimaryKey).toBe(true);
      expect(fields[0].isEditable).toBeUndefined();

      expect(fields[1].orgTable).toBe('users');
      expect(fields[1].isEditable).toBe(false);

      expect(fields[2].orgTable).toBe('users');
      expect(fields[2].isAutoIncrement).toBe(true);
      expect(fields[2].isEditable).toBe(false);

      expect(fields[3].orgTable).toBe('users');
      expect(fields[3].isEditable).toBe(false);
    });
  });

  describe('executeOnConnection — parameter binding', () => {
    it('binds parameters with inferred tedious types when paramTypes is omitted', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);

      let capturedReq!: Request;
      vi.mocked(mockConn.execSql).mockImplementation((req: Request) => {
        capturedReq = req;
        setTimeout(() => {
          emitOn(req, 'done', 1);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      await adapter.testExecuteOnConnection(mockConn, 'SELECT @__p1, @__p2, @__p3', [
        'Alice',
        42,
        true
      ]);

      expect(mockConn.execSql).toHaveBeenCalledTimes(1);
      expect(capturedReq.parameters).toHaveLength(3);
      expect(capturedReq.parameters[0]).toMatchObject({
        name: '__p1',
        value: 'Alice'
      });
      expect(capturedReq.parameters[0].type.name).toBe('NVarChar');

      expect(capturedReq.parameters[1]).toMatchObject({
        name: '__p2',
        value: 42
      });
      expect(capturedReq.parameters[1].type.name).toBe('Int');

      expect(capturedReq.parameters[2]).toMatchObject({
        name: '__p3',
        value: true
      });
      expect(capturedReq.parameters[2].type.name).toBe('Bit');
    });

    it('binds parameters with declared types and parsed options when paramTypes is provided', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);

      let capturedReq!: Request;
      vi.mocked(mockConn.execSql).mockImplementation((req: Request) => {
        capturedReq = req;
        setTimeout(() => {
          emitOn(req, 'done', 1);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      await adapter.testExecuteOnConnection(
        mockConn,
        'SELECT @__p1, @__p2, @__p3',
        ['Alice', 123.45, 100],
        ['VARCHAR(50)', 'DECIMAL(10,2)', 'INT']
      );

      expect(capturedReq.parameters).toHaveLength(3);
      expect(capturedReq.parameters[0].type.name).toBe('VarChar');
      expect(capturedReq.parameters[0].length).toBe(50);
      expect(capturedReq.parameters[0].value).toBe('Alice');

      expect(capturedReq.parameters[1].type.name).toBe('Decimal');
      expect(capturedReq.parameters[1].precision).toBe(10);
      expect(capturedReq.parameters[1].scale).toBe(2);
      expect(capturedReq.parameters[1].value).toBe(123.45);

      expect(capturedReq.parameters[2].type.name).toBe('Int');
      expect(capturedReq.parameters[2].value).toBe(100);
    });

    it('binds mixed inferred and declared parameters based on paramTypes position', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);

      let capturedReq!: Request;
      vi.mocked(mockConn.execSql).mockImplementation((req: Request) => {
        capturedReq = req;
        setTimeout(() => {
          emitOn(req, 'done', 1);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      await adapter.testExecuteOnConnection(
        mockConn,
        'UPDATE t SET col = @__p1 WHERE pk = @__p2',
        ['new_value', 'pk_key'],
        [undefined, 'VARCHAR(20)']
      );

      expect(capturedReq.parameters).toHaveLength(2);
      // Position 0: undefined in paramTypes -> inferred as NVarChar
      expect(capturedReq.parameters[0].type.name).toBe('NVarChar');
      expect(capturedReq.parameters[0].value).toBe('new_value');

      // Position 1: VARCHAR(20) -> declared type VarChar with length 20
      expect(capturedReq.parameters[1].type.name).toBe('VarChar');
      expect(capturedReq.parameters[1].length).toBe(20);
      expect(capturedReq.parameters[1].value).toBe('pk_key');
    });

    it('routes parameterless queries to execSqlBatch and parameterized queries to execSql', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection(false);

      await adapter.testExecuteOnConnection(mockConn, 'SELECT 1', []);
      expect(mockConn.execSqlBatch).toHaveBeenCalledTimes(1);
      expect(mockConn.execSql).not.toHaveBeenCalled();

      await adapter.testExecuteOnConnection(mockConn, 'SELECT @__p1', [1]);
      expect(mockConn.execSql).toHaveBeenCalledTimes(1);
    });
  });

  describe('getQueryPlan — Session Lifecycle & Cleanup', () => {
    it('executes estimated plan lifecycle: SHOWPLAN ON -> query -> SHOWPLAN OFF -> releaseSession', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const executedQueries: Array<{ sql: string; opts?: QueryExecOptions }> = [];
      let releasedKey: string | null = null;

      vi.spyOn(adapter, 'query').mockImplementation(
        async (sql, _params, _db, _onRow, _onFields, _mode, _target, opts) => {
          executedQueries.push({ sql, opts });
          if (sql === 'SELECT * FROM Users') {
            return {
              rows: [
                {
                  'Microsoft SQL Server 2005 XML Showplan':
                    '<ShowPlanXML xmlns="..."><BatchSequence/></ShowPlanXML>'
                }
              ],
              fields: [
                { name: 'Microsoft SQL Server 2005 XML Showplan', type: 'xml', nullable: true }
              ],
              rowCount: 1,
              executionTimeMs: 15,
              sql
            };
          }
          return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
        }
      );

      vi.spyOn(adapter, 'releaseSession').mockImplementation(async (key: string) => {
        releasedKey = key;
      });

      const res = await adapter.getQueryPlan(
        'SELECT * FROM Users',
        [],
        'testdb',
        'estimated',
        'tab-1'
      );

      expect(executedQueries).toHaveLength(3);
      // 1. SET SHOWPLAN_XML ON
      expect(executedQueries[0].sql).toBe('SET SHOWPLAN_XML ON;');
      const throwawayKey = executedQueries[0].opts?.sessionKey;
      expect(throwawayKey).toMatch(/^__plan_tab-1_/);

      // 2. Target SQL query on the same throwaway session
      expect(executedQueries[1].sql).toBe('SELECT * FROM Users');
      expect(executedQueries[1].opts?.sessionKey).toBe(throwawayKey);

      // 3. SET SHOWPLAN_XML OFF on the same throwaway session
      expect(executedQueries[2].sql).toBe('SET SHOWPLAN_XML OFF;');
      expect(executedQueries[2].opts?.sessionKey).toBe(throwawayKey);

      // 4. Session released
      expect(releasedKey).toBe(throwawayKey);

      // Result shape
      expect(res.rows).toEqual([]);
      expect(res.fields).toEqual([]);
      expect(res.plans).toEqual(['<ShowPlanXML xmlns="..."><BatchSequence/></ShowPlanXML>']);
    });

    it('guarantees SHOWPLAN OFF and releaseSession when target query throws', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const executedQueries: Array<{ sql: string; opts?: QueryExecOptions }> = [];
      let releasedKey: string | null = null;

      vi.spyOn(adapter, 'query').mockImplementation(
        async (sql, _params, _db, _onRow, _onFields, _mode, _target, opts) => {
          executedQueries.push({ sql, opts });
          if (sql === 'SELECT SYNTAX ERROR') {
            throw new Error('Incorrect syntax near ERROR');
          }
          return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
        }
      );

      vi.spyOn(adapter, 'releaseSession').mockImplementation(async (key: string) => {
        releasedKey = key;
      });

      await expect(
        adapter.getQueryPlan('SELECT SYNTAX ERROR', [], 'testdb', 'estimated', 'tab-1')
      ).rejects.toThrow('Incorrect syntax near ERROR');

      expect(executedQueries).toHaveLength(3);
      expect(executedQueries[0].sql).toBe('SET SHOWPLAN_XML ON;');
      const throwawayKey = executedQueries[0].opts?.sessionKey;
      expect(executedQueries[1].sql).toBe('SELECT SYNTAX ERROR');
      expect(executedQueries[2].sql).toBe('SET SHOWPLAN_XML OFF;');
      expect(executedQueries[2].opts?.sessionKey).toBe(throwawayKey);
      expect(releasedKey).toBe(throwawayKey);
    });

    it('guarantees releaseSession even if SHOWPLAN OFF throws in cleanup', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      let releasedKey: string | null = null;

      vi.spyOn(adapter, 'query').mockImplementation(async sql => {
        if (sql === 'SELECT * FROM broken') {
          throw new Error('Query error');
        }
        if (sql === 'SET SHOWPLAN_XML OFF;') {
          throw new Error('Connection closed error');
        }
        return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
      });

      vi.spyOn(adapter, 'releaseSession').mockImplementation(async (key: string) => {
        releasedKey = key;
      });

      await expect(
        adapter.getQueryPlan('SELECT * FROM broken', [], 'testdb', 'estimated', 'tab-1')
      ).rejects.toThrow('Query error');

      expect(releasedKey).toMatch(/^__plan_tab-1_/);
    });

    it('promotes the next user result set when the first statement only produced a plan, and never eats user data that mentions ShowPlanXML', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const planSet = (xml: string) => ({
        rows: [{ 'Microsoft SQL Server 2005 XML Showplan': xml }],
        fields: [{ name: 'Microsoft SQL Server 2005 XML Showplan', type: 'xml', nullable: true }],
        rowCount: 1,
        executionTimeMs: 1,
        sql: 's'
      });
      const userSet = {
        rows: [{ doc: '<ShowPlanXML>user text</ShowPlanXML>' }, { doc: 'second' }],
        fields: [{ name: 'doc', type: 'nvarchar', nullable: true }],
        rowCount: 2,
        executionTimeMs: 1,
        sql: 's'
      };
      vi.spyOn(adapter, 'query').mockImplementation(async sql => {
        if (sql.startsWith('SET '))
          return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
        return {
          ...planSet('<ShowPlanXML><Update/></ShowPlanXML>'),
          sql,
          additionalResults: [userSet]
        };
      });
      const res = await adapter.getQueryPlan(
        'UPDATE t SET a=1; SELECT doc FROM d',
        [],
        'db',
        'actual',
        'tab'
      );
      expect(res.plans).toEqual(['<ShowPlanXML><Update/></ShowPlanXML>']);
      expect(res.rows).toHaveLength(2);
      expect(res.fields[0].name).toBe('doc');
      expect(res.additionalResults).toBeUndefined();
    });

    it('executes actual plan on tab session and peels off trailing showplan result set', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const executedQueries: Array<{ sql: string; opts?: QueryExecOptions }> = [];
      const releaseSpy = vi.spyOn(adapter, 'releaseSession');

      vi.spyOn(adapter, 'query').mockImplementation(
        async (sql, _params, _db, _onRow, _onFields, _mode, _target, opts) => {
          executedQueries.push({ sql, opts });
          if (sql === 'SELECT Id, Name FROM Users') {
            return {
              rows: [
                { Id: 1, Name: 'Alice' },
                { Id: 2, Name: 'Bob' }
              ],
              fields: [
                { name: 'Id', type: 'int', nullable: false },
                { name: 'Name', type: 'nvarchar', nullable: true }
              ],
              rowCount: 2,
              executionTimeMs: 25,
              sql,
              additionalResults: [
                {
                  rows: [
                    {
                      'Microsoft SQL Server 2005 XML Showplan':
                        '<ShowPlanXML xmlns="..."><ActualPlan/></ShowPlanXML>'
                    }
                  ],
                  fields: [
                    { name: 'Microsoft SQL Server 2005 XML Showplan', type: 'xml', nullable: true }
                  ],
                  rowCount: 1,
                  executionTimeMs: 25,
                  sql
                }
              ]
            };
          }
          return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
        }
      );

      const res = await adapter.getQueryPlan(
        'SELECT Id, Name FROM Users',
        [],
        'testdb',
        'actual',
        'tab-real'
      );

      expect(executedQueries).toHaveLength(3);
      // 1. SET STATISTICS XML ON on tab-real
      expect(executedQueries[0].sql).toBe('SET STATISTICS XML ON;');
      expect(executedQueries[0].opts?.sessionKey).toBe('tab-real');

      // 2. Real query execution on tab-real
      expect(executedQueries[1].sql).toBe('SELECT Id, Name FROM Users');
      expect(executedQueries[1].opts?.sessionKey).toBe('tab-real');

      // 3. SET STATISTICS XML OFF on tab-real
      expect(executedQueries[2].sql).toBe('SET STATISTICS XML OFF;');
      expect(executedQueries[2].opts?.sessionKey).toBe('tab-real');

      // Actual plan session MUST survive for future tab queries
      expect(releaseSpy).not.toHaveBeenCalled();

      // Showplan XML peeled off
      expect(res.plans).toEqual(['<ShowPlanXML xmlns="..."><ActualPlan/></ShowPlanXML>']);
      expect(res.rows).toEqual([
        { Id: 1, Name: 'Alice' },
        { Id: 2, Name: 'Bob' }
      ]);
      expect(res.fields).toHaveLength(2);
      expect(res.additionalResults).toBeUndefined();
    });

    it('guarantees STATISTICS XML OFF on tab session when real query execution fails', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const executedQueries: Array<{ sql: string; opts?: QueryExecOptions }> = [];

      vi.spyOn(adapter, 'query').mockImplementation(
        async (sql, _params, _db, _onRow, _onFields, _mode, _target, opts) => {
          executedQueries.push({ sql, opts });
          if (sql === 'SELECT 1/0') {
            throw new Error('Divide by zero error encountered.');
          }
          return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql };
        }
      );

      await expect(
        adapter.getQueryPlan('SELECT 1/0', [], 'testdb', 'actual', 'tab-real')
      ).rejects.toThrow('Divide by zero error encountered.');

      expect(executedQueries).toHaveLength(3);
      expect(executedQueries[0].sql).toBe('SET STATISTICS XML ON;');
      expect(executedQueries[0].opts?.sessionKey).toBe('tab-real');
      expect(executedQueries[1].sql).toBe('SELECT 1/0');
      expect(executedQueries[2].sql).toBe('SET STATISTICS XML OFF;');
      expect(executedQueries[2].opts?.sessionKey).toBe('tab-real');
    });
  });

  describe('Internal Transactions & Pinned Connection Guarantee', () => {
    it('routes all queries without sessionKey to the pinned internalTxConn during a transaction', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      adapter.config = testConfig;
      const mockConn = {
        inTransaction: true,
        close: vi.fn(),
        commitTransaction: vi.fn(cb => cb(null)),
        rollbackTransaction: vi.fn(cb => cb(null)),
        on: vi.fn(),
        off: vi.fn()
      } as unknown as Connection;

      adapter.internalTxConn = mockConn;
      adapter.internalTxDatabase = 'testdb';
      const executeSpy = vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
        rows: [],
        fields: [],
        rowCount: 0,
        executionTimeMs: 1,
        sql: ''
      });

      // Query without sessionKey
      await adapter.query('CREATE TABLE [dbo].[test] (id INT);', [], 'testdb');
      // (conn, sql, params, onRowBatch, onFields, session, paramTypes, opts)
      expect(executeSpy).toHaveBeenCalledWith(
        mockConn,
        'CREATE TABLE [dbo].[test] (id INT);',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );

      // Commit transaction
      await adapter.commit();
      expect(mockConn.commitTransaction).toHaveBeenCalled();
      expect(mockConn.close).toHaveBeenCalled();
      expect(adapter.internalTxConn).toBeNull();
    });

    it('does not route a query for a different database onto the pinned transaction connection', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      adapter.config = testConfig;
      const mockConn = { inTransaction: true } as unknown as Connection;
      adapter.internalTxConn = mockConn;
      adapter.internalTxDatabase = 'targetdb';
      const executeSpy = vi
        .spyOn(adapter, 'executeOnConnection')
        .mockResolvedValue({ rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql: '' });
      vi.spyOn(adapter, 'getMetadataPool').mockReturnValue(createIdlePool());
      await adapter.query('SELECT 1', [], 'otherdb').catch(() => {});
      expect(executeSpy).not.toHaveBeenCalledWith(
        mockConn,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything()
      );
    });

    it('serialises concurrent queries on the pinned transaction connection', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      adapter.config = testConfig;
      adapter.internalTxConn = { inTransaction: true } as unknown as Connection;
      adapter.internalTxDatabase = 'testdb';
      let active = 0;
      let maxActive = 0;
      vi.spyOn(adapter, 'executeOnConnection').mockImplementation(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 5));
        active--;
        return { rows: [], fields: [], rowCount: 0, executionTimeMs: 1, sql: '' };
      });
      await Promise.all([
        adapter.query('SELECT 1', [], 'testdb'),
        adapter.query('SELECT 2', [], 'testdb'),
        adapter.query('SELECT 3', [], 'testdb')
      ]);
      expect(maxActive).toBe(1);
    });

    it('rolls back and closes pinned connection on rollback even if rollbackTransaction throws', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      adapter.config = testConfig;
      const mockConn = {
        inTransaction: true,
        close: vi.fn(),
        rollbackTransaction: vi.fn(cb => cb(new Error('Server transaction already rolled back'))),
        on: vi.fn(),
        off: vi.fn()
      } as unknown as Connection;

      adapter.internalTxConn = mockConn;
      await expect(adapter.rollback()).rejects.toThrow('Server transaction already rolled back');
      expect(mockConn.close).toHaveBeenCalled();
      expect(adapter.internalTxConn).toBeNull();
    });

    it('getDefaultSchema returns defaultSchema when set or dbo fallback', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      expect(await adapter.getDefaultSchema()).toBe('dbo');

      adapter.defaultSchema = 'custom_schema';
      expect(await adapter.getDefaultSchema()).toBe('custom_schema');
    });
  });
});

describe('a pinned session whose connection the server ended', () => {
  function deadSession(key: string, inTransaction: boolean): MssqlSession {
    return {
      sessionKey: key,
      database: 'db',
      conn: { state: { name: 'Final' }, inTransaction, close: vi.fn() } as unknown as Connection,
      busy: false,
      lastUsedAt: Date.now(),
      tranIdleSince: null,
      currentRequest: null
    };
  }

  it('is forgotten so the next run opens a fresh connection (not "Requests can only be made in the LoggedIn state")', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    adapter.addSession('k', deadSession('k', false));
    // Not connected to a server here: reaching the "create a new connection" step proves the dead one was dropped.
    await expect(adapter.openSession('k')).rejects.toThrow('not connected');
    expect(adapter.getSessionsMap().has('k')).toBe(false);
  });

  it('refuses to carry an open transaction over to a new connection', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    adapter.addSession('tx', deadSession('tx', true));
    await expect(adapter.openSession('tx')).rejects.toThrow('transaction was rolled back');
    expect(adapter.getSessionsMap().has('tx')).toBe(false);
  });
});

describe('executeOnConnection — messages before a failure', () => {
  it('keeps PRINT / low-severity output in the error text instead of dropping it', async () => {
    const adapter = new TestableMSSQLAdapterCore();
    const mockConn = createMockConnection(false);
    const infoListeners: Array<(token: { message: string }) => void> = [];
    Object.assign(mockConn, {
      on: vi.fn((event: string, listener: (token: { message: string }) => void) => {
        if (event === 'infoMessage') infoListeners.push(listener);
        return mockConn;
      })
    });
    vi.mocked(mockConn.execSqlBatch).mockImplementation((req: Request) => {
      setTimeout(() => {
        for (const onInfo of infoListeners) {
          onInfo({ message: 'hello' });
          onInfo({ message: 'sev10' });
        }
        emitOn(req, 'error', {
          number: 50000,
          class: 16,
          state: 1,
          lineNumber: 3,
          message: 'sev16'
        });
        emitOn(req, 'requestCompleted');
      }, 0);
    });

    const err = await adapter.testExecuteOnConnection(mockConn, "PRINT 'hello'").catch(e => e);
    expect(err.message).toMatch(/^hello\nsev10\nMsg 50000, Level 16, State 1, Line 3\nsev16$/);
    expect(err.code).toBe('MSSQL_50000');
  });
});

describe('MSSQLAdapterCore — per-query cancel and row cap', () => {
  function emitColumnsAndRows(req: Request, colNames: string[], rows: unknown[][]) {
    const meta = colNames.map(name => ({
      colName: name,
      type: { name: 'Int' },
      flags: 0,
      dataLength: 4
    }));
    emitOn(req, 'columnMetadata', meta);
    for (const r of rows) {
      emitOn(
        req,
        'row',
        r.map(v => ({ value: v }))
      );
    }
  }

  describe('cancelQuery', () => {
    it('ids cancel only their connection while concurrent queries run', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      let req1!: Request;
      let req2!: Request;

      const mockConn1 = createMockConnection();
      mockConn1.execSqlBatch = vi.fn((req: Request) => {
        req1 = req;
      });
      mockConn1.cancel = vi.fn(() => {
        setTimeout(() => {
          emitOn(req1, 'error', new Error('Canceled.'));
          emitOn(req1, 'requestCompleted');
        }, 0);
        return true;
      });

      const mockConn2 = createMockConnection();
      mockConn2.execSqlBatch = vi.fn((req: Request) => {
        req2 = req;
        setTimeout(() => {
          emitColumnsAndRows(req2, ['val'], [[42]]);
          emitOn(req2, 'requestCompleted');
        }, 20);
      });

      const p1 = adapter.testExecuteOnConnection(mockConn1, 'SELECT 1', [], undefined, {
        queryId: 'q-1'
      });
      const p2 = adapter.testExecuteOnConnection(mockConn2, 'SELECT 2', [], undefined, {
        queryId: 'q-2'
      });

      // Cancel only q-1
      const cancelResult = await adapter.cancelQuery('q-1');
      expect(cancelResult).toBe(true);
      expect(mockConn1.cancel).toHaveBeenCalled();
      expect(mockConn2.cancel).not.toHaveBeenCalled();

      // q-1 rejects with ECANCEL
      await expect(p1).rejects.toMatchObject({ code: 'ECANCEL' });

      // q-2 resolves normally
      const res2 = await p2;
      expect(res2.rows).toEqual([{ val: 42 }]);
    });

    it('finished ids resolve false and unknown ids resolve false without throwing', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();
      mockConn.execSqlBatch = vi.fn((req: Request) => {
        setTimeout(() => {
          emitColumnsAndRows(req, ['val'], [[1]]);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      const res = await adapter.testExecuteOnConnection(mockConn, 'SELECT 1', [], undefined, {
        queryId: 'q-done'
      });
      expect(res.rows).toEqual([{ val: 1 }]);

      // Calling cancel on finished id
      expect(await adapter.cancelQuery('q-done')).toBe(false);

      // Calling cancel on unknown id
      expect(await adapter.cancelQuery('unknown-id')).toBe(false);
      expect(await adapter.cancelQuery('')).toBe(false);
    });

    it('cleans up queryId record on success, error, and cancel', async () => {
      const adapter = new TestableMSSQLAdapterCore();

      // 1. Success exit path
      const mockSuccessConn = createMockConnection();
      let successReq!: Request;
      mockSuccessConn.execSqlBatch = vi.fn((req: Request) => {
        successReq = req;
      });
      const pSuccess = adapter.testExecuteOnConnection(mockSuccessConn, 'SELECT 1', [], undefined, {
        queryId: 'q-succ'
      });
      expect(adapter.getActiveQueriesMap().has('q-succ')).toBe(true);
      emitColumnsAndRows(successReq, ['val'], [[1]]);
      emitOn(successReq, 'requestCompleted');
      await pSuccess;
      expect(adapter.getActiveQueriesMap().has('q-succ')).toBe(false);

      // 2. Error exit path
      const mockErrConn = createMockConnection();
      let errReq!: Request;
      mockErrConn.execSqlBatch = vi.fn((req: Request) => {
        errReq = req;
      });
      const pErr = adapter.testExecuteOnConnection(mockErrConn, 'BAD SQL', [], undefined, {
        queryId: 'q-err'
      });
      expect(adapter.getActiveQueriesMap().has('q-err')).toBe(true);
      emitOn(errReq, 'error', { number: 208, message: 'Invalid object name' });
      emitOn(errReq, 'requestCompleted');
      await expect(pErr).rejects.toMatchObject({ code: 'MSSQL_208' });
      expect(adapter.getActiveQueriesMap().has('q-err')).toBe(false);

      // 3. Cancel exit path
      const mockCancelConn = createMockConnection();
      let cancelReq!: Request;
      mockCancelConn.execSqlBatch = vi.fn((req: Request) => {
        cancelReq = req;
      });
      mockCancelConn.cancel = vi.fn(() => {
        setTimeout(() => {
          emitOn(cancelReq, 'error', new Error('Canceled.'));
          emitOn(cancelReq, 'requestCompleted');
        }, 0);
        return true;
      });
      const pCancel = adapter.testExecuteOnConnection(mockCancelConn, 'SLOW SQL', [], undefined, {
        queryId: 'q-canc'
      });
      expect(adapter.getActiveQueriesMap().has('q-canc')).toBe(true);
      await adapter.cancelQuery('q-canc');
      await expect(pCancel).rejects.toMatchObject({ code: 'ECANCEL' });
      expect(adapter.getActiveQueriesMap().has('q-canc')).toBe(false);
    });

    it('a pinned session still works and retains open transaction after a cancel', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      adapter.config = testConfig;
      vi.spyOn(adapter, 'describeFirstResultSet').mockResolvedValue(null);
      const sessionConn = createMockConnection(true);
      Object.assign(sessionConn, { state: { name: 'LoggedIn' } });
      let heldReq!: Request;

      sessionConn.execSqlBatch = vi.fn((req: Request) => {
        heldReq = req;
      });
      sessionConn.cancel = vi.fn(() => {
        setTimeout(() => {
          emitOn(heldReq, 'error', new Error('Canceled.'));
          emitOn(heldReq, 'requestCompleted');
        }, 0);
        return true;
      });

      const session: MssqlSession = {
        sessionKey: 'tab-pinned-cancel',
        database: 'master',
        conn: sessionConn,
        busy: false,
        lastUsedAt: Date.now(),
        tranIdleSince: null,
        currentRequest: null
      };
      adapter.addSession('tab-pinned-cancel', session);

      // Query 1 runs on the pinned session and is cancelled
      const q1Promise = adapter.query(
        "WAITFOR DELAY '00:00:30'",
        [],
        'master',
        undefined,
        undefined,
        undefined,
        undefined,
        {
          sessionKey: 'tab-pinned-cancel',
          queryId: 'q-pinned-slow'
        }
      );
      await new Promise(r => setTimeout(r, 10));
      expect(session.busy).toBe(true);

      const cancelOk = await adapter.cancelQuery('q-pinned-slow');
      expect(cancelOk).toBe(true);
      await expect(q1Promise).rejects.toMatchObject({ code: 'ECANCEL' });

      // Session is not busy anymore and open transaction is preserved
      expect(session.busy).toBe(false);
      expect(session.conn.inTransaction).toBe(true);

      // Query 2 runs on the same pinned session and succeeds
      sessionConn.execSqlBatch = vi.fn((req: Request) => {
        setTimeout(() => {
          emitColumnsAndRows(req, ['status'], [[100]]);
          emitOn(req, 'requestCompleted');
        }, 0);
      });

      const q2Result = await adapter.query(
        'SELECT 100 AS status',
        [],
        'master',
        undefined,
        undefined,
        undefined,
        undefined,
        {
          sessionKey: 'tab-pinned-cancel'
        }
      );

      expect(q2Result.rows).toEqual([{ status: 100 }]);
      expect(session.busy).toBe(false);
      expect(session.conn.inTransaction).toBe(true);
    });
  });

  describe('maxRows', () => {
    it('stops at maxRows + 1, cancels connection, truncates, and resolves normally', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();

      mockConn.execSqlBatch = vi.fn((req: Request) => {
        // Emit 5 rows
        const meta = [{ colName: 'id', type: { name: 'Int' }, flags: 0, dataLength: 4 }];
        emitOn(req, 'columnMetadata', meta);
        emitOn(req, 'row', [{ value: 1 }]);
        emitOn(req, 'row', [{ value: 2 }]);
        emitOn(req, 'row', [{ value: 3 }]);
        // Row 4 should trigger cancel
        emitOn(req, 'row', [{ value: 4 }]);
        // Row 5 should be ignored
        emitOn(req, 'row', [{ value: 5 }]);
      });

      mockConn.cancel = vi.fn(() => {
        const req = vi.mocked(mockConn.execSqlBatch).mock.calls[0][0];
        setTimeout(() => {
          emitOn(req, 'error', new Error('Canceled.'));
          emitOn(req, 'requestCompleted');
        }, 0);
        return true;
      });

      const result = await adapter.testExecuteOnConnection(
        mockConn,
        'SELECT id FROM big_table',
        [],
        undefined,
        { maxRows: 3 }
      );

      expect(mockConn.cancel).toHaveBeenCalledTimes(1);
      expect(result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
      expect(result.rowCount).toBe(3);
      expect(result.truncated).toBe(true);
    });

    it('delivers at most maxRows rows to onRowBatch and sets truncated', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();

      mockConn.execSqlBatch = vi.fn((req: Request) => {
        const meta = [{ colName: 'id', type: { name: 'Int' }, flags: 0, dataLength: 4 }];
        emitOn(req, 'columnMetadata', meta);
        emitOn(req, 'row', [{ value: 1 }]);
        emitOn(req, 'row', [{ value: 2 }]);
        emitOn(req, 'row', [{ value: 3 }]);
      });

      mockConn.cancel = vi.fn(() => {
        const req = vi.mocked(mockConn.execSqlBatch).mock.calls[0][0];
        setTimeout(() => {
          emitOn(req, 'error', new Error('Canceled.'));
          emitOn(req, 'requestCompleted');
        }, 0);
        return true;
      });

      const batches: Record<string, unknown>[][] = [];
      const onRowBatch = (batch: Record<string, unknown>[]) => {
        batches.push([...batch]);
      };

      const result = await adapter.testExecuteOnConnection(
        mockConn,
        'SELECT id FROM big_table',
        [],
        undefined,
        { maxRows: 2 },
        onRowBatch
      );

      const deliveredRows = batches.flat();
      expect(deliveredRows).toEqual([{ id: 1 }, { id: 2 }]);
      expect(result.rows).toEqual([]);
      expect(result.rowCount).toBe(2);
      expect(result.truncated).toBe(true);
    });

    it('does not truncate when total rows is less than or equal to maxRows', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();

      mockConn.execSqlBatch = vi.fn((req: Request) => {
        emitColumnsAndRows(req, ['id'], [[1], [2]]);
        emitOn(req, 'requestCompleted');
      });

      const result = await adapter.testExecuteOnConnection(
        mockConn,
        'SELECT id FROM small_table',
        [],
        undefined,
        { maxRows: 5 }
      );

      expect(mockConn.cancel).not.toHaveBeenCalled();
      expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
      expect(result.rowCount).toBe(2);
      expect(result.truncated).toBeUndefined();
    });

    it('does not cap additional result sets in multi-statement queries', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();

      mockConn.execSqlBatch = vi.fn((req: Request) => {
        // Set 0 has 2 rows (under maxRows: 3)
        emitColumnsAndRows(req, ['a'], [[1], [2]]);
        // Set 1 has 4 rows (should not be capped)
        emitColumnsAndRows(req, ['b'], [[10], [20], [30], [40]]);
        emitOn(req, 'requestCompleted');
      });

      const result = await adapter.testExecuteOnConnection(
        mockConn,
        'SELECT 1; SELECT 2;',
        [],
        undefined,
        { maxRows: 3 }
      );

      expect(result.rows).toEqual([{ a: 1 }, { a: 2 }]);
      expect(result.truncated).toBeUndefined();
      expect(result.additionalResults).toHaveLength(1);
      expect(result.additionalResults![0].rows).toEqual([
        { b: 10 },
        { b: 20 },
        { b: 30 },
        { b: 40 }
      ]);
    });

    it('handles maxRows: 0 correctly', async () => {
      const adapter = new TestableMSSQLAdapterCore();
      const mockConn = createMockConnection();

      mockConn.execSqlBatch = vi.fn((req: Request) => {
        emitColumnsAndRows(req, ['id'], [[1]]);
      });
      mockConn.cancel = vi.fn(() => {
        const req = vi.mocked(mockConn.execSqlBatch).mock.calls[0][0];
        setTimeout(() => {
          emitOn(req, 'error', new Error('Canceled.'));
          emitOn(req, 'requestCompleted');
        }, 0);
        return true;
      });

      const result = await adapter.testExecuteOnConnection(mockConn, 'SELECT 1', [], undefined, {
        maxRows: 0
      });

      expect(mockConn.cancel).toHaveBeenCalledTimes(1);
      expect(result.rows).toEqual([]);
      expect(result.rowCount).toBe(0);
      expect(result.truncated).toBe(true);
    });
  });
});
