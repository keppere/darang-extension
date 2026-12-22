import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MSSQLAdapter } from './MSSQLAdapter';
import { extractViewBody } from './MSSQLAdapter.view';

describe('MSSQLAdapter.view', () => {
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

  describe('extractViewBody', () => {
    it('extracts simple view body after AS', () => {
      const sql = 'CREATE VIEW [dbo].[active_users] AS SELECT id, name FROM users;';
      expect(extractViewBody(sql)).toBe('SELECT id, name FROM users');
    });

    it('extracts body with schema-qualified name and column list', () => {
      const sql =
        'CREATE VIEW [sales].[v_customers] (id, full_name) AS SELECT id, name FROM customers;';
      expect(extractViewBody(sql)).toBe('SELECT id, name FROM customers');
    });

    it('does not get confused by AS inside CTE or comments', () => {
      const sql = `/* View definition AS comment */
-- Another line comment AS well
CREATE OR ALTER VIEW [dbo].[my_cte_view]
AS
WITH user_cte AS (
  SELECT id, first_name AS fname FROM users
)
SELECT * FROM user_cte;`;
      expect(extractViewBody(sql)).toBe(
        'WITH user_cte AS (\n  SELECT id, first_name AS fname FROM users\n)\nSELECT * FROM user_cte'
      );
    });

    it('strips trailing WITH CHECK OPTION and trailing semicolon', () => {
      const sql =
        'CREATE VIEW [dbo].[v] WITH SCHEMABINDING AS SELECT id FROM dbo.items WITH CHECK OPTION;';
      expect(extractViewBody(sql)).toBe('SELECT id FROM dbo.items');
    });
  });

  describe('getView', () => {
    it('returns view definition with extracted body and check option', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            name: 'v_users',
            schema_name: 'dbo',
            definition: 'CREATE VIEW [dbo].[v_users] AS SELECT id, email FROM users;',
            is_schema_bound: 0,
            with_check_option: 0
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const res = await adapter.getView('mydb', 'v_users', 'dbo');
      expect(res).toEqual({
        name: 'v_users',
        body: 'SELECT id, email FROM users',
        checkOption: 'NONE',
        schemaBinding: false
      });
      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('FROM sys.views'),
        ['v_users', 'dbo'],
        'mydb'
      );
    });

    it('handles view with WITH SCHEMABINDING and WITH CHECK OPTION', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            name: 'v_bound',
            schema_name: 'sales',
            definition:
              'CREATE VIEW [sales].[v_bound] WITH SCHEMABINDING AS SELECT id FROM sales.orders WITH CHECK OPTION;',
            is_schema_bound: 1,
            with_check_option: 1
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const res = await adapter.getView('mydb', 'v_bound', 'sales');
      expect(res).toEqual({
        name: 'v_bound',
        body: 'SELECT id FROM sales.orders',
        checkOption: 'CASCADED',
        schemaBinding: true
      });
    });

    it('handles encrypted view (NULL definition) without throwing an unhandled error', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            name: 'v_secret',
            schema_name: 'dbo',
            definition: null,
            is_schema_bound: 0,
            with_check_option: 0
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      await expect(adapter.getView('mydb', 'v_secret', 'dbo')).rejects.toThrow(
        'View "v_secret" definition is encrypted and unavailable.'
      );
    });

    it('throws not found error when view does not exist', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      await expect(adapter.getView('mydb', 'nonexistent', 'dbo')).rejects.toThrow(
        'View "nonexistent" not found'
      );
    });
  });

  describe('createOrReplaceView', () => {
    it('executes CREATE OR ALTER VIEW with schema binding and check option', async () => {
      await adapter.createOrReplaceView(
        'mydb',
        {
          name: 'v_orders',
          body: 'SELECT order_id, total FROM dbo.orders',
          schemaBinding: true,
          checkOption: 'CASCADED'
        },
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER VIEW [dbo].[v_orders] WITH SCHEMABINDING AS\nSELECT order_id, total FROM dbo.orders\nWITH CHECK OPTION;',
        [],
        'mydb'
      );
    });

    it('executes plain CREATE OR ALTER VIEW without options', async () => {
      await adapter.createOrReplaceView(
        'mydb',
        {
          name: 'v_simple',
          body: 'SELECT 1 AS num;'
        },
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER VIEW [dbo].[v_simple] AS\nSELECT 1 AS num;',
        [],
        'mydb'
      );
    });
  });

  describe('dropView', () => {
    it('executes DROP VIEW with bracketed schema and view name', async () => {
      await adapter.dropView('mydb', 'v_old', 'dbo');
      expect(querySpy).toHaveBeenCalledWith('DROP VIEW [dbo].[v_old];', [], 'mydb');
    });
  });
});
