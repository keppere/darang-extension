// ──────────────────────────────────────────────
// MySQLAdapter — Stored routine (function & procedure) management.
//
// MySQL/MariaDB routines are listed from information_schema.ROUTINES, their full DDL comes from
// SHOW CREATE {FUNCTION|PROCEDURE}, and save is a drop-then-create (MySQL has no CREATE OR REPLACE
// for routines) run through queryCompound so the BEGIN…;…END body survives. Save captures the
// prior DDL first and best-effort restores it if the new definition fails to compile.
// ──────────────────────────────────────────────

import type { FunctionInfo, FunctionDefinition, QueryResult } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { errorMessage } from '@shared/utils/errors';

type RoutineKind = 'FUNCTION' | 'PROCEDURE';

export interface MySQLAdapterRoutineMixin {
  getFunctions(database: string): Promise<FunctionInfo[]>;
  getFunction(database: string, funcName: string): Promise<FunctionDefinition>;
  createOrReplaceFunction(database: string, definition: string): Promise<void>;
  dropFunction(database: string, funcName: string): Promise<void>;
  getProcedures(database: string): Promise<FunctionInfo[]>;
  getProcedure(database: string, procName: string): Promise<FunctionDefinition>;
  createOrReplaceProcedure(database: string, definition: string): Promise<void>;
  dropProcedure(database: string, procName: string): Promise<void>;
}

/**
 * Best-effort read of the routine name from `CREATE [DEFINER = x] {FUNCTION|PROCEDURE} [`db`.]`name`(`.
 * Comments are stripped first so a `-- CREATE FUNCTION …` docstring can't derail it. Returns '' when
 * no clause is found (caller then skips the pre-drop and lets CREATE surface the parse error).
 */
export function parseRoutineName(ddl: string): string {
  const clean = ddl
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .replace(/#.*$/gm, '');
  // The optional DEFINER clause takes many hand-written shapes — `` `user`@`host` ``,
  // `'user name'@'localhost'`, `CURRENT_USER`, spaces around `=`/`@` — so match it lazily up to
  // the FUNCTION/PROCEDURE keyword rather than trying to model every quoting variant. `.` never
  // crosses a newline, and the DEFINER clause is always single-line.
  const m = clean.match(
    /\bCREATE\b(?:\s+OR\s+REPLACE)?(?:\s+DEFINER\s*=\s*.*?)?\s+(?:FUNCTION|PROCEDURE)\s+(?:`(?:[^`]|``)+`|[\w$]+)\s*\.\s*(`(?:[^`]|``)+`|[\w$]+)|\bCREATE\b(?:\s+OR\s+REPLACE)?(?:\s+DEFINER\s*=\s*.*?)?\s+(?:FUNCTION|PROCEDURE)\s+(`(?:[^`]|``)+`|[\w$]+)\s*\(/i
  );
  const raw = m?.[1] ?? m?.[2] ?? '';
  return raw.replace(/^`|`$/g, '').replace(/``/g, '`');
}

/** Groups information_schema.PARAMETERS rows into a `p1 INT, p2 VARCHAR(20)` style signature per
 *  routine. Ordinal position 0 is a function's RETURN type (skipped here). */
function buildSignatures(
  rows: { routine: string; pos: number; mode: string | null; pname: string | null; dtype: string }[]
): Map<string, string> {
  const byRoutine = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!byRoutine.has(r.routine)) byRoutine.set(r.routine, []);
    byRoutine.get(r.routine)!.push(r);
  }
  const out = new Map<string, string>();
  for (const [routine, params] of byRoutine) {
    const sig = params
      .filter(p => p.pos >= 1)
      .sort((a, b) => a.pos - b.pos)
      .map(p => {
        const mode = p.mode && p.mode.toUpperCase() !== 'IN' ? `${p.mode.toUpperCase()} ` : '';
        return `${mode}${p.pname ?? ''} ${p.dtype}`.trim();
      })
      .join(', ');
    out.set(routine, sig);
  }
  return out;
}

async function listRoutines(
  self: MySQLAdapter,
  database: string,
  kind: RoutineKind,
  /** When set, restrict both queries to this one routine — used when loading a single
   *  definition, so opening an editor doesn't scan every routine in the schema. */
  only?: string
): Promise<FunctionInfo[]> {
  const nameFilter = only ? ' AND ROUTINE_NAME = ?' : '';
  const specificFilter = only ? ' AND SPECIFIC_NAME = ?' : '';
  const [routines, params] = await Promise.all([
    self.query<{ name: string; returnType: string | null }>(
      `SELECT ROUTINE_NAME as name, DTD_IDENTIFIER as returnType
       FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ?${nameFilter}
       ORDER BY ROUTINE_NAME`,
      only ? [database, kind, only] : [database, kind]
    ),
    self.query<{
      routine: string;
      pos: number;
      mode: string | null;
      pname: string | null;
      dtype: string;
    }>(
      `SELECT SPECIFIC_NAME as routine, ORDINAL_POSITION as pos, PARAMETER_MODE as mode,
              PARAMETER_NAME as pname, DTD_IDENTIFIER as dtype
       FROM information_schema.PARAMETERS
       WHERE SPECIFIC_SCHEMA = ? AND ROUTINE_TYPE = ?${specificFilter}`,
      only ? [database, kind, only] : [database, kind]
    )
  ]);

  const sigs = buildSignatures(params.rows);
  return routines.rows.map(r => ({
    name: r.name,
    language: 'sql',
    returnType: kind === 'FUNCTION' ? (r.returnType ?? '') : 'void',
    argTypes: sigs.get(r.name) ?? '',
    definition: undefined
  }));
}

async function getRoutine(
  self: MySQLAdapter,
  database: string,
  name: string,
  kind: RoutineKind
): Promise<FunctionDefinition> {
  const q = (n: string) => self.quoteIdentifier(n);
  const ddlColumn = kind === 'FUNCTION' ? 'Create Function' : 'Create Procedure';
  const result = (await self.query(`SHOW CREATE ${kind} ${q(database)}.${q(name)}`)) as QueryResult<
    Record<string, string>
  >;
  const definition = result.rows[0]?.[ddlColumn] ?? '';
  if (!definition) {
    throw new Error(`${kind === 'FUNCTION' ? 'Function' : 'Procedure'} "${name}" not found`);
  }

  const list = await listRoutines(self, database, kind, name);
  const info = list.find(r => r.name === name);

  return {
    name,
    argTypes: info?.argTypes ?? '',
    returnType: info?.returnType ?? (kind === 'FUNCTION' ? '' : 'void'),
    language: 'sql',
    definition
  };
}

/** Drop-then-create with best-effort restore of the prior definition on failure. */
async function saveRoutine(
  self: MySQLAdapter,
  database: string,
  kind: RoutineKind,
  ddl: string
): Promise<void> {
  const q = (n: string) => self.quoteIdentifier(n);
  const name = parseRoutineName(ddl);
  const ddlColumn = kind === 'FUNCTION' ? 'Create Function' : 'Create Procedure';

  let priorDdl: string | null = null;
  if (name) {
    try {
      const existing = (await self.query(
        `SHOW CREATE ${kind} ${q(database)}.${q(name)}`
      )) as QueryResult<Record<string, string>>;
      priorDdl = existing.rows[0]?.[ddlColumn] ?? null;
    } catch {
      /* routine doesn't exist yet — nothing to restore */
    }
    await self.query(`DROP ${kind} IF EXISTS ${q(database)}.${q(name)}`);
  }

  try {
    await self.queryCompound(ddl, database);
  } catch (err) {
    if (priorDdl) {
      try {
        await self.queryCompound(priorDdl, database);
      } catch (restoreErr) {
        // Both the new definition and the rollback failed — the routine is now gone. Surface
        // that plainly rather than letting the caller assume only the save was rejected.
        const oMsg = errorMessage(err);
        const rMsg = errorMessage(restoreErr);
        throw new Error(
          `Failed to save ${kind.toLowerCase()} "${name}" (${oMsg}) and could not restore its ` +
            `prior definition (${rMsg}). The ${kind.toLowerCase()} has been dropped and must be ` +
            `recreated manually from: \n\n${priorDdl}`
        );
      }
    }
    throw err;
  }
}

export const mysqlAdapterRoutineMixin: MySQLAdapterRoutineMixin = {
  getFunctions(this: MySQLAdapter, database: string): Promise<FunctionInfo[]> {
    return listRoutines(this, database, 'FUNCTION');
  },

  getFunction(this: MySQLAdapter, database: string, funcName: string): Promise<FunctionDefinition> {
    return getRoutine(this, database, funcName, 'FUNCTION');
  },

  createOrReplaceFunction(this: MySQLAdapter, database: string, definition: string): Promise<void> {
    return saveRoutine(this, database, 'FUNCTION', definition);
  },

  async dropFunction(this: MySQLAdapter, database: string, funcName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP FUNCTION IF EXISTS ${q(database)}.${q(funcName)}`);
  },

  getProcedures(this: MySQLAdapter, database: string): Promise<FunctionInfo[]> {
    return listRoutines(this, database, 'PROCEDURE');
  },

  getProcedure(
    this: MySQLAdapter,
    database: string,
    procName: string
  ): Promise<FunctionDefinition> {
    return getRoutine(this, database, procName, 'PROCEDURE');
  },

  createOrReplaceProcedure(
    this: MySQLAdapter,
    database: string,
    definition: string
  ): Promise<void> {
    return saveRoutine(this, database, 'PROCEDURE', definition);
  },

  async dropProcedure(this: MySQLAdapter, database: string, procName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP PROCEDURE IF EXISTS ${q(database)}.${q(procName)}`);
  }
};
