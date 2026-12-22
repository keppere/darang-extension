import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ViewDefinition, TriggerDefinition, EventDefinition } from '@shared/types/query.types';

/** A test double carries only the driver members the adapter touches. */
const asPool = (fake: object): Pool => fake as Pool;

describe('MySQLAdapter Schema CRUD (Views, Triggers, Events)', () => {
  let adapter: MySQLAdapter;
  let querySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    adapter = new MySQLAdapter();
    querySpy = vi.spyOn(adapter, 'query');
    vi.spyOn(adapter, 'queryCompound').mockImplementation(async (sql: string) => {
      await adapter.query(sql);
    });
  });

  // Helper to package mock query results
  function fakeQueryResult(rows: Record<string, unknown>[]) {
    return { rows, fields: [], executionTimeMs: 0, sql: '' };
  }

  // ── 1. Views ───────────────────────────────────────────────────────────────

  describe('View Operations', () => {
    it('getView correctly parses SHOW CREATE VIEW output', async () => {
      // Mock SHOW CREATE VIEW return
      const fakeShowCreate = {
        View: 'my_view',
        'Create View':
          'CREATE ALGORITHM=MERGE DEFINER=`root`@`localhost` SQL SECURITY INVOKER VIEW `mydb`.`my_view` AS select `users`.`id` AS `id`,`users`.`name` AS `name` from `users`',
        character_set_client: 'utf8mb4',
        collation_connection: 'utf8mb4_unicode_ci'
      };
      querySpy.mockResolvedValueOnce(fakeQueryResult([fakeShowCreate]));

      const view = await adapter.getView('mydb', 'my_view');

      expect(querySpy).toHaveBeenCalledWith('SHOW CREATE VIEW `mydb`.`my_view`');
      expect(view.name).toBe('my_view');
      expect(view.body).toBe('select `users`.`id` AS `id`,`users`.`name` AS `name` from `users`');
      expect(view.algorithm).toBe('MERGE');
      expect(view.securityType).toBe('INVOKER');
    });

    it('createOrReplaceView executes the correct SQL', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      const definition: ViewDefinition = {
        name: 'my_view',
        body: 'SELECT * FROM users',
        algorithm: 'TEMPTABLE',
        securityType: 'DEFINER',
        checkOption: 'CASCADED'
      };

      await adapter.createOrReplaceView('mydb', definition);

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR REPLACE ALGORITHM = TEMPTABLE SQL SECURITY DEFINER VIEW `mydb`.`my_view` AS SELECT * FROM users WITH CASCADED CHECK OPTION'
      );
    });

    it('dropView executes DROP VIEW', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropView('mydb', 'my_view');

      expect(querySpy).toHaveBeenCalledWith('DROP VIEW `mydb`.`my_view`');
    });
  });

  // ── 2. Triggers ────────────────────────────────────────────────────────────

  describe('Trigger Operations', () => {
    it('getTriggers queries information_schema and maps results', async () => {
      const fakeTriggers = [
        {
          name: 'before_user_insert',
          event: 'INSERT',
          timing: 'BEFORE',
          table: 'users',
          definer: 'root@localhost',
          created: '2026-06-07T14:00:00Z',
          actionOrder: 2,
          sqlMode: 'STRICT_TRANS_TABLES'
        }
      ];
      querySpy.mockResolvedValueOnce(fakeQueryResult(fakeTriggers));

      const triggers = await adapter.getTriggers('mydb');

      expect(querySpy).toHaveBeenCalled();
      expect(triggers.length).toBe(1);
      expect(triggers[0]).toEqual({
        name: 'before_user_insert',
        event: 'INSERT',
        timing: 'BEFORE',
        table: 'users',
        definer: 'root@localhost',
        created: '2026-06-07T14:00:00Z',
        actionOrder: 2,
        sqlMode: 'STRICT_TRANS_TABLES'
      });
    });

    it('getTrigger correctly parses SHOW CREATE TRIGGER', async () => {
      const fakeShowCreate = {
        Trigger: 'before_user_insert',
        sql_mode: 'ONLY_FULL_GROUP_BY',
        'SQL Original Statement':
          'CREATE DEFINER=`root`@`localhost` TRIGGER `before_user_insert` BEFORE INSERT ON `users` FOR EACH ROW BEGIN SET NEW.created_at = NOW(); END',
        character_set_client: 'utf8mb4',
        collation_connection: 'utf8mb4_unicode_ci',
        'Database Collation': 'utf8mb4_unicode_ci'
      };

      // Mock SHOW CREATE TRIGGER and getTriggers calls
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([fakeShowCreate])) // SHOW CREATE TRIGGER
        .mockResolvedValueOnce(
          fakeQueryResult([
            {
              name: 'before_user_insert',
              event: 'INSERT',
              timing: 'BEFORE',
              table: 'users',
              definer: 'root@localhost',
              created: '2026-06-07T14:00:00Z',
              actionOrder: 1,
              sqlMode: 'ONLY_FULL_GROUP_BY'
            }
          ])
        ); // getTriggers

      const trigger = await adapter.getTrigger('mydb', 'before_user_insert');

      expect(trigger.name).toBe('before_user_insert');
      expect(trigger.timing).toBe('BEFORE');
      expect(trigger.event).toBe('INSERT');
      expect(trigger.table).toBe('users');
      expect(trigger.body).toBe('BEGIN SET NEW.created_at = NOW(); END');
      expect(trigger.definer).toBe('root@localhost');
      expect(trigger.created).toBe('2026-06-07T14:00:00Z');
      expect(trigger.actionOrder).toBe(1);
      expect(trigger.sqlMode).toBe('ONLY_FULL_GROUP_BY');
      expect(trigger.orderType).toBe('DEFAULT');
      expect(trigger.orderAnchor).toBeUndefined();
    });

    it('getTrigger parses FOLLOWS/PRECEDES ordering constraints', async () => {
      const fakeShowCreate = {
        Trigger: 'before_user_insert',
        sql_mode: 'ONLY_FULL_GROUP_BY',
        'SQL Original Statement':
          'CREATE DEFINER=`root`@`localhost` TRIGGER `before_user_insert` BEFORE INSERT ON `users` FOR EACH ROW FOLLOWS `other_trigger` BEGIN SET NEW.created_at = NOW(); END',
        character_set_client: 'utf8mb4',
        collation_connection: 'utf8mb4_unicode_ci',
        'Database Collation': 'utf8mb4_unicode_ci'
      };

      querySpy.mockResolvedValueOnce(fakeQueryResult([fakeShowCreate])).mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'before_user_insert',
            event: 'INSERT',
            timing: 'BEFORE',
            table: 'users',
            definer: 'root@localhost',
            created: '2026-06-07T14:00:00Z',
            actionOrder: 2,
            sqlMode: 'ONLY_FULL_GROUP_BY'
          }
        ])
      );

      const trigger = await adapter.getTrigger('mydb', 'before_user_insert');
      expect(trigger.body).toBe('BEGIN SET NEW.created_at = NOW(); END');
      expect(trigger.orderType).toBe('FOLLOWS');
      expect(trigger.orderAnchor).toBe('other_trigger');
    });

    it('getTrigger parses CREATE OR REPLACE TRIGGER on MariaDB', async () => {
      const fakeShowCreate = {
        Trigger: 'trg_replace',
        sql_mode: '',
        'SQL Original Statement':
          'CREATE OR REPLACE DEFINER=`root`@`localhost` TRIGGER `trg_replace` BEFORE INSERT ON `users` FOR EACH ROW BEGIN SET NEW.val = 1; END',
        character_set_client: 'utf8mb4',
        collation_connection: 'utf8mb4_unicode_ci',
        'Database Collation': 'utf8mb4_unicode_ci'
      };

      querySpy.mockResolvedValueOnce(fakeQueryResult([fakeShowCreate])).mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'trg_replace',
            event: 'INSERT',
            timing: 'BEFORE',
            table: 'users',
            definer: 'root@localhost',
            created: '2026-06-07T14:00:00Z',
            actionOrder: 1,
            sqlMode: ''
          }
        ])
      );

      const trigger = await adapter.getTrigger('mydb', 'trg_replace');
      expect(trigger.name).toBe('trg_replace');
      expect(trigger.timing).toBe('BEFORE');
      expect(trigger.event).toBe('INSERT');
      expect(trigger.body).toBe('BEGIN SET NEW.val = 1; END');
    });

    it('createTrigger drops existing trigger and runs CREATE TRIGGER with definer and ordering', async () => {
      // Mock dropTrigger query and createTrigger query
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // dropTrigger
        .mockResolvedValueOnce(fakeQueryResult([])); // createTrigger

      const definition: TriggerDefinition = {
        name: 'after_user_delete',
        table: 'users',
        event: 'DELETE',
        timing: 'AFTER',
        body: 'BEGIN INSERT INTO log VALUES(OLD.id); END',
        definer: 'admin@localhost',
        orderType: 'PRECEDES',
        orderAnchor: 'other_trigger'
      };

      await adapter.createTrigger('mydb', definition);

      // Verify drop trigger attempt
      expect(querySpy).toHaveBeenNthCalledWith(
        1,
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete`'
      );
      // Verify create trigger execution with definer and PRECEDES order
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        'CREATE DEFINER = `admin`@`localhost` TRIGGER `mydb`.`after_user_delete` AFTER DELETE ON `mydb`.`users` FOR EACH ROW PRECEDES `other_trigger` BEGIN INSERT INTO log VALUES(OLD.id); END'
      );
    });

    it('dropTrigger executes DROP TRIGGER IF EXISTS', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropTrigger('mydb', 'my_trigger');

      expect(querySpy).toHaveBeenCalledWith('DROP TRIGGER IF EXISTS `mydb`.`my_trigger`');
    });

    it('updateTrigger successfully creates temp trigger, drops it, drops old trigger, and creates new trigger with ordering and definer', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TEMP trigger if exists
        .mockResolvedValueOnce(fakeQueryResult([])) // CREATE TEMP trigger
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TEMP trigger
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP OLD trigger
        .mockResolvedValueOnce(fakeQueryResult([])); // CREATE NEW trigger

      const definition: TriggerDefinition = {
        name: 'after_user_delete_new',
        table: 'users',
        event: 'DELETE',
        timing: 'AFTER',
        body: 'BEGIN INSERT INTO log VALUES(OLD.id); END',
        definer: 'admin@localhost',
        orderType: 'FOLLOWS',
        orderAnchor: 'some_other_trigger'
      };

      await adapter.updateTrigger('mydb', 'after_user_delete', definition);

      // 1. DROP TEMP
      expect(querySpy).toHaveBeenNthCalledWith(
        1,
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete_new_drg_tmp`'
      );
      // 2. CREATE TEMP
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        'CREATE DEFINER = `admin`@`localhost` TRIGGER `mydb`.`after_user_delete_new_drg_tmp` AFTER DELETE ON `mydb`.`users` FOR EACH ROW FOLLOWS `some_other_trigger` BEGIN INSERT INTO log VALUES(OLD.id); END'
      );
      // 3. DROP TEMP again
      expect(querySpy).toHaveBeenNthCalledWith(
        3,
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete_new_drg_tmp`'
      );
      // 4. DROP OLD
      expect(querySpy).toHaveBeenNthCalledWith(
        4,
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete`'
      );
      // 5. CREATE NEW
      expect(querySpy).toHaveBeenNthCalledWith(
        5,
        'CREATE DEFINER = `admin`@`localhost` TRIGGER `mydb`.`after_user_delete_new` AFTER DELETE ON `mydb`.`users` FOR EACH ROW FOLLOWS `some_other_trigger` BEGIN INSERT INTO log VALUES(OLD.id); END'
      );
    });

    it('updateTrigger fails on temp trigger creation and does not drop old trigger', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // DROP TEMP trigger if exists
        .mockRejectedValueOnce(new Error('Syntax error in body')); // CREATE TEMP trigger fails

      const definition: TriggerDefinition = {
        name: 'after_user_delete_new',
        table: 'users',
        event: 'DELETE',
        timing: 'AFTER',
        body: 'WRONG BODY syntax'
      };

      await expect(adapter.updateTrigger('mydb', 'after_user_delete', definition)).rejects.toThrow(
        'Syntax error in body'
      );

      // Check query list: Only DROP TEMP and failed CREATE TEMP should be called
      expect(querySpy).toHaveBeenCalledTimes(2);
      expect(querySpy).toHaveBeenNthCalledWith(
        1,
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete_new_drg_tmp`'
      );
      expect(querySpy).not.toHaveBeenCalledWith(
        'DROP TRIGGER IF EXISTS `mydb`.`after_user_delete`'
      );
    });
  });

  // ── 3. Events ──────────────────────────────────────────────────────────────

  describe('Event Operations', () => {
    it('getEvents queries information_schema and maps results', async () => {
      const fakeEvents = [
        {
          name: 'hourly_clean',
          status: 'ENABLED',
          type: 'RECURRING',
          execute_at: null,
          interval_value: '1',
          interval_field: 'HOUR',
          definer: 'root@localhost',
          created: '2026-06-07T14:00:00Z',
          starts: '2026-06-07T14:00:00Z',
          ends: '2027-06-07T14:00:00Z',
          timezone: 'SYSTEM',
          last_executed: null
        }
      ];
      querySpy.mockResolvedValueOnce(fakeQueryResult(fakeEvents));

      const events = await adapter.getEvents('mydb');

      expect(querySpy).toHaveBeenCalled();
      expect(events.length).toBe(1);
      expect(events[0]).toEqual({
        name: 'hourly_clean',
        status: 'ENABLED',
        type: 'RECURRING',
        execute_at: undefined,
        interval_value: '1',
        interval_field: 'HOUR',
        definer: 'root@localhost',
        created: '2026-06-07T14:00:00Z',
        starts: '2026-06-07T14:00:00Z',
        ends: '2027-06-07T14:00:00Z',
        timezone: 'SYSTEM',
        last_executed: undefined
      });
    });

    it('getEvent parses SHOW CREATE EVENT', async () => {
      const fakeShowCreate = {
        Event: 'hourly_clean',
        sql_mode: 'ONLY_FULL_GROUP_BY',
        time_zone: 'SYSTEM',
        'Create Event':
          "CREATE DEFINER=`root`@`localhost` EVENT `hourly_clean` ON SCHEDULE EVERY 1 HOUR ON COMPLETION PRESERVE ENABLE COMMENT 'Clean logs' DO BEGIN DELETE FROM logs; END",
        character_set_client: 'utf8mb4',
        collation_connection: 'utf8mb4_unicode_ci',
        'Database Collation': 'utf8mb4_unicode_ci'
      };

      querySpy
        .mockResolvedValueOnce(fakeQueryResult([fakeShowCreate])) // SHOW CREATE EVENT
        .mockResolvedValueOnce(
          fakeQueryResult([
            {
              name: 'hourly_clean',
              status: 'ENABLED',
              type: 'RECURRING',
              execute_at: null,
              interval_value: '1',
              interval_field: 'HOUR',
              definer: 'root@localhost',
              created: '2026-06-07T14:00:00Z',
              starts: '2026-06-07T14:00:00Z',
              ends: '2027-06-07T14:00:00Z',
              timezone: 'SYSTEM',
              last_executed: '2026-06-07T14:30:00Z'
            }
          ])
        ); // getEvents

      const event = await adapter.getEvent('mydb', 'hourly_clean');

      expect(event.name).toBe('hourly_clean');
      expect(event.type).toBe('RECURRING');
      expect(event.status).toBe('ENABLE');
      expect(event.onCompletion).toBe('PRESERVE');
      expect(event.comment).toBe('Clean logs');
      expect(event.body).toBe('BEGIN DELETE FROM logs; END');
      expect(event.starts).toBe('2026-06-07T14:00:00Z');
      expect(event.ends).toBe('2027-06-07T14:00:00Z');
      expect(event.timezone).toBe('SYSTEM');
      expect(event.last_executed).toBe('2026-06-07T14:30:00Z');
    });

    it('createEvent handles ONE TIME events correctly', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // dropEvent
        .mockResolvedValueOnce(fakeQueryResult([])); // createEvent

      const definition: EventDefinition = {
        name: 'one_time_alert',
        type: 'ONE TIME',
        status: 'ENABLE',
        execute_at: '2026-06-07 16:00:00',
        onCompletion: 'NOT PRESERVE',
        comment: "Alert user's task",
        body: 'INSERT INTO alerts VALUES("hello")'
      };

      await adapter.createEvent('mydb', definition);

      expect(querySpy).toHaveBeenNthCalledWith(1, 'DROP EVENT IF EXISTS `mydb`.`one_time_alert`');
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        "CREATE EVENT `mydb`.`one_time_alert` ON SCHEDULE AT '2026-06-07 16:00:00' ON COMPLETION NOT PRESERVE ENABLE COMMENT 'Alert user''s task' DO INSERT INTO alerts VALUES(\"hello\")"
      );
    });

    it('createEvent handles RECURRING events with starts/ends and definer correctly', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // dropEvent
        .mockResolvedValueOnce(fakeQueryResult([])); // createEvent

      const definition: EventDefinition = {
        name: 'daily_cleanup',
        type: 'RECURRING',
        status: 'DISABLE ON SLAVE',
        interval_value: '1',
        interval_field: 'DAY',
        starts: '2026-06-07 14:00:00',
        ends: '2027-06-07 14:00:00',
        definer: 'root@localhost',
        onCompletion: 'PRESERVE',
        body: 'DELETE FROM sessions'
      };

      await adapter.createEvent('mydb', definition);

      expect(querySpy).toHaveBeenNthCalledWith(1, 'DROP EVENT IF EXISTS `mydb`.`daily_cleanup`');
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        "CREATE DEFINER = `root`@`localhost` EVENT `mydb`.`daily_cleanup` ON SCHEDULE EVERY 1 DAY STARTS '2026-06-07 14:00:00' ENDS '2027-06-07 14:00:00' ON COMPLETION PRESERVE DISABLE ON SLAVE DO DELETE FROM sessions"
      );
    });

    it('createEvent puts the event time zone into the same compound call (its own connection never sees a SET on the pool)', async () => {
      querySpy
        .mockResolvedValueOnce(fakeQueryResult([])) // dropEvent
        .mockResolvedValueOnce(fakeQueryResult([])); // SET time_zone + createEvent in one call

      const definition: EventDefinition = {
        name: 'daily_cleanup',
        type: 'RECURRING',
        status: 'DISABLE',
        interval_value: '1',
        interval_field: 'DAY',
        timezone: 'America/New_York',
        body: 'DELETE FROM sessions'
      };

      await adapter.createEvent('mydb', definition);

      expect(querySpy).toHaveBeenCalledTimes(2);
      expect(querySpy).toHaveBeenNthCalledWith(1, 'DROP EVENT IF EXISTS `mydb`.`daily_cleanup`');
      expect(querySpy).toHaveBeenNthCalledWith(
        2,
        "SET time_zone = 'America/New_York'; CREATE EVENT `mydb`.`daily_cleanup` ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM sessions"
      );
    });

    it('dropEvent executes DROP EVENT IF EXISTS', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropEvent('mydb', 'my_event');

      expect(querySpy).toHaveBeenCalledWith('DROP EVENT IF EXISTS `mydb`.`my_event`');
    });

    it('getEventSchedulerStatus queries and parses variable correctly', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ Variable_name: 'event_scheduler', Value: 'ON' }])
      );
      const status = await adapter.getEventSchedulerStatus();
      expect(querySpy).toHaveBeenCalledWith("SHOW VARIABLES LIKE 'event_scheduler'");
      expect(status).toBe('ON');
    });

    it('setEventSchedulerStatus sets event scheduler variable', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      await adapter.setEventSchedulerStatus('OFF');
      expect(querySpy).toHaveBeenCalledWith('SET GLOBAL event_scheduler = OFF');
    });
  });

  describe('isCompoundDDL Routing Detection', () => {
    let compoundSpy: MockInstance<MySQLAdapter['queryCompound']>;

    beforeEach(() => {
      compoundSpy = vi.spyOn(adapter, 'queryCompound').mockResolvedValue(undefined);
      querySpy.mockRestore();
      adapter['pool'] = asPool({
        getConnection: vi.fn().mockResolvedValue({
          threadId: 1,
          query: vi.fn().mockResolvedValue([[], []]),
          release: vi.fn()
        })
      });
    });

    it('should route CREATE TRIGGER with BEGIN/END and semicolons to queryCompound', async () => {
      const sql = `CREATE TRIGGER trg_test BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.v = 1; END`;
      await adapter.query(sql);
      expect(compoundSpy).toHaveBeenCalledWith(sql, undefined);
    });

    it('should route CREATE PROCEDURE with formatted definer to queryCompound', async () => {
      const sql = `CREATE DEFINER = 'user with spaces'@'localhost' PROCEDURE my_proc()
        BEGIN
          SELECT 1;
        END`;
      await adapter.query(sql);
      expect(compoundSpy).toHaveBeenCalledWith(sql, undefined);
    });

    it('should route CREATE FUNCTION with newlines to queryCompound', async () => {
      const sql = `
        /* comment */
        CREATE
        DEFINER = root@localhost
        FUNCTION my_func() RETURNS INT
        BEGIN
          RETURN 1;
        END
      `;
      await adapter.query(sql);
      expect(compoundSpy).toHaveBeenCalledWith(sql, undefined);
    });

    it('should NOT route CREATE TABLE to queryCompound', async () => {
      const sql = `CREATE TABLE t (id INT)`;
      await adapter.query(sql);
      expect(compoundSpy).not.toHaveBeenCalled();
    });
  });

  describe('getColumns Default Value Normalization', () => {
    it('should strip quotes from string defaults (MySQL 8.0 style)', async () => {
      const fakeColumnsResult = {
        rows: [
          {
            name: 'description',
            type: 'varchar(255)',
            nullable: 'NO',
            defaultValue: "'my default description'",
            columnKey: '',
            extra: '',
            comment: ''
          }
        ],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      };
      querySpy.mockResolvedValueOnce(fakeColumnsResult);

      const columns = await adapter.getColumns('mydb', 'mytable');
      expect(columns[0].defaultValue).toBe('my default description');
    });

    it('should preserve unquoted string defaults (MySQL 5.7 style)', async () => {
      const fakeColumnsResult = {
        rows: [
          {
            name: 'description',
            type: 'varchar(255)',
            nullable: 'NO',
            defaultValue: 'my default description',
            columnKey: '',
            extra: '',
            comment: ''
          }
        ],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      };
      querySpy.mockResolvedValueOnce(fakeColumnsResult);

      const columns = await adapter.getColumns('mydb', 'mytable');
      expect(columns[0].defaultValue).toBe('my default description');
    });

    it('should preserve numeric defaults', async () => {
      const fakeColumnsResult = {
        rows: [
          {
            name: 'status',
            type: 'int',
            nullable: 'NO',
            defaultValue: '123',
            columnKey: '',
            extra: '',
            comment: ''
          }
        ],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      };
      querySpy.mockResolvedValueOnce(fakeColumnsResult);

      const columns = await adapter.getColumns('mydb', 'mytable');
      expect(columns[0].defaultValue).toBe('123');
    });

    it('maps SRS_ID to a numeric srid for spatial columns (and undefined when null)', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            name: 'location',
            type: 'point',
            nullable: 'NO',
            defaultValue: null,
            columnKey: '',
            extra: '',
            comment: '',
            srid: 4326
          },
          {
            name: 'name',
            type: 'varchar(50)',
            nullable: 'YES',
            defaultValue: null,
            columnKey: '',
            extra: '',
            comment: '',
            srid: null
          }
        ],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      });
      const columns = await adapter.getColumns('mydb', 'geo');
      expect(columns[0].srid).toBe(4326);
      expect(columns[1].srid).toBeUndefined();
    });
  });

  describe('Partition Operations', () => {
    it('getPartitionInfo builds strategyDef + bounds for a RANGE-partitioned table', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            partitionName: 'p2023',
            method: 'RANGE',
            expression: 'YEAR(created_at)',
            description: '2024'
          },
          {
            partitionName: 'pmax',
            method: 'RANGE',
            expression: 'YEAR(created_at)',
            description: 'MAXVALUE'
          }
        ])
      );
      const info = await adapter.getPartitionInfo('mydb', 'events');
      expect(info.isPartitioned).toBe(true);
      expect(info.strategyDef).toBe('RANGE (YEAR(created_at))');
      expect(info.canAddPartition).toBe(true);
      expect(info.partitions).toEqual([
        { name: 'p2023', bound: 'VALUES LESS THAN (2024)' },
        { name: 'pmax', bound: 'VALUES LESS THAN (MAXVALUE)' }
      ]);
    });

    it('getPartitionInfo flags HASH partitioning as not individually add/droppable', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          { partitionName: 'p0', method: 'HASH', expression: 'id', description: null },
          { partitionName: 'p1', method: 'HASH', expression: 'id', description: null }
        ])
      );
      const info = await adapter.getPartitionInfo('mydb', 'h');
      expect(info.strategyDef).toBe('HASH (id)');
      expect(info.canAddPartition).toBe(false);
      expect(info.partitions[0].bound).toBe('—');
    });

    it('getPartitionInfo returns isPartitioned:false for a plain table', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      const info = await adapter.getPartitionInfo('mydb', 'plain');
      expect(info).toEqual({ isPartitioned: false, partitions: [] });
    });

    it('createTablePartition / dropTablePartition emit the ALTER TABLE ... PARTITION DDL', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      await adapter.createTablePartition('mydb', 'events', 'p2025', 'LESS THAN (2026)');
      expect(querySpy).toHaveBeenCalledWith(
        'ALTER TABLE `mydb`.`events` ADD PARTITION (PARTITION `p2025` VALUES LESS THAN (2026))'
      );

      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      await adapter.dropTablePartition('mydb', 'events', 'p2025');
      expect(querySpy).toHaveBeenCalledWith('ALTER TABLE `mydb`.`events` DROP PARTITION `p2025`');
    });
  });

  describe('getIndexes prefix lengths', () => {
    it('surfaces SUB_PART as a per-column prefixLengths array, omitting it when no column uses a prefix', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            indexName: 'idx_prefix',
            columnName: 'display_name',
            nonUnique: 1,
            indexType: 'BTREE',
            subPart: 16
          },
          {
            indexName: 'idx_prefix',
            columnName: 'email',
            nonUnique: 1,
            indexType: 'BTREE',
            subPart: null
          },
          {
            indexName: 'idx_plain',
            columnName: 'status',
            nonUnique: 1,
            indexType: 'BTREE',
            subPart: null
          }
        ],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      });
      const indexes = await adapter.getIndexes('mydb', 't');
      const prefix = indexes.find(i => i.name === 'idx_prefix')!;
      const plain = indexes.find(i => i.name === 'idx_plain')!;
      expect(prefix.prefixLengths).toEqual([16, null]);
      expect(plain.prefixLengths).toBeUndefined();
    });
  });

  describe('MariaDB review round (lead)', () => {
    it('hides the automatic json_valid CHECK of a JSON column on MariaDB only', async () => {
      const rows = [
        { name: 'doc', expression: 'json_valid(`doc`)' },
        { name: 'positive', expression: '`qty` > 0' }
      ];
      adapter.isMariaDB = true;
      querySpy.mockResolvedValueOnce(fakeQueryResult(rows));
      const onMaria = await adapter.getCheckConstraints('mydb', 't');
      expect(onMaria.map(c => c.name)).toEqual(['positive']);

      adapter.isMariaDB = false;
      querySpy.mockResolvedValueOnce(fakeQueryResult(rows));
      const onMysql = await adapter.getCheckConstraints('mydb', 't');
      expect(onMysql.map(c => c.name)).toEqual(['doc', 'positive']);
    });

    it('keeps the version when the server has no @@version_comment', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('@@version_comment')) throw new Error('Unknown system variable');
        return fakeQueryResult([{ version: '10.11.19-MariaDB-ubu2204' }]);
      });
      const version = await adapter.getVersion();
      expect(version).toBe('10.11.19-MariaDB-ubu2204');
      expect(adapter.isMariaDB).toBe(true);
    });
  });

  describe('getSequences', () => {
    it('returns empty array when not MariaDB', async () => {
      adapter.isMariaDB = false;
      const seqs = await adapter.getSequences('mydb');
      expect(seqs).toEqual([]);
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('queries information_schema.TABLES for sequences on MariaDB', async () => {
      adapter.isMariaDB = true;
      querySpy.mockResolvedValueOnce({
        rows: [{ name: 'seq_order_id' }, { name: 'seq_invoice' }],
        fields: [],
        executionTimeMs: 0,
        sql: ''
      });

      const seqs = await adapter.getSequences('mydb');
      expect(seqs).toEqual([
        { name: 'seq_order_id', schema: 'mydb', dataType: 'bigint' },
        { name: 'seq_invoice', schema: 'mydb', dataType: 'bigint' }
      ]);
      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining("TABLE_TYPE = 'SEQUENCE'"),
        ['mydb'],
        'mydb'
      );
    });
  });
});
