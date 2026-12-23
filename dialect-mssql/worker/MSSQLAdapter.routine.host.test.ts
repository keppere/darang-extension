import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MSSQLAdapter } from './MSSQLAdapter';
import { rewriteToCreateOrAlter } from './MSSQLAdapter.routine';

describe('MSSQLAdapter.routine', () => {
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

  describe('rewriteToCreateOrAlter', () => {
    it('is idempotent against the spacing SQL Server stores: a header it already widened stays the same width', () => {
      // SQL Server keeps both spaces around the removed "OR ALTER": a stored header has 3 spaces where 1 stood.
      expect(rewriteToCreateOrAlter('CREATE   PROCEDURE dbo.p AS SELECT 1', 'PROCEDURE')).toBe(
        'CREATE OR ALTER PROCEDURE dbo.p AS SELECT 1'
      );
      expect(rewriteToCreateOrAlter('CREATE     PROCEDURE dbo.p AS SELECT 1', 'PROCEDURE')).toBe(
        'CREATE OR ALTER   PROCEDURE dbo.p AS SELECT 1'
      );
    });

    it('keeps a line break between CREATE and the keyword as it was', () => {
      expect(rewriteToCreateOrAlter('CREATE\nPROCEDURE dbo.p AS SELECT 1', 'PROCEDURE')).toBe(
        'CREATE OR ALTER\nPROCEDURE dbo.p AS SELECT 1'
      );
    });

    it('rewrites CREATE PROCEDURE to CREATE OR ALTER PROCEDURE', () => {
      const ddl = 'CREATE PROCEDURE [dbo].[new_proc]\n  @id INT\nAS BEGIN SET NOCOUNT ON; END';
      expect(rewriteToCreateOrAlter(ddl, 'PROCEDURE')).toBe(
        'CREATE OR ALTER PROCEDURE [dbo].[new_proc]\n  @id INT\nAS BEGIN SET NOCOUNT ON; END'
      );
    });

    it('rewrites CREATE PROC shorthand', () => {
      const ddl = 'CREATE PROC my_proc AS BEGIN SELECT 1; END';
      expect(rewriteToCreateOrAlter(ddl, 'PROCEDURE')).toBe(
        'CREATE OR ALTER PROC my_proc AS BEGIN SELECT 1; END'
      );
    });

    it('rewrites CREATE FUNCTION to CREATE OR ALTER FUNCTION', () => {
      const ddl = 'CREATE FUNCTION [dbo].[get_val](@id INT) RETURNS INT AS BEGIN RETURN @id; END';
      expect(rewriteToCreateOrAlter(ddl, 'FUNCTION')).toBe(
        'CREATE OR ALTER FUNCTION [dbo].[get_val](@id INT) RETURNS INT AS BEGIN RETURN @id; END'
      );
    });

    it('leaves CREATE OR ALTER DDL completely untouched', () => {
      const ddl =
        'CREATE OR ALTER PROCEDURE [dbo].[existing_proc]\n  @id INT\nAS\nBEGIN\n  SET NOCOUNT ON;\nEND';
      expect(rewriteToCreateOrAlter(ddl, 'PROCEDURE')).toBe(ddl);
    });

    it('handles leading comments before CREATE', () => {
      const ddl = `/* Multi-line doc
   mentioning CREATE PROCEDURE inside comment */
-- Another comment
CREATE PROCEDURE [dbo].[doc_proc] AS BEGIN SELECT 1; END`;
      expect(rewriteToCreateOrAlter(ddl, 'PROCEDURE')).toContain(
        'CREATE OR ALTER PROCEDURE [dbo].[doc_proc]'
      );
    });
  });

  describe('getProcedures', () => {
    it('lists procedures with parameters', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM sys.objects')) {
          return {
            rows: [
              {
                object_id: 101,
                name: 'sp_sync_user',
                schema_name: 'dbo',
                type: 'P',
                definition: 'CREATE PROCEDURE sp_sync_user ...'
              },
              {
                object_id: 102,
                name: 'sp_clr_worker',
                schema_name: 'dbo',
                type: 'PC',
                definition: null
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        if (sql.includes('FROM sys.parameters')) {
          return {
            rows: [
              {
                object_id: 101,
                parameter_id: 1,
                name: '@user_id',
                type_name: 'int',
                is_output: 0
              },
              {
                object_id: 101,
                parameter_id: 2,
                name: '@status',
                type_name: 'nvarchar',
                is_output: 1
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, messages: [] };
      });

      const procs = await adapter.getProcedures('mydb', 'dbo');
      expect(procs).toHaveLength(2);
      expect(procs[0]).toEqual({
        name: 'sp_sync_user',
        language: 'tsql',
        returnType: 'void',
        argTypes: '@user_id int, @status nvarchar OUTPUT',
        definition: 'CREATE PROCEDURE sp_sync_user ...'
      });
      expect(procs[1]).toEqual({
        name: 'sp_clr_worker',
        language: 'clr',
        returnType: 'void',
        argTypes: '',
        definition: '-- [CLR procedure: cannot be edited as T-SQL]'
      });
    });

    it('handles encrypted procedure (NULL definition)', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM sys.objects')) {
          return {
            rows: [
              {
                object_id: 201,
                name: 'sp_secret',
                schema_name: 'dbo',
                type: 'P',
                definition: null
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, messages: [] };
      });

      const procs = await adapter.getProcedures('mydb', 'dbo');
      expect(procs).toHaveLength(1);
      expect(procs[0].definition).toBe('-- [Definition is encrypted and unavailable]');
    });
  });

  describe('getProcedure', () => {
    it('returns full procedure definition and arguments', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM sys.objects')) {
          return {
            rows: [
              {
                object_id: 101,
                name: 'sp_test',
                schema_name: 'dbo',
                type: 'P',
                definition: 'CREATE PROCEDURE [dbo].[sp_test] @val INT AS BEGIN SELECT @val; END'
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        if (sql.includes('FROM sys.parameters')) {
          return {
            rows: [
              {
                object_id: 101,
                parameter_id: 1,
                name: '@val',
                type_name: 'int',
                is_output: 0
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, messages: [] };
      });

      const proc = await adapter.getProcedure('mydb', 'sp_test', 'dbo');
      expect(proc).toEqual({
        name: 'sp_test',
        argTypes: '@val int',
        returnType: 'void',
        language: 'tsql',
        definition: 'CREATE PROCEDURE [dbo].[sp_test] @val INT AS BEGIN SELECT @val; END'
      });
    });

    it('handles encrypted procedure (NULL definition) by throwing descriptive error', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            object_id: 101,
            name: 'sp_enc',
            schema_name: 'dbo',
            type: 'P',
            definition: null
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      await expect(adapter.getProcedure('mydb', 'sp_enc', 'dbo')).rejects.toThrow(
        'Procedure "sp_enc" definition is encrypted and unavailable.'
      );
    });

    it('returns read-only definition for CLR procedure', async () => {
      querySpy.mockResolvedValueOnce({
        rows: [
          {
            object_id: 102,
            name: 'sp_clr',
            schema_name: 'dbo',
            type: 'PC',
            definition: null
          }
        ],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        messages: []
      });

      const proc = await adapter.getProcedure('mydb', 'sp_clr', 'dbo');
      expect(proc.language).toBe('clr');
      expect(proc.definition).toBe('-- [CLR procedure: cannot be edited as T-SQL]');
    });
  });

  describe('createOrReplaceProcedure', () => {
    it('rewrites leading CREATE to CREATE OR ALTER and executes', async () => {
      await adapter.createOrReplaceProcedure(
        'mydb',
        'CREATE PROCEDURE [dbo].[calc]\n  @a INT\nAS BEGIN SELECT @a * 2; END',
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER PROCEDURE [dbo].[calc]\n  @a INT\nAS BEGIN SELECT @a * 2; END',
        [],
        'mydb'
      );
    });

    it('leaves CREATE OR ALTER DDL untouched', async () => {
      const ddl = 'CREATE OR ALTER PROCEDURE [dbo].[calc]\n  @a INT\nAS BEGIN SELECT @a * 2; END';
      await adapter.createOrReplaceProcedure('mydb', ddl, 'dbo');
      expect(querySpy).toHaveBeenCalledWith(ddl, [], 'mydb');
    });
  });

  describe('dropProcedure', () => {
    it('executes DROP PROCEDURE IF EXISTS', async () => {
      await adapter.dropProcedure('mydb', 'my_proc', 'dbo');
      expect(querySpy).toHaveBeenCalledWith(
        'DROP PROCEDURE IF EXISTS [dbo].[my_proc];',
        [],
        'mydb'
      );
    });
  });

  describe('getFunctions & getFunction', () => {
    it('lists scalar and table-valued functions', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM sys.objects')) {
          return {
            rows: [
              {
                object_id: 301,
                name: 'fn_scalar',
                schema_name: 'dbo',
                type: 'FN',
                definition: 'CREATE FUNCTION fn_scalar...'
              },
              {
                object_id: 302,
                name: 'fn_table',
                schema_name: 'dbo',
                type: 'TF',
                definition: 'CREATE FUNCTION fn_table...'
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        if (sql.includes('FROM sys.parameters')) {
          return {
            rows: [
              {
                object_id: 301,
                parameter_id: 0,
                name: '',
                type_name: 'int',
                is_output: 0
              },
              {
                object_id: 301,
                parameter_id: 1,
                name: '@val',
                type_name: 'int',
                is_output: 0
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, messages: [] };
      });

      const funcs = await adapter.getFunctions('mydb', 'dbo');
      expect(funcs).toHaveLength(2);
      expect(funcs[0]).toEqual({
        name: 'fn_scalar',
        language: 'tsql',
        returnType: 'int',
        argTypes: '@val int',
        definition: 'CREATE FUNCTION fn_scalar...'
      });
      expect(funcs[1]).toEqual({
        name: 'fn_table',
        language: 'tsql',
        returnType: 'TABLE',
        argTypes: '',
        definition: 'CREATE FUNCTION fn_table...'
      });
    });

    it('getFunction returns single function definition', async () => {
      querySpy.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM sys.objects')) {
          return {
            rows: [
              {
                object_id: 301,
                name: 'fn_add',
                schema_name: 'dbo',
                type: 'FN',
                definition:
                  'CREATE FUNCTION [dbo].[fn_add](@x INT) RETURNS INT AS BEGIN RETURN @x + 1; END'
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        if (sql.includes('FROM sys.parameters')) {
          return {
            rows: [
              {
                object_id: 301,
                parameter_id: 0,
                name: '',
                type_name: 'int',
                is_output: 0
              },
              {
                object_id: 301,
                parameter_id: 1,
                name: '@x',
                type_name: 'int',
                is_output: 0
              }
            ],
            fields: [],
            affectedRows: 0,
            executionTimeMs: 1,
            messages: []
          };
        }
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, messages: [] };
      });

      const fn = await adapter.getFunction('mydb', 'fn_add', 'dbo');
      expect(fn).toEqual({
        name: 'fn_add',
        argTypes: '@x int',
        returnType: 'int',
        language: 'tsql',
        definition: 'CREATE FUNCTION [dbo].[fn_add](@x INT) RETURNS INT AS BEGIN RETURN @x + 1; END'
      });
    });

    it('createOrReplaceFunction rewrites CREATE to CREATE OR ALTER', async () => {
      await adapter.createOrReplaceFunction(
        'mydb',
        'CREATE FUNCTION [dbo].[fn_square](@x INT) RETURNS INT AS BEGIN RETURN @x * @x; END',
        'dbo'
      );

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE OR ALTER FUNCTION [dbo].[fn_square](@x INT) RETURNS INT AS BEGIN RETURN @x * @x; END',
        [],
        'mydb'
      );
    });

    it('dropFunction executes DROP FUNCTION IF EXISTS', async () => {
      await adapter.dropFunction('mydb', 'fn_old', 'dbo');
      expect(querySpy).toHaveBeenCalledWith('DROP FUNCTION IF EXISTS [dbo].[fn_old];', [], 'mydb');
    });
  });
});
