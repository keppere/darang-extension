// ──────────────────────────────────────────────
// MSSQLAdapter — View management: getView, createOrReplaceView, dropView.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { resolvePhysicalDatabase, resolveSchema } from './MSSQLAdapter.schema';

export interface MSSQLAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

/**
 * Extracts the SELECT body from a T-SQL CREATE VIEW statement by locating the top-level
 * `AS` keyword that follows the view name/column list at parenthesis depth 0, ignoring
 * comments, string literals, bracketed identifiers, and subqueries/CTEs.
 */
export function extractViewBody(raw: string): string {
  let inLineComment = false;
  let blockCommentDepth = 0;
  let inString = false;
  let inBracket = false;
  let inDoubleQuote = false;
  let parenDepth = 0;
  let seenView = false;

  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i];
    const next = i + 1 < len ? raw[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        blockCommentDepth++;
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockCommentDepth--;
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (inString) {
      if (ch === "'" && next === "'") {
        i += 2;
      } else if (ch === "'") {
        inString = false;
        i++;
      } else {
        i++;
      }
      continue;
    }

    if (inBracket) {
      if (ch === ']' && next === ']') {
        i += 2;
      } else if (ch === ']') {
        inBracket = false;
        i++;
      } else {
        i++;
      }
      continue;
    }

    if (inDoubleQuote) {
      if (ch === '"' && next === '"') {
        i += 2;
      } else if (ch === '"') {
        inDoubleQuote = false;
        i++;
      } else {
        i++;
      }
      continue;
    }

    // Comments
    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      i += 2;
      continue;
    }

    // Literals and identifiers
    if (ch === "'") {
      inString = true;
      i++;
      continue;
    }
    if ((ch === 'N' || ch === 'n') && next === "'") {
      inString = true;
      i += 2;
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      i++;
      continue;
    }

    if (ch === '(') {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }

    // Keywords outside strings/comments/brackets/parens
    if (!seenView) {
      if (/^view\b/i.test(raw.slice(i))) {
        seenView = true;
        i += 4;
        continue;
      }
    } else if (parenDepth === 0) {
      if (/^as\b/i.test(raw.slice(i))) {
        const bodyStart = i + 2;
        let body = raw.slice(bodyStart).trim();
        body = body.replace(/\s+WITH\s+CHECK\s+OPTION\s*;?$/i, '');
        body = body.replace(/;+$/, '').trim();
        return body;
      }
    }

    i++;
  }

  return raw.trim();
}

export const mssqlAdapterViewMixin: MSSQLAdapterViewMixin = {
  async getView(
    this: MSSQLAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<ViewDefinition> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        v.name,
        s.name AS schema_name,
        m.definition,
        m.is_schema_bound,
        v.with_check_option
      FROM sys.views v
      JOIN sys.schemas s ON s.schema_id = v.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = v.object_id
      WHERE v.name = @__p1 AND s.name = @__p2;
    `;

    const res = await this.query<{
      name: string;
      schema_name: string;
      definition: string | null;
      is_schema_bound: boolean | number;
      with_check_option: boolean | number;
    }>(sql, [viewName, targetSchema], targetDb);

    const row = res.rows[0];
    if (!row) {
      throw new Error(`View "${viewName}" not found`);
    }

    if (row.definition === null || row.definition === undefined) {
      throw new Error(`View "${viewName}" definition is encrypted and unavailable.`);
    }

    const body = extractViewBody(row.definition);
    const checkOption = row.with_check_option ? 'CASCADED' : 'NONE';
    const schemaBinding = Boolean(row.is_schema_bound);

    return {
      name: viewName,
      body,
      checkOption,
      schemaBinding
    };
  },

  async createOrReplaceView(
    this: MSSQLAdapter,
    database: string,
    definition: ViewDefinition,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(targetSchema)}.${q(definition.name)}`;

    const withSchemabinding = definition.schemaBinding ? ' WITH SCHEMABINDING' : '';
    const cleanBody = definition.body.trim().replace(/;+$/, '');
    const checkOption =
      definition.checkOption && definition.checkOption !== 'NONE' ? '\nWITH CHECK OPTION' : '';

    const sql = `CREATE OR ALTER VIEW ${schemaAndName}${withSchemabinding} AS\n${cleanBody}${checkOption};`;
    await this.query(sql, [], targetDb);
  },

  async dropView(
    this: MSSQLAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(targetSchema)}.${q(viewName)}`;

    await this.query(`DROP VIEW ${schemaAndName};`, [], targetDb);
  }
};
