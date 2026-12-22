// ──────────────────────────────────────────────
// D1Adapter — Table management: createTable, dropTable, editTable.
//
// Every statement built here is pure, param-free SQL text (identifiers/values are inlined via
// buildColumnDDL, never bound as `?` params), so multi-statement operations are sent as ONE
// `execute()` call wrapped in a literal `BEGIN TRANSACTION; ... COMMIT;` script — giving real
// SQLite-engine atomicity for the whole operation within that single HTTP round trip.
// ──────────────────────────────────────────────

import type { TableDefinition } from '@shared/types/query.types';
import type { D1Adapter } from './D1Adapter';
import {
  buildTableColumnLines,
  buildTableOptions
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';
import { errorMessage } from '@shared/utils/errors';

export interface D1AdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

/** Builds the FOREIGN KEY / CHECK constraint DDL lines shared by createTable and editTable. */
function buildConstraintLines(definition: TableDefinition): string[] {
  const lines: string[] = [];

  if (definition.foreignKeys && definition.foreignKeys.length > 0) {
    for (const fk of definition.foreignKeys) {
      if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
        const fkCols = fk.columns.map(c => `"${c}"`).join(', ');
        const refCols = fk.referencedColumns.map(c => `"${c}"`).join(', ');
        let fkLine = `CONSTRAINT "${fk.name}" FOREIGN KEY (${fkCols}) REFERENCES "${fk.referencedTable}" (${refCols})`;
        if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') fkLine += ` ON UPDATE ${fk.onUpdate}`;
        if (fk.onDelete && fk.onDelete !== 'NO ACTION') fkLine += ` ON DELETE ${fk.onDelete}`;
        lines.push(fkLine);
      }
    }
  }

  if (definition.checks && definition.checks.length > 0) {
    for (const chk of definition.checks) {
      if (chk.expression.trim() && chk.enforced !== false) {
        lines.push(`CONSTRAINT "${chk.name}" CHECK (${chk.expression})`);
      }
    }
  }

  return lines;
}

function buildIndexStatements(tableName: string, definition: TableDefinition): string[] {
  const stmts: string[] = [];
  for (const idx of definition.indexes ?? []) {
    if (idx.isPrimary) continue;
    const unique = idx.unique ? 'UNIQUE ' : '';
    const idxCols = idx.columns.map(c => `"${c}"`).join(', ');
    stmts.push(`CREATE ${unique}INDEX IF NOT EXISTS "${idx.name}" ON "${tableName}" (${idxCols})`);
  }
  return stmts;
}

export const d1AdapterTableMixin: D1AdapterTableMixin = {
  async createTable(
    this: D1Adapter,
    database: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const lines = [...buildTableColumnLines(definition), ...buildConstraintLines(definition)];
    const createStmt =
      `CREATE TABLE IF NOT EXISTS "${definition.name}" (\n  ${lines.join(',\n  ')}\n)` +
      buildTableOptions(definition);
    const indexStmts = buildIndexStatements(definition.name, definition);

    await this.execute(database, [createStmt, ...indexStmts].join(';\n'));
  },

  async dropTable(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, `DROP TABLE IF EXISTS "${table}"`);
  },

  /**
   * D1/SQLite doesn't support ALTER TABLE ... DROP/MODIFY COLUMN, so we rebuild the table —
   * same sequence as SQLiteAdapter.editTable, but expressed as one literal multi-statement
   * script (see file header) instead of a native `db.transaction()` callback, since D1 has no
   * local connection to hold a transaction open across separate calls:
   * 1. Create the new table under a temp name (never directly under oldName/definition.name)
   * 2. Copy data using explicit old->new column pairs (via originalName, so renames preserve data)
   * 3. Drop the old table under its real name
   * 4. Rename the temp table into the real name
   * 5. Re-create indexes, then replay triggers captured before step 3
   *
   * Order matters: SQLite auto-rewrites OTHER tables' FOREIGN KEY ... REFERENCES clauses to
   * follow a RENAME (but not a DROP). Renaming oldName away first — the old approach — caused
   * those rewritten references to end up pointing at a temp name that then got dropped,
   * permanently orphaning them. Freeing the real name via DROP (step 3) before the only rename
   * in this sequence (step 4, temp -> real) means nothing ever gets rewritten to a name that
   * won't exist afterward.
   *
   * Dropping the old table also auto-drops any triggers defined on it, so triggers are
   * snapshotted before the drop and replayed after the rebuild. Triggers are replayed from their
   * verbatim captured SQL, which still references the table by its OLD name — safe as long as
   * the table isn't also being renamed, which is why renaming a table that has triggers (or that
   * other tables reference via foreign key) is blocked below rather than attempted.
   */
  async editTable(
    this: D1Adapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    // Gather old state up front (all reads, no side effects).
    const allTriggers = await this.getTriggers(database);
    const triggersOnTable = allTriggers.filter(t => t.table === oldName);

    if (definition.name !== oldName) {
      const otherTables = (await this.getTables(database)).filter(
        t => t.type === 'table' && t.name !== oldName
      );

      const referencingTables: string[] = [];
      for (const other of otherTables) {
        const fks = await this.getForeignKeys(database, other.name);
        if (fks.some(fk => fk.referencedTable === oldName)) {
          referencingTables.push(other.name);
        }
      }

      if (referencingTables.length > 0) {
        throw new Error(
          `Cannot rename table "${oldName}" to "${definition.name}": ` +
            `${referencingTables.join(', ')} reference it via foreign key. ` +
            `Remove or update those foreign keys first.`
        );
      }

      if (triggersOnTable.length > 0) {
        throw new Error(
          `Cannot rename table "${oldName}" to "${definition.name}": it has ` +
            `${triggersOnTable.length} trigger(s) defined on it. Drop or recreate those ` +
            `triggers under the new name first.`
        );
      }
    }

    // Verbatim CREATE TRIGGER text (from sqlite_master) to replay after the rebuild — not via
    // getTrigger, which now returns just the action body for the editor.
    const [triggerSqlResult] = await this.execute(
      database,
      `SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`,
      [oldName]
    );
    const triggerSql = ((triggerSqlResult?.results ?? []) as Array<{ sql: string }>)
      .map(r => r.sql)
      .filter(Boolean);

    const [xinfoResult] = await this.execute(database, `PRAGMA table_info("${oldName}")`);
    const existingCols = ((xinfoResult?.results ?? []) as Array<{ name: string }>).map(r => r.name);
    const newColByOriginal = new Map(definition.columns.map(c => [c.originalName ?? c.name, c]));
    const copyPairs = existingCols
      .map(oldColName => {
        const newCol = newColByOriginal.get(oldColName);
        return newCol && !newCol.isGenerated ? { oldColName, newColName: newCol.name } : null;
      })
      .filter((p): p is { oldColName: string; newColName: string } => p !== null);

    const buildName = `__darang_new_${definition.name}_${Date.now()}`;

    const lines = [...buildTableColumnLines(definition), ...buildConstraintLines(definition)];
    const statements: string[] = [
      'BEGIN TRANSACTION',
      `CREATE TABLE "${buildName}" (\n  ${lines.join(',\n  ')}\n)` + buildTableOptions(definition)
    ];

    if (copyPairs.length > 0) {
      const insertCols = copyPairs.map(p => `"${p.newColName}"`).join(', ');
      const selectCols = copyPairs.map(p => `"${p.oldColName}"`).join(', ');
      statements.push(
        `INSERT INTO "${buildName}" (${insertCols}) SELECT ${selectCols} FROM "${oldName}"`
      );
    }

    statements.push(
      `DROP TABLE "${oldName}"`,
      `ALTER TABLE "${buildName}" RENAME TO "${definition.name}"`,
      ...buildIndexStatements(definition.name, definition),
      ...triggerSql,
      'COMMIT'
    );

    try {
      await this.execute(database, statements.join(';\n'));
    } catch (err) {
      throw new Error(
        `Table "${definition.name}" could not be altered: ${errorMessage(err)}. If a ` +
          `trigger failed to recreate (it likely references a column that was renamed or ` +
          `dropped in this edit), fix or remove the trigger and try again.`
      );
    }
  }
};
