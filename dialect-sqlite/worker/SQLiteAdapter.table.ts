// ──────────────────────────────────────────────
// SQLiteAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type { IndexDefinition, TableDefinition } from '@shared/types/query.types';
import type { SQLiteAdapter } from './SQLiteAdapter';
import {
  buildTableColumnLines,
  buildTableOptions
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';
import { errorMessage } from '@shared/utils/errors';

export interface SQLiteAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

/**
 * `CREATE [UNIQUE] INDEX` for one non-primary {@link IndexDefinition},
 * including per-column `DESC` and a partial-index `WHERE` predicate. An entry marked in
 * `idx.expressions[i]` is emitted verbatim (an expression index); every other entry is quoted
 * as an identifier.
 */
function buildIndexSql(tableName: string, idx: IndexDefinition): string {
  const unique = idx.unique ? 'UNIQUE ' : '';
  const cols = idx.columns
    .map((c, i) => {
      const name = idx.expressions?.[i] ? c : `"${c.replace(/"/g, '""')}"`;
      return idx.descending?.[i] ? `${name} DESC` : name;
    })
    .join(', ');
  const where = idx.predicate?.trim() ? ` WHERE ${idx.predicate.trim()}` : '';
  return `CREATE ${unique}INDEX IF NOT EXISTS "${idx.name}" ON "${tableName}" (${cols})${where}`;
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

export const sqliteAdapterTableMixin: SQLiteAdapterTableMixin = {
  async createTable(
    this: SQLiteAdapter,
    _database: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();
    const lines = [...buildTableColumnLines(definition), ...buildConstraintLines(definition)];

    const sql =
      `CREATE TABLE IF NOT EXISTS "${definition.name}" (\n  ${lines.join(',\n  ')}\n)` +
      buildTableOptions(definition);
    db.prepare(sql).run();

    // Create non-PK indexes
    for (const idx of definition.indexes ?? []) {
      if (idx.isPrimary) continue;
      db.prepare(buildIndexSql(definition.name, idx)).run();
    }
  },

  async dropTable(
    this: SQLiteAdapter,
    _database: string,
    table: string,
    _schema?: string
  ): Promise<void> {
    this.requireDb().prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  },

  /**
   * SQLite doesn't support ALTER TABLE ... DROP/MODIFY COLUMN, so we rebuild the table:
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
   *
   * All in a single transaction: if trigger replay fails, the whole edit rolls back rather than
   * silently losing a trigger.
   */
  async editTable(
    this: SQLiteAdapter,
    _database: string,
    oldName: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();

    // The column-rebuild strategy below is meaningless for a virtual table (it has no real
    // schema of its own — it's `CREATE VIRTUAL TABLE … USING <module>`). Block it with a clear
    // message rather than corrupting the module's shadow tables.
    const oldTable = (await this.getTables(_database)).find(t => t.name === oldName);
    if (oldTable?.isVirtual) {
      throw new Error(
        `"${oldName}" is a virtual table (USING ${oldTable.virtualModule ?? '?'}). ` +
          `Its structure can't be edited here — drop and recreate it with CREATE VIRTUAL TABLE.`
      );
    }

    // Gather old state up front (all reads, no side effects) via the existing public methods,
    // rather than re-implementing raw PRAGMA/sqlite_master queries — mirrors how Postgres/MySQL's
    // editTable already fetch old-state before building DDL.
    const allTriggers = await this.getTriggers(_database);
    const triggersOnTable = allTriggers.filter(t => t.table === oldName);

    // Renaming the table itself (not just editing its columns) can't be made safe for other
    // tables' foreign keys: SQLite only rewrites REFERENCES clauses on a same-name rename, and
    // this rebuild necessarily drops-and-recreates the real name rather than renaming it in
    // place. Block it instead of silently orphaning those other tables' foreign keys.
    if (definition.name !== oldName) {
      const otherTables = (await this.getTables(_database)).filter(
        t => t.type === 'table' && t.name !== oldName
      );

      const referencingTables: string[] = [];
      for (const other of otherTables) {
        const fks = await this.getForeignKeys(_database, other.name);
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

      // A table's triggers are captured verbatim (including their "ON <table>" clause) and
      // replayed after the rebuild. Rewriting that clause to follow a rename would mean
      // regex-editing arbitrary captured DDL text, which is fragile (quoting styles, brackets,
      // comments). Block the rename instead — safer than risking a mis-rewritten trigger.
      if (triggersOnTable.length > 0) {
        throw new Error(
          `Cannot rename table "${oldName}" to "${definition.name}": it has ` +
            `${triggersOnTable.length} trigger(s) defined on it. Drop or recreate those ` +
            `triggers under the new name first.`
        );
      }
    }

    // The verbatim `CREATE TRIGGER …` text (straight from `sqlite_master`) to replay after the
    // rebuild — NOT via `getTrigger`, which now returns just the `BEGIN…END` action for the
    // editor. The migration needs the byte-exact original statement.
    const triggerDefs = (
      db
        .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`)
        .all(oldName) as { name: string; sql: string }[]
    ).filter(t => t.sql);

    const buildName = `__darang_new_${definition.name}_${Date.now()}`;

    db.transaction(() => {
      // 1. Pair existing columns with the new definition via originalName (not raw name
      //    matching), so a renamed column's data is carried across instead of dropped.
      const existingCols = (
        db.prepare(`PRAGMA table_info("${oldName}")`).all() as Array<{ name: string }>
      ).map(r => r.name);
      const newColByOriginal = new Map(definition.columns.map(c => [c.originalName ?? c.name, c]));
      const copyPairs = existingCols
        .map(oldColName => {
          const newCol = newColByOriginal.get(oldColName);
          return newCol && !newCol.isGenerated ? { oldColName, newColName: newCol.name } : null;
        })
        .filter((p): p is { oldColName: string; newColName: string } => p !== null);

      // 2. Create the new table under a temp name.
      const lines = [...buildTableColumnLines(definition), ...buildConstraintLines(definition)];
      db.prepare(
        `CREATE TABLE "${buildName}" (\n  ${lines.join(',\n  ')}\n)` + buildTableOptions(definition)
      ).run();

      // 3. Copy data using explicit old->new column lists, so renamed columns carry data across.
      if (copyPairs.length > 0) {
        const insertCols = copyPairs.map(p => `"${p.newColName}"`).join(', ');
        const selectCols = copyPairs.map(p => `"${p.oldColName}"`).join(', ');
        db.prepare(
          `INSERT INTO "${buildName}" (${insertCols}) SELECT ${selectCols} FROM "${oldName}"`
        ).run();
      }

      // 4. Drop the old table under its real name (a DROP, unlike a RENAME, does not trigger
      //    SQLite's "rewrite other tables' REFERENCES" behavior).
      db.prepare(`DROP TABLE "${oldName}"`).run();

      // 5. Rename the new table into its real name — the only rename of a "real" name in this
      //    sequence, and the name was already freed in step 4.
      db.prepare(`ALTER TABLE "${buildName}" RENAME TO "${definition.name}"`).run();

      // 6. Re-create indexes
      for (const idx of definition.indexes ?? []) {
        if (idx.isPrimary) continue;
        db.prepare(buildIndexSql(definition.name, idx)).run();
      }

      // 7. Replay triggers gathered before the transaction. Each `.body` is a complete, verbatim
      //    `CREATE TRIGGER ...` statement, so it can be re-executed directly. If a trigger can't
      //    be recreated (e.g. it referenced a column this same edit dropped), throw rather than
      //    swallow — we're still inside the transaction, so throwing rolls back the whole edit:
      //    better to fail the edit than silently lose a trigger.
      for (const trg of triggerDefs) {
        try {
          db.prepare(trg.sql).run();
        } catch (err) {
          throw new Error(
            `Table "${definition.name}" could not be altered: trigger "${trg.name}" could not ` +
              `be recreated (it likely references a column that was renamed or dropped in this ` +
              `edit): ${errorMessage(err)}. Fix or remove the trigger and try again.`
          );
        }
      }
    })();
  }
};
