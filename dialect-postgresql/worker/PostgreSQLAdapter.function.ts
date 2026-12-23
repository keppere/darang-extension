// ──────────────────────────────────────────────
// PostgreSQLAdapter — Functions & sequences (Postgres-specific).
// ──────────────────────────────────────────────

import type { FunctionInfo, FunctionDefinition, SequenceInfo } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

export interface PostgreSQLAdapterFunctionMixin {
  getFunctions(database: string, schema?: string): Promise<FunctionInfo[]>;
  getFunction(
    database: string,
    funcName: string,
    schema?: string,
    argTypes?: string
  ): Promise<FunctionDefinition>;
  createOrReplaceFunction(database: string, definition: string, schema?: string): Promise<void>;
  getProcedures(database: string, schema?: string): Promise<FunctionInfo[]>;
  getProcedure(
    database: string,
    procName: string,
    schema?: string,
    argTypes?: string
  ): Promise<FunctionDefinition>;
  getSequences(database: string, schema?: string): Promise<SequenceInfo[]>;
}

export const postgresqlAdapterFunctionMixin: PostgreSQLAdapterFunctionMixin = {
  async getFunctions(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<FunctionInfo[]> {
    const sql = `
      SELECT
        p.proname AS name,
        l.lanname AS language,
        pg_catalog.format_type(p.prorettype, NULL) AS return_type,
        pg_catalog.pg_get_function_arguments(p.oid) AS arg_types,
        CASE
          WHEN l.lanname IN ('c', 'internal') THEN NULL
          WHEN p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype THEN pg_catalog.pg_get_functiondef(p.oid)
          ELSE pg_catalog.pg_get_functiondef(p.oid)
        END AS definition
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      WHERE n.nspname = $1
        -- Exclude aggregates (crash pg_get_functiondef) and procedures (listed separately —
        -- see getProcedures — since CALL semantics and CREATE PROCEDURE DDL differ from functions)
        AND p.prokind NOT IN ('a', 'p')
        -- Exclude functions installed by an extension (pgcrypto, btree_gist, PostGIS, …) —
        -- hundreds of them would otherwise bury the handful the user actually wrote (P17).
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.objid = p.oid
            AND d.classid = 'pg_catalog.pg_proc'::regclass
            AND d.deptype = 'e'
        )
      ORDER BY p.proname
    `;
    const result = await this.query<{
      name: string;
      language: string;
      return_type: string;
      arg_types: string;
      definition: string | null;
    }>(sql, [schema], database);

    return result.rows.map(r => ({
      name: r.name,
      language: r.language,
      returnType: r.return_type,
      argTypes: r.arg_types,
      definition: r.definition || undefined
    }));
  },

  async getProcedures(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<FunctionInfo[]> {
    const sql = `
      SELECT
        p.proname AS name,
        l.lanname AS language,
        pg_catalog.pg_get_function_arguments(p.oid) AS arg_types,
        CASE WHEN l.lanname = 'c' THEN NULL ELSE pg_catalog.pg_get_functiondef(p.oid) END AS definition
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      WHERE n.nspname = $1 AND p.prokind = 'p'
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.objid = p.oid
            AND d.classid = 'pg_catalog.pg_proc'::regclass
            AND d.deptype = 'e'
        )
      ORDER BY p.proname
    `;
    const result = await this.query<{
      name: string;
      language: string;
      arg_types: string;
      definition: string | null;
    }>(sql, [schema], database);

    return result.rows.map(r => ({
      name: r.name,
      language: r.language,
      returnType: 'void',
      argTypes: r.arg_types,
      definition: r.definition || undefined
    }));
  },

  async getProcedure(
    this: PostgreSQLAdapter,
    database: string,
    procName: string,
    schema: string = 'public',
    argTypes?: string
  ): Promise<FunctionDefinition> {
    // Procedures are overloadable by argument types — when the caller knows which
    // overload it wants, match on the exact signature instead of taking LIMIT 1.
    const params: string[] = [schema, procName];
    let sigFilter = '';
    if (argTypes !== undefined) {
      params.push(argTypes);
      sigFilter = ' AND pg_catalog.pg_get_function_arguments(p.oid) = $3';
    }
    const sql = `
      SELECT
        p.proname AS name,
        l.lanname AS language,
        pg_catalog.pg_get_function_arguments(p.oid) AS arg_types,
        pg_catalog.pg_get_functiondef(p.oid) AS definition
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = 'p'${sigFilter}
      LIMIT 1
    `;
    const result = await this.query<{
      name: string;
      language: string;
      arg_types: string;
      definition: string;
    }>(sql, params, database);

    if (!result.rows.length) {
      throw new Error(`Procedure "${procName}" not found in schema "${schema}"`);
    }
    const r = result.rows[0];
    return {
      name: r.name,
      language: r.language,
      returnType: 'void',
      argTypes: r.arg_types,
      definition: r.definition
    };
  },

  async getFunction(
    this: PostgreSQLAdapter,
    database: string,
    funcName: string,
    schema: string = 'public',
    argTypes?: string
  ): Promise<FunctionDefinition> {
    // Functions are overloadable by argument types — when the caller knows which
    // overload it wants, match on the exact signature instead of taking LIMIT 1.
    const params: string[] = [schema, funcName];
    let sigFilter = '';
    if (argTypes !== undefined) {
      params.push(argTypes);
      sigFilter = ' AND pg_catalog.pg_get_function_arguments(p.oid) = $3';
    }
    const sql = `
      SELECT
        p.proname AS name,
        l.lanname AS language,
        pg_catalog.format_type(p.prorettype, NULL) AS return_type,
        pg_catalog.pg_get_function_arguments(p.oid) AS arg_types,
        pg_catalog.pg_get_functiondef(p.oid) AS definition
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      WHERE n.nspname = $1 AND p.proname = $2
        -- Match getFunctions: never resolve to an aggregate or a procedure
        AND p.prokind NOT IN ('a', 'p')${sigFilter}
      LIMIT 1
    `;
    const result = await this.query<{
      name: string;
      language: string;
      return_type: string;
      arg_types: string;
      definition: string;
    }>(sql, params, database);

    if (!result.rows.length) {
      throw new Error(`Function "${funcName}" not found in schema "${schema}"`);
    }
    const r = result.rows[0];
    return {
      name: r.name,
      language: r.language,
      returnType: r.return_type,
      argTypes: r.arg_types,
      definition: r.definition
    };
  },

  async createOrReplaceFunction(
    this: PostgreSQLAdapter,
    database: string,
    definition: string,
    _schema?: string
  ): Promise<void> {
    // definition is the full CREATE OR REPLACE FUNCTION ... SQL
    await this.query(definition, [], database);
  },

  async getSequences(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<SequenceInfo[]> {
    const sql = `
      SELECT
        sequence_name AS name,
        data_type AS data_type
      FROM information_schema.sequences
      WHERE sequence_schema = $1
      ORDER BY sequence_name
    `;
    const result = await this.query<{
      name: string;
      data_type: string;
    }>(sql, [schema], database);

    return result.rows.map(r => ({
      name: r.name,
      dataType: r.data_type
    }));
  }
};
