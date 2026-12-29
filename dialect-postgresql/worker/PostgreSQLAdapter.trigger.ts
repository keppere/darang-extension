// ──────────────────────────────────────────────
// PostgreSQLAdapter — Trigger management.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

/** A PostgreSQL trigger: `level` (row or statement) is not part of the shared definition. */
type PgTriggerDefinition = TriggerDefinition & { level?: 'ROW' | 'STATEMENT' };

export interface PostgreSQLAdapterTriggerMixin {
  getTriggers(database: string, schema?: string): Promise<TriggerInfo[]>;
  getTrigger(
    database: string,
    triggerName: string,
    schema?: string,
    table?: string
  ): Promise<PgTriggerDefinition>;
  createTrigger(database: string, definition: PgTriggerDefinition, schema?: string): Promise<void>;
  dropTrigger(
    database: string,
    triggerName: string,
    schema?: string,
    table?: string
  ): Promise<void>;
  updateTrigger(
    database: string,
    oldName: string,
    definition: PgTriggerDefinition,
    schema?: string
  ): Promise<void>;
}

/** Fold an `UPDATE OF col, …` list into a trigger event string. `UPDATE OF` only qualifies the
 *  UPDATE event, so for a multi-event trigger (`INSERT OR UPDATE`) only that token gets the list. */
function withUpdateOfColumns(
  event: string,
  cols: string[] | undefined,
  q: (n: string) => string
): string {
  if (!cols || cols.length === 0) return event;
  const list = cols.map(q).join(', ');
  return event.replace(/\bUPDATE\b(?!\s+OF)/i, `UPDATE OF ${list}`);
}

export const postgresqlAdapterTriggerMixin: PostgreSQLAdapterTriggerMixin = {
  async getTriggers(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<TriggerInfo[]> {
    const sql = `
      SELECT
        trg.tgname AS name,
        trg.tgtype::integer AS tgtype,
        tbl.relname AS table
      FROM pg_trigger trg
      JOIN pg_class tbl ON trg.tgrelid = tbl.oid
      JOIN pg_namespace ns ON tbl.relnamespace = ns.oid
      WHERE ns.nspname = $1 AND NOT trg.tgisinternal
    `;
    const result = await this.query<{ name: string; tgtype: number; table: string }>(
      sql,
      [schema],
      database
    );
    return result.rows.map(r => {
      const type = r.tgtype;
      // Bitmasks: ROW=1, BEFORE=2, INSERT=4, DELETE=8, UPDATE=16, TRUNCATE=32, INSTEAD_OF=64
      let timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF' = 'AFTER';
      if ((type & 2) !== 0) timing = 'BEFORE';
      else if ((type & 64) !== 0) timing = 'INSTEAD OF';

      // Map events
      const events: string[] = [];
      if ((type & 4) !== 0) events.push('INSERT');
      if ((type & 8) !== 0) events.push('DELETE');
      if ((type & 16) !== 0) events.push('UPDATE');
      if ((type & 32) !== 0) events.push('TRUNCATE');
      const eventStr = events.join(' OR ') || 'INSERT';

      return {
        name: r.name,
        event: eventStr as TriggerInfo['event'],
        timing,
        table: r.table
      };
    });
  },

  async getTrigger(
    this: PostgreSQLAdapter,
    database: string,
    triggerName: string,
    schema: string = 'public',
    table?: string
  ): Promise<PgTriggerDefinition> {
    const sql = `
      SELECT
        trg.tgname AS name,
        trg.tgtype::integer AS tgtype,
        tbl.relname AS table,
        pg_get_triggerdef(trg.oid) AS definition,
        (
          SELECT array_agg(att.attname::text ORDER BY u.ord)
          FROM unnest(string_to_array(trg.tgattr::text, ' ')) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute att
            ON att.attrelid = trg.tgrelid AND att.attnum = NULLIF(u.attnum, '')::int2
        ) AS update_of_columns
      FROM pg_trigger trg
      JOIN pg_class tbl ON trg.tgrelid = tbl.oid
      JOIN pg_namespace ns ON tbl.relnamespace = ns.oid
      WHERE ns.nspname = $1 AND trg.tgname = $2 AND ($3::text IS NULL OR tbl.relname = $3)
    `;
    const result = await this.query<{
      name: string;
      tgtype: number;
      table: string;
      definition: string;
      update_of_columns: string[] | null;
    }>(sql, [schema, triggerName, table ?? null], database);
    const row = result.rows[0];
    if (!row) throw new Error(`Trigger ${triggerName} not found`);

    const type = row.tgtype;
    let timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF' = 'AFTER';
    if ((type & 2) !== 0) timing = 'BEFORE';
    else if ((type & 64) !== 0) timing = 'INSTEAD OF';

    const events: string[] = [];
    if ((type & 4) !== 0) events.push('INSERT');
    if ((type & 8) !== 0) events.push('DELETE');
    if ((type & 16) !== 0) events.push('UPDATE');
    if ((type & 32) !== 0) events.push('TRUNCATE');
    const eventStr = events.join(' OR ') || 'INSERT';

    const rawDef = row.definition;

    // Parse condition (WHEN clause) and function call/body from pg_get_triggerdef
    // Example: CREATE TRIGGER my_trigger BEFORE INSERT ON my_table FOR EACH ROW WHEN (new.val > 0) EXECUTE FUNCTION my_func()
    // Let's capture the WHEN clause expression if present
    let condition = '';
    const whenMatch = rawDef.match(/WHEN\s+\((.+?)\)\s+EXECUTE\s+/i);
    if (whenMatch) {
      condition = whenMatch[1];
    }

    // Get trigger level: STATEMENT vs ROW
    const isStatement = rawDef.toUpperCase().includes('FOR EACH STATEMENT');
    const level = isStatement ? 'STATEMENT' : 'ROW';

    // Body contains the action (typically EXECUTE FUNCTION/PROCEDURE ...)
    const match = rawDef.match(/(?:EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+.*)$/i);
    const body = match ? match[0] : rawDef;

    return {
      name: row.name,
      event: eventStr as TriggerInfo['event'],
      timing,
      table: row.table,
      body,
      // We will extend TriggerDefinition with these values if possible, or embed them cleanly
      condition,
      level,
      updateOfColumns: row.update_of_columns ?? undefined
    };
  },

  async createTrigger(
    this: PostgreSQLAdapter,
    database: string,
    definition: PgTriggerDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    try {
      await this.dropTrigger(database, definition.name, schema);
    } catch {
      /* ignore */
    }
    const schemaAndTable = `${q(schema)}.${q(definition.table)}`;
    const trgLevel = definition.level === 'STATEMENT' ? 'FOR EACH STATEMENT' : 'FOR EACH ROW';
    const whenClause =
      definition.condition && definition.condition.trim() ? `WHEN (${definition.condition}) ` : '';
    const event = withUpdateOfColumns(definition.event, definition.updateOfColumns, q);
    const sql = `CREATE TRIGGER ${q(definition.name)} ${definition.timing} ${event} ON ${schemaAndTable} ${trgLevel} ${whenClause}${definition.body}`;
    await this.query(sql, [], database);
  },

  async dropTrigger(
    this: PostgreSQLAdapter,
    database: string,
    triggerName: string,
    schema: string = 'public',
    table?: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const { rows } = await this.query<{ table: string }>(
      `SELECT tbl.relname AS table
         FROM pg_trigger trg
         JOIN pg_class tbl ON trg.tgrelid = tbl.oid
         JOIN pg_namespace ns ON tbl.relnamespace = ns.oid
        WHERE ns.nspname = $1 AND trg.tgname = $2 AND ($3::text IS NULL OR tbl.relname = $3)
        LIMIT 1`,
      [schema, triggerName, table ?? null],
      database
    );
    if (!rows[0]) return;
    await this.query(
      `DROP TRIGGER IF EXISTS ${q(triggerName)} ON ${q(schema)}.${q(rows[0].table)}`,
      [],
      database
    );
  },

  async updateTrigger(
    this: PostgreSQLAdapter,
    database: string,
    oldName: string,
    definition: PgTriggerDefinition,
    schema: string = 'public'
  ): Promise<void> {
    await this.beginTransaction(database);
    if (database && this.physicalDatabases.has(database)) {
      this.currentDatabase = database;
    }
    try {
      await this.dropTrigger(database, oldName, schema);
      const q = (n: string) => this.quoteIdentifier(n);
      const schemaAndTable = `${q(schema)}.${q(definition.table)}`;
      const trgLevel = definition.level === 'STATEMENT' ? 'FOR EACH STATEMENT' : 'FOR EACH ROW';
      const whenClause =
        definition.condition && definition.condition.trim()
          ? `WHEN (${definition.condition}) `
          : '';
      const event = withUpdateOfColumns(definition.event, definition.updateOfColumns, q);
      const sql = `CREATE TRIGGER ${q(definition.name)} ${definition.timing} ${event} ON ${schemaAndTable} ${trgLevel} ${whenClause}${definition.body}`;
      await this.query(sql, [], database);
      await this.commit();
    } catch (err) {
      await this.rollback();
      throw err;
    }
  }
};
