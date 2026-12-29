import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MSSQLAdapter } from './MSSQLAdapter';
import { extractTriggerBody } from './MSSQLAdapter.trigger';

describe('MSSQLAdapter.trigger', () => {
  let adapter: MSSQLAdapter;
  let querySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    adapter = new MSSQLAdapter();
    querySpy = vi.spyOn(adapter, 'query').mockResolvedValue({
      rows: [],
      fields: [],
      affectedRows: 0,
      executionTimeMs: 1,
      messages: [],
      sql: ''
    });
  });

  describe('extractTriggerBody', () => {
    it('extracts trigger body and unwraps outer BEGIN...END', () => {
      const sql = `CREATE TRIGGER [dbo].[trg_test] ON [dbo].[users] AFTER INSERT AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO audit (action) VALUES ('insert');
END;`;
      expect(extractTriggerBody(sql)).toBe(
        "SET NOCOUNT ON;\n  INSERT INTO audit (action) VALUES ('insert');"
      );
    });

    it('extracts trigger body without BEGIN...END', () => {
      const sql = `CREATE TRIGGER [dbo].[trg_test] ON [dbo].[users] AFTER DELETE AS
SET NOCOUNT ON;
PRINT 'deleted';`;
      expect(extractTriggerBody(sql)).toBe("SET NOCOUNT ON;\nPRINT 'deleted'");
    });
  });

  describe('getTriggers', () => {
    it('lists a single-event trigger correctly', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            trigger_name: 'trg_insert',
            table_name: 'users',
            is_instead_of_trigger: 0,
            event_type: 'INSERT',
            create_date: '2026-01-01T00:00:00Z'
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const triggers = await adapter.getTriggers('mydb', 'dbo');
      expect(triggers).toHaveLength(1);
      expect(triggers[0]).toEqual({
        name: 'trg_insert',
        event: 'INSERT',
        events: ['INSERT'],
        timing: 'AFTER',
        table: 'users',
        isDisabled: false,
        created: expect.any(String)
      });
    });

    it('aggregates multi-event triggers with events populated and event as first', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            trigger_name: 'trg_multi',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'INSERT',
            create_date: '2026-01-01T00:00:00Z'
          },
          {
            trigger_name: 'trg_multi',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'UPDATE',
            create_date: '2026-01-01T00:00:00Z'
          },
          {
            trigger_name: 'trg_multi',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'DELETE',
            create_date: '2026-01-01T00:00:00Z'
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const triggers = await adapter.getTriggers('mydb', 'dbo');
      expect(triggers).toHaveLength(1);
      expect(triggers[0].name).toBe('trg_multi');
      expect(triggers[0].event).toBe('INSERT');
      expect(triggers[0].events).toEqual(['INSERT', 'UPDATE', 'DELETE']);
      expect(triggers[0].timing).toBe('AFTER');
    });

    it('identifies INSTEAD OF timing correctly', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            trigger_name: 'trg_view_upd',
            table_name: 'v_users',
            is_instead_of_trigger: 1,
            event_type: 'UPDATE',
            create_date: '2026-01-01T00:00:00Z'
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const triggers = await adapter.getTriggers('mydb', 'dbo');
      expect(triggers).toHaveLength(1);
      expect(triggers[0].timing).toBe('INSTEAD OF');
      expect(triggers[0].event).toBe('UPDATE');
    });
  });

  describe('getTrigger', () => {
    it('returns full definition with multiple events and extracted body', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            trigger_name: 'trg_orders_audit',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'INSERT',
            definition:
              'CREATE TRIGGER [dbo].[trg_orders_audit] ON [dbo].[orders] AFTER INSERT, UPDATE AS BEGIN SET NOCOUNT ON; END;',
            create_date: '2026-01-01T00:00:00Z'
          },
          {
            trigger_name: 'trg_orders_audit',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'UPDATE',
            definition:
              'CREATE TRIGGER [dbo].[trg_orders_audit] ON [dbo].[orders] AFTER INSERT, UPDATE AS BEGIN SET NOCOUNT ON; END;',
            create_date: '2026-01-01T00:00:00Z'
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const trigger = await adapter.getTrigger('mydb', 'trg_orders_audit', 'dbo');
      expect(trigger).toEqual({
        name: 'trg_orders_audit',
        event: 'INSERT',
        events: ['INSERT', 'UPDATE'],
        timing: 'AFTER',
        table: 'orders',
        isDisabled: false,
        body: 'SET NOCOUNT ON;',
        created: expect.any(String)
      });
    });

    it('handles encrypted trigger (NULL definition) without throwing an unhandled error', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            trigger_name: 'trg_encrypted',
            table_name: 'orders',
            is_instead_of_trigger: 0,
            event_type: 'INSERT',
            definition: null,
            create_date: '2026-01-01T00:00:00Z'
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      await expect(adapter.getTrigger('mydb', 'trg_encrypted', 'dbo')).rejects.toThrow(
        'Trigger "trg_encrypted" definition is encrypted and unavailable.'
      );
    });
  });

  describe('createTrigger', () => {
    it('creates trigger with multiple events and wrapped body', async () => {
      await adapter.createTrigger(
        'mydb',
        {
          name: 'trg_test',
          table: 'products',
          timing: 'AFTER',
          event: 'INSERT',
          events: ['INSERT', 'UPDATE'],
          body: 'SET NOCOUNT ON;\n-- inserted/updated'
        },
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER TRIGGER [dbo].[trg_test]\nON [dbo].[products]\nAFTER INSERT, UPDATE\nAS\nBEGIN\n  SET NOCOUNT ON;\n-- inserted/updated\nEND;',
        [],
        'mydb'
      );
    });

    it('supports INSTEAD OF timing and single event fallback', async () => {
      await adapter.createTrigger(
        'mydb',
        {
          name: 'trg_del',
          table: 'v_products',
          timing: 'INSTEAD OF',
          event: 'DELETE',
          body: 'BEGIN\n  UPDATE products SET deleted = 1;\nEND'
        },
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER TRIGGER [dbo].[trg_del]\nON [dbo].[v_products]\nINSTEAD OF DELETE\nAS\nBEGIN\n  UPDATE products SET deleted = 1;\nEND;',
        [],
        'mydb'
      );
    });
  });

  describe('updateTrigger', () => {
    it('renames trigger via sp_rename when oldName !== definition.name', async () => {
      vi.spyOn(adapter, 'beginTransaction').mockResolvedValue(undefined);
      vi.spyOn(adapter, 'commit').mockResolvedValue(undefined);
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            definition: 'CREATE TRIGGER trg_old_name ON products AFTER INSERT AS SELECT 1',
            is_disabled: false
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1
      });
      await adapter.updateTrigger(
        'mydb',
        'trg_old_name',
        {
          name: 'trg_new_name',
          table: 'products',
          timing: 'AFTER',
          event: 'INSERT',
          body: 'SET NOCOUNT ON;'
        },
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        "EXEC sp_rename N'[dbo].[trg_old_name]', N'trg_new_name', N'OBJECT';",
        [],
        'mydb'
      );
      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('CREATE OR ALTER TRIGGER [dbo].[trg_new_name]'),
        [],
        'mydb'
      );
    });
  });

  describe('dropTrigger', () => {
    it('executes DROP TRIGGER', async () => {
      await adapter.dropTrigger('mydb', 'trg_drop', 'dbo');
      expect(querySpy).toHaveBeenCalledWith('DROP TRIGGER [dbo].[trg_drop];', [], 'mydb');
    });
  });

  describe('enable/disable trigger', () => {
    it('enables trigger', async () => {
      await adapter.enableTrigger?.('mydb', 'trg_test', 'users', 'dbo');
      expect(querySpy).toHaveBeenCalledWith(
        'ENABLE TRIGGER [trg_test] ON [dbo].[users];',
        [],
        'mydb'
      );
    });

    it('disables trigger', async () => {
      await adapter.disableTrigger?.('mydb', 'trg_test', 'users', 'dbo');
      expect(querySpy).toHaveBeenCalledWith(
        'DISABLE TRIGGER [trg_test] ON [dbo].[users];',
        [],
        'mydb'
      );
    });
  });

  describe('setTriggerEnabled', () => {
    it('disables a trigger by schema-qualified name on the table it belongs to', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [{ table_name: 'invoice', table_schema: 'app' }],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: [],
        sql: ''
      } as never);
      await adapter.setTriggerEnabled('db', 'trg_no_pk_guard', false, 'app');
      const sql = querySpy.mock.calls[1][0] as string;
      expect(sql).toBe('DISABLE TRIGGER [app].[trg_no_pk_guard] ON [app].[invoice];');
    });

    it('enables it again', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [{ table_name: 't', table_schema: 'dbo' }],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: [],
        sql: ''
      } as never);
      await adapter.setTriggerEnabled('db', 'trg', true, 'dbo');
      expect(querySpy.mock.calls[1][0]).toBe('ENABLE TRIGGER [dbo].[trg] ON [dbo].[t];');
    });

    it('says so when the trigger is not in that schema, and runs nothing', async () => {
      await expect(adapter.setTriggerEnabled('db', 'nope', false, 'app')).rejects.toThrow(
        'Trigger "nope" not found in app'
      );
      expect(querySpy).toHaveBeenCalledTimes(1);
    });
  });

  it('reports a disabled trigger in the list and the definition', async () => {
    querySpy.mockResolvedValueOnce({
      rows: [
        {
          trigger_name: 'trg',
          table_name: 't',
          is_instead_of_trigger: 0,
          event_type: 'INSERT',
          is_disabled: 1,
          create_date: null
        }
      ],
      fields: [],
      affectedRows: 0,
      executionTimeMs: 1,
      messages: [],
      sql: ''
    } as never);
    const list = await adapter.getTriggers('db', 'dbo');
    expect(list[0].isDisabled).toBe(true);
  });
});
