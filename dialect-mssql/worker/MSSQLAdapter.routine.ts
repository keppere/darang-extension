// ──────────────────────────────────────────────
// MSSQLAdapter — Stored routine (procedure & function) management.
// ──────────────────────────────────────────────

import type { FunctionInfo, FunctionDefinition } from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { rewriteToCreateOrAlter } from '@ext/dialect-mssql/shared/mssqlRoutineDdl';

export { rewriteToCreateOrAlter };
import { resolvePhysicalDatabase, resolveSchema } from './MSSQLAdapter.schema';

export interface MSSQLAdapterRoutineMixin {
  getProcedures(database: string, schema?: string): Promise<FunctionInfo[]>;
  getProcedure(
    database: string,
    procName: string,
    schema?: string,
    argTypes?: string
  ): Promise<FunctionDefinition>;
  createOrReplaceProcedure(database: string, definition: string, schema?: string): Promise<void>;
  dropProcedure(database: string, procName: string, schema?: string): Promise<void>;

  getFunctions(database: string, schema?: string): Promise<FunctionInfo[]>;
  getFunction(
    database: string,
    funcName: string,
    schema?: string,
    argTypes?: string
  ): Promise<FunctionDefinition>;
  createOrReplaceFunction(database: string, definition: string, schema?: string): Promise<void>;
  dropFunction(database: string, funcName: string, schema?: string): Promise<void>;
}

interface ParamRow {
  object_id: number;
  parameter_id: number;
  name: string;
  type_name: string;
  is_output: boolean | number;
}

function buildArgList(params: ParamRow[]): string {
  return params
    .filter(p => p.parameter_id >= 1)
    .sort((a, b) => a.parameter_id - b.parameter_id)
    .map(p => {
      const out = p.is_output ? ' OUTPUT' : '';
      return `${p.name} ${p.type_name || ''}${out}`.trim();
    })
    .join(', ');
}

export const mssqlAdapterRoutineMixin: MSSQLAdapterRoutineMixin = {
  async getProcedures(
    this: MSSQLAdapter,
    database: string,
    schema?: string
  ): Promise<FunctionInfo[]> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const procsSql = `
      SELECT
        o.object_id,
        o.name,
        s.name AS schema_name,
        o.type,
        m.definition
      FROM sys.objects o
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
      WHERE o.type IN ('P', 'PC')
        AND s.name = @__p1
      ORDER BY o.name;
    `;

    const paramsSql = `
      SELECT
        p.object_id,
        p.parameter_id,
        p.name,
        TYPE_NAME(p.user_type_id) AS type_name,
        p.is_output
      FROM sys.parameters p
      JOIN sys.objects o ON o.object_id = p.object_id
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      WHERE o.type IN ('P', 'PC')
        AND s.name = @__p1
      ORDER BY p.object_id, p.parameter_id;
    `;

    const [procsRes, paramsRes] = await Promise.all([
      this.query<{
        object_id: number;
        name: string;
        schema_name: string;
        type: string;
        definition: string | null;
      }>(procsSql, [targetSchema], targetDb),
      this.query<ParamRow>(paramsSql, [targetSchema], targetDb)
    ]);

    const paramsByObject = new Map<number, ParamRow[]>();
    for (const p of paramsRes.rows) {
      let list = paramsByObject.get(p.object_id);
      if (!list) {
        list = [];
        paramsByObject.set(p.object_id, list);
      }
      list.push(p);
    }

    return procsRes.rows.map(r => {
      const isClr = r.type.trim() === 'PC';
      const rawDef = r.definition;
      const def = isClr
        ? '-- [CLR procedure: cannot be edited as T-SQL]'
        : rawDef === null
          ? '-- [Definition is encrypted and unavailable]'
          : rawDef;

      return {
        name: r.name,
        language: isClr ? 'clr' : 'tsql',
        returnType: 'void',
        argTypes: buildArgList(paramsByObject.get(r.object_id) ?? []),
        definition: def
      };
    });
  },

  async getProcedure(
    this: MSSQLAdapter,
    database: string,
    procName: string,
    schema?: string,
    _argTypes?: string
  ): Promise<FunctionDefinition> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        o.object_id,
        o.name,
        s.name AS schema_name,
        o.type,
        m.definition
      FROM sys.objects o
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
      WHERE o.type IN ('P', 'PC')
        AND o.name = @__p1
        AND s.name = @__p2;
    `;

    const res = await this.query<{
      object_id: number;
      name: string;
      schema_name: string;
      type: string;
      definition: string | null;
    }>(sql, [procName, targetSchema], targetDb);

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Procedure "${procName}" not found`);
    }

    const isClr = row.type.trim() === 'PC';
    if (isClr) {
      return {
        name: procName,
        argTypes: '',
        returnType: 'void',
        language: 'clr',
        definition: '-- [CLR procedure: cannot be edited as T-SQL]'
      };
    }

    if (row.definition === null || row.definition === undefined) {
      throw new Error(`Procedure "${procName}" definition is encrypted and unavailable.`);
    }

    const paramsSql = `
      SELECT
        p.object_id,
        p.parameter_id,
        p.name,
        TYPE_NAME(p.user_type_id) AS type_name,
        p.is_output
      FROM sys.parameters p
      WHERE p.object_id = @__p1
      ORDER BY p.parameter_id;
    `;
    const paramsRes = await this.query<ParamRow>(paramsSql, [row.object_id], targetDb);

    return {
      name: procName,
      argTypes: buildArgList(paramsRes.rows),
      returnType: 'void',
      language: 'tsql',
      definition: row.definition
    };
  },

  async createOrReplaceProcedure(
    this: MSSQLAdapter,
    database: string,
    definition: string,
    _schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const ddl = rewriteToCreateOrAlter(definition, 'PROCEDURE');
    await this.query(ddl, [], targetDb);
  },

  async dropProcedure(
    this: MSSQLAdapter,
    database: string,
    procName: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP PROCEDURE IF EXISTS ${q(targetSchema)}.${q(procName)};`, [], targetDb);
  },

  async getFunctions(
    this: MSSQLAdapter,
    database: string,
    schema?: string
  ): Promise<FunctionInfo[]> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const funcsSql = `
      SELECT
        o.object_id,
        o.name,
        s.name AS schema_name,
        o.type,
        m.definition
      FROM sys.objects o
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
      WHERE o.type IN ('FN', 'IF', 'TF', 'FS', 'FT')
        AND s.name = @__p1
      ORDER BY o.name;
    `;

    const paramsSql = `
      SELECT
        p.object_id,
        p.parameter_id,
        p.name,
        TYPE_NAME(p.user_type_id) AS type_name,
        p.is_output
      FROM sys.parameters p
      JOIN sys.objects o ON o.object_id = p.object_id
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      WHERE o.type IN ('FN', 'IF', 'TF', 'FS', 'FT')
        AND s.name = @__p1
      ORDER BY p.object_id, p.parameter_id;
    `;

    const [funcsRes, paramsRes] = await Promise.all([
      this.query<{
        object_id: number;
        name: string;
        schema_name: string;
        type: string;
        definition: string | null;
      }>(funcsSql, [targetSchema], targetDb),
      this.query<ParamRow>(paramsSql, [targetSchema], targetDb)
    ]);

    const paramsByObject = new Map<number, ParamRow[]>();
    for (const p of paramsRes.rows) {
      let list = paramsByObject.get(p.object_id);
      if (!list) {
        list = [];
        paramsByObject.set(p.object_id, list);
      }
      list.push(p);
    }

    return funcsRes.rows.map(r => {
      const type = r.type.trim();
      const isClr = type === 'FS' || type === 'FT';
      const isTableValued = type === 'IF' || type === 'TF' || type === 'FT';
      const params = paramsByObject.get(r.object_id) ?? [];
      const returnParam = params.find(p => p.parameter_id === 0);
      const returnType = isTableValued ? 'TABLE' : returnParam?.type_name || 'void';

      const rawDef = r.definition;
      const def = isClr
        ? '-- [CLR function: cannot be edited as T-SQL]'
        : rawDef === null
          ? '-- [Definition is encrypted and unavailable]'
          : rawDef;

      return {
        name: r.name,
        language: isClr ? 'clr' : 'tsql',
        returnType,
        argTypes: buildArgList(params),
        definition: def
      };
    });
  },

  async getFunction(
    this: MSSQLAdapter,
    database: string,
    funcName: string,
    schema?: string,
    _argTypes?: string
  ): Promise<FunctionDefinition> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        o.object_id,
        o.name,
        s.name AS schema_name,
        o.type,
        m.definition
      FROM sys.objects o
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
      WHERE o.type IN ('FN', 'IF', 'TF', 'FS', 'FT')
        AND o.name = @__p1
        AND s.name = @__p2;
    `;

    const res = await this.query<{
      object_id: number;
      name: string;
      schema_name: string;
      type: string;
      definition: string | null;
    }>(sql, [funcName, targetSchema], targetDb);

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Function "${funcName}" not found`);
    }

    const type = row.type.trim();
    const isClr = type === 'FS' || type === 'FT';
    const isTableValued = type === 'IF' || type === 'TF' || type === 'FT';

    const paramsSql = `
      SELECT
        p.object_id,
        p.parameter_id,
        p.name,
        TYPE_NAME(p.user_type_id) AS type_name,
        p.is_output
      FROM sys.parameters p
      WHERE p.object_id = @__p1
      ORDER BY p.parameter_id;
    `;
    const paramsRes = await this.query<ParamRow>(paramsSql, [row.object_id], targetDb);
    const returnParam = paramsRes.rows.find(p => p.parameter_id === 0);
    const returnType = isTableValued ? 'TABLE' : returnParam?.type_name || 'void';

    if (isClr) {
      return {
        name: funcName,
        argTypes: buildArgList(paramsRes.rows),
        returnType,
        language: 'clr',
        definition: '-- [CLR function: cannot be edited as T-SQL]'
      };
    }

    if (row.definition === null || row.definition === undefined) {
      throw new Error(`Function "${funcName}" definition is encrypted and unavailable.`);
    }

    return {
      name: funcName,
      argTypes: buildArgList(paramsRes.rows),
      returnType,
      language: 'tsql',
      definition: row.definition
    };
  },

  async createOrReplaceFunction(
    this: MSSQLAdapter,
    database: string,
    definition: string,
    _schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const ddl = rewriteToCreateOrAlter(definition, 'FUNCTION');
    await this.query(ddl, [], targetDb);
  },

  async dropFunction(
    this: MSSQLAdapter,
    database: string,
    funcName: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP FUNCTION IF EXISTS ${q(targetSchema)}.${q(funcName)};`, [], targetDb);
  }
};
