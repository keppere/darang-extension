// ──────────────────────────────────────────────
// MySQLAdapter — Schema inspection: databases, tables, columns, indexes, foreign keys, check
// constraints, primary keys.
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition,
  QueryResult,
  ViewDefinition,
  TriggerDefinition,
  SequenceInfo
} from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { parseMysqlColumnType, quoteText } from '../shared/mysqlColumnDdl';
import {
  readColumnAttributes,
  readColumnDefault,
  readFulltextParsers,
  readMysqlExpression,
  readOnUpdate
} from './mysqlCatalog';

const log = rootLog.child('mysql');

export interface MySQLAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  formatBytes(bytes: number): string;
  getTables(database: string): Promise<TableInfo[]>;
  getSequences(database: string, schema?: string): Promise<SequenceInfo[]>;
  getColumns(database: string, table: string): Promise<ColumnInfo[]>;
  getCheckConstraints(database: string, table: string): Promise<CheckConstraintDefinition[]>;
  getIndexes(database: string, table: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string): Promise<ForeignKeyInfo[]>;
  getPrimaryKeys(database: string, table: string): Promise<string[]>;
}

interface IndexRow {
  indexName: string;
  /** NULL for an expression. */
  columnName: string | null;
  nonUnique: number;
  indexType: string;
  subPart: number | null;
  COLLATION?: string | null;
  EXPRESSION?: string | null;
  IS_VISIBLE?: string;
  IGNORED?: string;
  INDEX_COMMENT?: string;
}

/** One index from its rows, a row per key part. What is the same for every part is left out. */
function readIndex(rows: IndexRow[], parser?: string): IndexInfo {
  const [first] = rows;
  const prefixLengths = rows.map(r => (r.subPart != null ? Number(r.subPart) : null));
  const descending = rows.map(r => r.COLLATION === 'D');
  const expressions = rows.map(r => r.columnName === null);
  const options = [
    ...(parser ? [`WITH PARSER \`${parser}\``] : []),
    ...(first.INDEX_COMMENT ? [`COMMENT ${quoteText(first.INDEX_COMMENT)}`] : []),
    ...(first.IS_VISIBLE === 'NO' ? ['INVISIBLE'] : []),
    ...(first.IGNORED === 'YES' ? ['IGNORED'] : [])
  ];
  return {
    name: first.indexName,
    columns: rows.map(r => r.columnName ?? readMysqlExpression(r.EXPRESSION ?? '')),
    unique: first.nonUnique === 0,
    type: first.indexType,
    ...(prefixLengths.some(p => p != null) && { prefixLengths }),
    ...(descending.some(Boolean) && { descending }),
    ...(expressions.some(Boolean) && { expressions }),
    ...(options.length > 0 && { createOptions: options.join(' ') })
  };
}

export const mysqlAdapterSchemaMixin: MySQLAdapterSchemaMixin = {
  async getDatabases(this: MySQLAdapter): Promise<string[]> {
    const result = await this.query<{ Database: string }>('SHOW DATABASES');
    return result.rows.map(r => r.Database);
  },

  async getCollations(this: MySQLAdapter): Promise<string[]> {
    const result = await this.query<{ Collation: string }>('SHOW COLLATION');
    return result.rows.map(r => r.Collation).sort();
  },

  async createDatabase(this: MySQLAdapter, name: string, collation?: string): Promise<void> {
    const dbName = this.quoteIdentifier(name);
    let sql = `CREATE DATABASE ${dbName}`;
    if (collation) {
      sql += ` COLLATE ${this.quoteIdentifier(collation)}`;
    }
    await this.query(sql);
  },

  async dropDatabase(this: MySQLAdapter, name: string): Promise<void> {
    const dbName = this.quoteIdentifier(name);
    await this.query(`DROP DATABASE ${dbName}`);
  },

  async editDatabase(
    this: MySQLAdapter,
    oldName: string,
    newName: string,
    collation?: string
  ): Promise<void> {
    if (oldName === newName) {
      // Just altering properties
      if (collation) {
        await this.query(
          `ALTER DATABASE ${this.quoteIdentifier(oldName)} COLLATE ${this.quoteIdentifier(collation)}`
        );
      }
      return;
    }

    // "Renaming" a database in MySQL requires creating a new one, moving tables, recreating
    // views/triggers/events/routines, and dropping the old one.
    await this.createDatabase(newName, collation);

    // Captured outside the try so the catch block can restore them onto oldName on failure —
    // they get dropped from oldName before the table move even starts (see below).
    let triggerDefs: TriggerDefinition[] = [];

    try {
      // Triggers must be captured and dropped BEFORE moving tables: MySQL refuses RENAME TABLE
      // across databases for a table that still has triggers on it ("Trigger in wrong schema").
      const triggers = await this.getTriggers(oldName);
      triggerDefs = await Promise.all(triggers.map(trg => this.getTrigger(oldName, trg.name)));
      // Each new one goes behind the others of its event, so they are made in the order they run.
      triggerDefs.sort((a, b) => (a.actionOrder ?? 0) - (b.actionOrder ?? 0));
      for (const trg of triggers) {
        await this.dropTrigger(oldName, trg.name);
      }

      const tables = await this.getTables(oldName);
      const viewsToRecreate: ViewDefinition[] = [];

      for (const table of tables) {
        if (table.type === 'view') {
          const viewDef = await this.getView(oldName, table.name);
          viewsToRecreate.push(viewDef);
        } else {
          await this.query(
            `RENAME TABLE ${this.quoteIdentifier(oldName)}.${this.quoteIdentifier(table.name)} TO ${this.quoteIdentifier(newName)}.${this.quoteIdentifier(table.name)}`
          );
        }
      }

      // Recreate views in the new database
      for (const view of viewsToRecreate) {
        await this.createOrReplaceView(newName, view);
      }

      // Recreate triggers, now pointed at their (already-moved) tables in the new database
      for (const fullDef of triggerDefs) {
        await this.createTrigger(newName, fullDef);
      }

      // Migrate scheduled events (not table-bound, so no cross-database restriction applies)
      const events = await this.getEvents(oldName);
      for (const evt of events) {
        const fullDef = await this.getEvent(oldName, evt.name);
        await this.createEvent(newName, fullDef);
      }

      // Migrate stored routines. SHOW CREATE {FUNCTION|PROCEDURE} DDL references the routine by
      // bare name, so recreating it against newName is enough. Functions first — a procedure body
      // may call a function, not vice versa.
      const functions = await this.getFunctions(oldName);
      for (const fn of functions) {
        const fullDef = await this.getFunction(oldName, fn.name);
        await this.createOrReplaceFunction(newName, fullDef.definition);
      }
      const procedures = await this.getProcedures(oldName);
      for (const proc of procedures) {
        const fullDef = await this.getProcedure(oldName, proc.name);
        await this.createOrReplaceProcedure(newName, fullDef.definition);
      }

      await this.dropDatabase(oldName);
    } catch (err) {
      // Best-effort cleanup: move any tables already renamed into newName back to oldName,
      // restore any triggers already dropped from oldName, then drop the half-created newName
      // database, so a retry starts from a clean, fully-in-oldName state. This can't be a true
      // rollback — MySQL DDL isn't transactional across databases.
      try {
        const movedTables = await this.getTables(newName);
        for (const t of movedTables) {
          if (t.type !== 'view') {
            await bestEffort(
              this.query(
                `RENAME TABLE ${this.quoteIdentifier(newName)}.${this.quoteIdentifier(t.name)} TO ${this.quoteIdentifier(oldName)}.${this.quoteIdentifier(t.name)}`
              ),
              'move table back after failed database rename',
              log
            );
          }
        }
        for (const fullDef of triggerDefs) {
          await bestEffort(
            this.createTrigger(oldName, fullDef),
            'restore trigger after failed database rename',
            log
          );
        }
        await bestEffort(
          this.dropDatabase(newName),
          'drop half-created database after failed rename',
          log
        );
      } catch {
        /* cleanup is best-effort only; surface the original error below regardless */
      }

      throw new Error(
        `Failed to rename database: ${errorMessage(err)}. Attempted to move already-renamed ` +
          `tables back to "${oldName}" — verify manually before retrying.`
      );
    }
  },

  formatBytes(bytes: number): string {
    if (bytes === 0 || isNaN(bytes)) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    const floatVal = bytes / Math.pow(k, i);
    return `${parseFloat(floatVal.toFixed(1))} ${sizes[i]}`;
  },

  async getTables(this: MySQLAdapter, database: string): Promise<TableInfo[]> {
    const sql = `
      SELECT
        TABLE_NAME as name,
        TABLE_TYPE as type,
        TABLE_ROWS as rowCount,
        ENGINE as engine,
        TABLE_COLLATION as collation,
        TABLE_COMMENT as comment,
        ROW_FORMAT as rowFormat,
        CREATE_OPTIONS as createOptions,
        AUTO_INCREMENT as autoIncrementStart,
        (DATA_LENGTH + INDEX_LENGTH) as sizeBytes
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME
    `;
    const result = await this.query<{
      name: string;
      type: string;
      rowCount: number | null;
      engine: string | null;
      collation: string | null;
      comment: string;
      rowFormat: string | null;
      createOptions: string | null;
      autoIncrementStart: number | null;
      sizeBytes: number | null;
    }>(sql, [database]);

    return result.rows.map(r => {
      let charset: string | undefined;
      if (r.collation) {
        const parts = r.collation.split('_');
        charset = parts[0];
      }
      let rowFormat: TableInfo['rowFormat'] = undefined;
      if (r.rowFormat) {
        const rf = r.rowFormat.toUpperCase();
        if (['DYNAMIC', 'FIXED', 'COMPRESSED', 'REDUNDANT', 'COMPACT', 'PAGE'].includes(rf)) {
          rowFormat = rf as TableInfo['rowFormat'];
        }
      }
      let autoIncrementStart: string | undefined = undefined;
      if (r.autoIncrementStart !== null && r.autoIncrementStart !== undefined) {
        autoIncrementStart = r.autoIncrementStart.toString();
      }
      let type: TableInfo['type'] = 'table';
      if (r.type === 'VIEW') {
        type = 'view';
      } else if (r.type === 'SEQUENCE') {
        type = 'sequence';
      }
      return {
        name: r.name,
        type,
        rowCount: r.rowCount ?? undefined,
        comment: r.comment || undefined,
        engine: r.engine || undefined,
        collation: r.collation || undefined,
        charset,
        rowFormat,
        autoIncrementStart,
        tableOptions: r.type === 'SYSTEM VERSIONED' ? 'WITH SYSTEM VERSIONING' : undefined,
        size:
          r.sizeBytes !== null && r.sizeBytes !== undefined
            ? this.formatBytes(Number(r.sizeBytes))
            : undefined
      };
    });
  },

  async getSequences(
    this: MySQLAdapter,
    database: string,
    _schema?: string
  ): Promise<SequenceInfo[]> {
    if (!this.isMariaDB) return [];
    const sql = `
      SELECT TABLE_NAME as name
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'SEQUENCE'
      ORDER BY TABLE_NAME
    `;
    const res = await this.query<{ name: string }>(sql, [database], database);
    return res.rows.map(r => ({
      name: r.name,
      schema: database,
      dataType: 'bigint'
    }));
  },

  async getColumns(this: MySQLAdapter, database: string, table: string): Promise<ColumnInfo[]> {
    let result: QueryResult<{
      name: string;
      type: string;
      nullable: string;
      defaultValue: string | null;
      columnKey: string;
      extra: string;
      comment: string;
      generationExpression?: string;
      collation?: string;
      srid?: number | null;
    }>;

    // MariaDB keeps the CHECK of a column in the column's own definition.
    const columnChecks = new Map<string, string>();
    if (this.isMariaDB) {
      try {
        const checkResult = await this.query<{ name: string; checkClause: string; LEVEL?: string }>(
          `SELECT cc.CONSTRAINT_NAME as name, cc.CHECK_CLAUSE as checkClause, cc.*
           FROM information_schema.CHECK_CONSTRAINTS cc
           WHERE cc.CONSTRAINT_SCHEMA = ? AND cc.TABLE_NAME = ?`,
          [database, table]
        );
        for (const row of checkResult.rows) {
          // Named after its column; a server without LEVEL says no more than that.
          if (row.LEVEL !== 'Table') columnChecks.set(row.name, row.checkClause);
        }
      } catch (err) {
        log.warn('Could not read the CHECKs of the columns', { error: errorMessage(err) });
      }
    }

    try {
      const srsIdSelect = this.isMariaDB ? '' : ',\n          SRS_ID as srid';
      const sqlObj = `
        SELECT
          COLUMN_NAME as name,
          COLUMN_TYPE as type,
          IS_NULLABLE as nullable,
          COLUMN_DEFAULT as defaultValue,
          COLUMN_KEY as columnKey,
          EXTRA as extra,
          COLUMN_COMMENT as comment,
          GENERATION_EXPRESSION as generationExpression,
          COLLATION_NAME as collation${srsIdSelect}
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION
      `;
      result = await this.query(sqlObj, [database, table]);
    } catch {
      // Fallback query for older MySQL versions
      const sqlFallback = `
        SELECT
          COLUMN_NAME as name,
          COLUMN_TYPE as type,
          IS_NULLABLE as nullable,
          COLUMN_DEFAULT as defaultValue,
          COLUMN_KEY as columnKey,
          EXTRA as extra,
          COLUMN_COMMENT as comment
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION
      `;
      result = await this.query(sqlFallback, [database, table]);
    }

    return result.rows.map(r => {
      const isGenerated = !!(
        r.extra &&
        (r.extra.toLowerCase().includes('virtual generated') ||
          r.extra.toLowerCase().includes('stored generated'))
      );
      const generationType = isGenerated
        ? r.extra.toLowerCase().includes('stored')
          ? 'STORED'
          : 'VIRTUAL'
        : undefined;

      const extra = r.extra ?? '';
      const columnCheck = columnChecks.get(r.name);
      // MariaDB's JSON is a longtext with this collation and CHECK, which the type brings along.
      const isJson =
        r.type.toLowerCase() === 'longtext' &&
        r.collation === 'utf8mb4_bin' &&
        columnCheck === `json_valid(${this.quoteIdentifier(r.name)})`;
      const colType = isJson ? 'json' : r.type;
      const expression = r.generationExpression || undefined;

      return {
        name: r.name,
        type: colType,
        nullable: r.nullable === 'YES',
        defaultValue: readColumnDefault({ ...r, extra }, this.isMariaDB),
        isPrimaryKey: r.columnKey === 'PRI',
        isAutoIncrement: r.extra ? r.extra.toLowerCase().includes('auto_increment') : false,
        comment: r.comment || undefined,
        isUnique: r.columnKey === 'UNI',
        unsigned: parseMysqlColumnType(r.type).unsigned,
        isGenerated,
        generationExpression:
          expression && !this.isMariaDB ? readMysqlExpression(expression) : expression,
        generationType,
        collation: r.collation || undefined,
        srid: r.srid != null ? Number(r.srid) : undefined,
        onUpdate: readOnUpdate(extra),
        attributes: readColumnAttributes(extra, isJson ? undefined : columnCheck)
      };
    });
  },

  async getCheckConstraints(
    this: MySQLAdapter,
    database: string,
    table: string
  ): Promise<CheckConstraintDefinition[]> {
    try {
      // MariaDB's constraint names are unique in a table, MySQL's in a database. `cc.*` and `tc.*` because not every version has
      // LEVEL and ENFORCED.
      const sql = `
        SELECT
          tc.CONSTRAINT_NAME as name,
          cc.CHECK_CLAUSE as expression,
          ${this.isMariaDB ? 'cc.*' : 'tc.*'}
        FROM information_schema.TABLE_CONSTRAINTS tc
        JOIN information_schema.CHECK_CONSTRAINTS cc
          ON tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
          AND tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA
          ${this.isMariaDB ? 'AND tc.TABLE_NAME = cc.TABLE_NAME' : ''}
        WHERE tc.TABLE_SCHEMA = ?
          AND tc.TABLE_NAME = ?
          AND tc.CONSTRAINT_TYPE = 'CHECK'
      `;
      const result = await this.query<{
        name: string;
        expression: string;
        LEVEL?: string;
        ENFORCED?: string;
      }>(sql, [database, table]);
      return (
        result.rows
          // The CHECK of a column belongs to the column (`getColumns`), and so does the one of a JSON column.
          .filter(r => {
            if (!this.isMariaDB) return true;
            const m = String(r.expression)
              .trim()
              .match(/^json_valid\(\s*`?([^`()]+)`?\s*\)$/i);
            return r.LEVEL !== 'Column' && !(m && m[1] === r.name);
          })
          .map(r => ({
            name: r.name,
            expression: this.isMariaDB ? r.expression : readMysqlExpression(r.expression),
            enforced: r.ENFORCED !== 'NO'
          }))
      );
    } catch {
      return [];
    }
  },

  async getIndexes(this: MySQLAdapter, database: string, table: string): Promise<IndexInfo[]> {
    // `s.*` because EXPRESSION, IS_VISIBLE (MySQL 8) and IGNORED (MariaDB) are not in every server.
    const sql = `
      SELECT
        s.INDEX_NAME as indexName,
        s.COLUMN_NAME as columnName,
        s.NON_UNIQUE as nonUnique,
        s.INDEX_TYPE as indexType,
        s.SUB_PART as subPart,
        s.*
      FROM information_schema.STATISTICS s
      WHERE s.TABLE_SCHEMA = ? AND s.TABLE_NAME = ?
      ORDER BY s.INDEX_NAME, s.SEQ_IN_INDEX
    `;
    const result = await this.query<IndexRow>(sql, [database, table]);

    const rowsByIndex = new Map<string, IndexRow[]>();
    for (const row of result.rows) {
      const rows = rowsByIndex.get(row.indexName);
      if (rows) rows.push(row);
      else rowsByIndex.set(row.indexName, [row]);
    }

    let parsers = new Map<string, string>();
    if (result.rows.some(row => row.indexType === 'FULLTEXT')) {
      const created = await this.query<{ 'Create Table'?: string }>(
        `SHOW CREATE TABLE ${this.quoteIdentifier(database)}.${this.quoteIdentifier(table)}`
      );
      parsers = readFulltextParsers(created.rows[0]?.['Create Table'] ?? '');
    }
    return [...rowsByIndex.values()].map(rows => readIndex(rows, parsers.get(rows[0].indexName)));
  },

  async getForeignKeys(
    this: MySQLAdapter,
    database: string,
    table: string
  ): Promise<ForeignKeyInfo[]> {
    const sql = `
      SELECT
        kcu.CONSTRAINT_NAME as name,
        kcu.COLUMN_NAME as column_name,
        kcu.REFERENCED_TABLE_SCHEMA as referencedSchema,
        kcu.REFERENCED_TABLE_NAME as referencedTable,
        kcu.REFERENCED_COLUMN_NAME as referencedColumn,
        rc.UPDATE_RULE as onUpdate,
        rc.DELETE_RULE as onDelete
      FROM information_schema.KEY_COLUMN_USAGE kcu
      JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
        ON kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
        AND kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
        AND kcu.TABLE_NAME = rc.TABLE_NAME
      WHERE kcu.TABLE_SCHEMA = ?
        AND kcu.TABLE_NAME = ?
        AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
    `;
    const result = await this.query<{
      name: string;
      column_name: string;
      referencedSchema?: string;
      referencedTable: string;
      referencedColumn: string;
      onUpdate: string;
      onDelete: string;
    }>(sql, [database, table]);

    return result.rows.map(r => ({
      name: r.name,
      column: r.column_name,
      referencedTable: r.referencedTable,
      referencedColumn: r.referencedColumn,
      onUpdate: r.onUpdate,
      onDelete: r.onDelete,
      ...(r.referencedSchema &&
        r.referencedSchema !== database && { referencedSchema: r.referencedSchema })
    }));
  },

  /**
   * Fetch all PK column names for a table via information_schema.
   */
  async getPrimaryKeys(this: MySQLAdapter, database: string, table: string): Promise<string[]> {
    const sql = `
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_KEY = 'PRI'
      ORDER BY ORDINAL_POSITION
    `;
    const result = await this.query<{ COLUMN_NAME: string }>(sql, [database, table]);
    return result.rows.map(r => r.COLUMN_NAME);
  }
};
