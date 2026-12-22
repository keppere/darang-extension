import { describe, it, expect } from 'vitest';
import {
  parseCreateTriggerPrefix,
  stripOuterParens,
  buildCreateTriggerSql,
  extractTriggerActionBody,
  resolveTriggerDdl,
  parseCreateIndex,
  stripSqlComments,
  splitSqlLines,
  parseSQLiteDDLColumns,
  buildColumnDDL,
  buildTableColumnLines
} from './sqliteDdlParsing';
import type { ColumnDefinition, TableDefinition } from '@shared/types/query.types';

describe('parseCreateIndex', () => {
  it('parses columns, per-column DESC and the partial predicate', () => {
    const r = parseCreateIndex(
      `CREATE INDEX ix ON t (a, b DESC, lower(c)) WHERE (deleted_at IS NULL)`
    );
    expect(r.columns).toEqual(['a', 'b', 'lower(c)']);
    expect(r.descending).toEqual([false, true, false]);
    expect(r.predicate).toBe('deleted_at IS NULL');
  });

  it('handles a plain index with no predicate', () => {
    const r = parseCreateIndex(`CREATE UNIQUE INDEX ix ON t ("col a", "col b")`);
    expect(r.columns).toEqual(['col a', 'col b']);
    expect(r.descending).toEqual([false, false]);
    expect(r.predicate).toBeUndefined();
  });

  it('strips a trailing COLLATE', () => {
    const r = parseCreateIndex(`CREATE INDEX ix ON t (name COLLATE NOCASE DESC)`);
    expect(r.columns).toEqual(['name']);
    expect(r.descending).toEqual([true]);
  });
});

describe('parseCreateTriggerPrefix', () => {
  it('reads timing and event from the declaration, not the body', () => {
    // The body does an INSERT, but the trigger fires AFTER DELETE — the old
    // whole-text scan misreported this as an INSERT/AFTER trigger.
    const sql = `CREATE TRIGGER audit_del AFTER DELETE ON orders
      BEGIN
        INSERT INTO audit(action, id) VALUES ('delete', OLD.id);
      END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'AFTER', event: 'DELETE' });
  });

  it('defaults timing to AFTER when unspecified', () => {
    const sql = `CREATE TRIGGER t DELETE ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'AFTER', event: 'DELETE' });
  });

  it('recognises BEFORE', () => {
    const sql = `CREATE TRIGGER t BEFORE INSERT ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'BEFORE', event: 'INSERT' });
  });

  it('recognises INSTEAD OF on a view', () => {
    const sql = `CREATE TRIGGER v_ins INSTEAD OF INSERT ON my_view
      BEGIN
        INSERT INTO base_table(a) VALUES (NEW.a);
      END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({
      timing: 'INSTEAD OF',
      event: 'INSERT'
    });
  });

  it('is not fooled by the word "before" appearing in the body', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON x
      BEGIN
        SELECT 'this happens before that';
      END`;
    expect(parseCreateTriggerPrefix(sql).timing).toBe('AFTER');
  });

  it('captures UPDATE OF column list', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE OF "first name", salary ON emp
      BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({
      timing: 'AFTER',
      event: 'UPDATE',
      updateOfColumns: ['first name', 'salary']
    });
  });

  it('leaves updateOfColumns undefined for a bare UPDATE', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON emp BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql).updateOfColumns).toBeUndefined();
  });

  it('captures the WHEN guard with outer parens stripped', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON emp
      FOR EACH ROW WHEN (NEW.salary <> OLD.salary)
      BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql).whenCondition).toBe('NEW.salary <> OLD.salary');
  });

  it('does not corrupt a compound WHEN guard like (a) AND (b)', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON emp
      FOR EACH ROW WHEN (NEW.a > 1) AND (OLD.b < 2)
      BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql).whenCondition).toBe('(NEW.a > 1) AND (OLD.b < 2)');
  });

  it('leaves whenCondition undefined when there is no WHEN clause', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON emp BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql).whenCondition).toBeUndefined();
  });

  it('tolerates IF NOT EXISTS and a schema-qualified name', () => {
    const sql = `CREATE TRIGGER IF NOT EXISTS main.t BEFORE DELETE ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'BEFORE', event: 'DELETE' });
  });

  it('is not skewed by a trigger named after a keyword', () => {
    // The name is quoted "DELETE" but the trigger actually fires AFTER INSERT.
    const sql = `CREATE TRIGGER "DELETE" AFTER INSERT ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'AFTER', event: 'INSERT' });
  });

  it('is not skewed by a trigger name containing ON', () => {
    const sql = `CREATE TEMP TRIGGER "orders_on_insert" BEFORE INSERT ON orders BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'BEFORE', event: 'INSERT' });
  });

  it('captures the name and table (unquoted, schema stripped)', () => {
    const sql = `CREATE TRIGGER main."my trg" AFTER INSERT ON main."my tbl" BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ name: 'my trg', table: 'my tbl' });
  });

  it('does not split on BEGIN inside a WHEN string literal', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON tbl
      WHEN (NEW.name = 'the BEGIN of something')
      BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({
      timing: 'AFTER',
      event: 'UPDATE',
      whenCondition: "NEW.name = 'the BEGIN of something'"
    });
  });

  it('does not split UPDATE OF on the word "on" inside a quoted column name', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE OF "turned on", "logged on" ON emp BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql).updateOfColumns).toEqual(['turned on', 'logged on']);
  });

  it('handles CREATE TEMP TRIGGER (TEMP before TRIGGER)', () => {
    const sql = `CREATE TEMP TRIGGER t BEFORE INSERT ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({ timing: 'BEFORE', event: 'INSERT' });
  });

  it('handles a trigger literally named TEMP', () => {
    const sql = `CREATE TRIGGER TEMP BEFORE INSERT ON x BEGIN SELECT 1; END`;
    expect(parseCreateTriggerPrefix(sql)).toMatchObject({
      name: 'TEMP',
      timing: 'BEFORE',
      event: 'INSERT'
    });
  });

  it('falls back safely on empty input', () => {
    expect(parseCreateTriggerPrefix('')).toEqual({ timing: 'AFTER', event: 'INSERT' });
  });
});

describe('extractTriggerActionBody', () => {
  it('returns the BEGIN…END block from a full CREATE TRIGGER', () => {
    const sql = `CREATE TRIGGER t AFTER INSERT ON x FOR EACH ROW\nBEGIN\n  SELECT 1;\nEND`;
    expect(extractTriggerActionBody(sql)).toBe('BEGIN\n  SELECT 1;\nEND');
  });

  it('returns the single bare statement for a BEGIN-less trigger', () => {
    const sql = `CREATE TRIGGER t AFTER INSERT ON x FOR EACH ROW\n  INSERT INTO log(id) VALUES (NEW.id);`;
    expect(extractTriggerActionBody(sql)).toBe('INSERT INTO log(id) VALUES (NEW.id);');
  });

  it('skips a WHEN clause on a BEGIN-less trigger', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE OF a ON x WHEN (NEW.a <> OLD.a)\n  UPDATE y SET n = n + 1;`;
    expect(extractTriggerActionBody(sql)).toBe('UPDATE y SET n = n + 1;');
  });

  it('is not fooled by a keyword-shaped word inside the WHEN string literal', () => {
    const sql = `CREATE TRIGGER t AFTER UPDATE ON x WHEN (NEW.note = 'begin here')\n  DELETE FROM y;`;
    expect(extractTriggerActionBody(sql)).toBe('DELETE FROM y;');
  });
});

describe('resolveTriggerDdl', () => {
  const stored = `CREATE TRIGGER audit AFTER DELETE ON orders BEGIN INSERT INTO log VALUES (OLD.id); END`;

  it('runs a verbatim CREATE unchanged when the declaration still matches', () => {
    const def = {
      name: 'audit',
      table: 'orders',
      timing: 'AFTER' as const,
      event: 'DELETE' as const,
      body: stored
    };
    expect(resolveTriggerDdl(def)).toBe(stored);
  });

  it('rebuilds when the editor changed the timing', () => {
    const def = {
      name: 'audit',
      table: 'orders',
      timing: 'BEFORE' as const,
      event: 'DELETE' as const,
      body: stored
    };
    const out = resolveTriggerDdl(def);
    expect(out).toContain('CREATE TRIGGER "audit" BEFORE DELETE ON "orders" FOR EACH ROW');
    expect(out).toContain('BEGIN INSERT INTO log VALUES (OLD.id); END');
  });

  it('rebuilds when the editor renamed the trigger', () => {
    const def = {
      name: 'audit_v2',
      table: 'orders',
      timing: 'AFTER' as const,
      event: 'DELETE' as const,
      body: stored
    };
    expect(resolveTriggerDdl(def)).toContain('CREATE TRIGGER "audit_v2" AFTER DELETE');
  });

  it('wraps a bare BEGIN…END body', () => {
    const def = {
      name: 't',
      table: 'x',
      timing: 'AFTER' as const,
      event: 'INSERT' as const,
      body: 'BEGIN SELECT 1; END'
    };
    expect(resolveTriggerDdl(def)).toBe(
      'CREATE TRIGGER "t" AFTER INSERT ON "x" FOR EACH ROW\nBEGIN SELECT 1; END'
    );
  });
});

describe('stripOuterParens', () => {
  it('strips a single balanced outer layer', () => {
    expect(stripOuterParens('(a AND b)')).toBe('a AND b');
    expect(stripOuterParens('  ((x))  ')).toBe('x');
  });

  it('leaves a compound expression whose ends are not partners untouched', () => {
    expect(stripOuterParens('(a) AND (b)')).toBe('(a) AND (b)');
    expect(stripOuterParens('a AND b')).toBe('a AND b');
  });
});

describe('buildCreateTriggerSql', () => {
  it('emits INSTEAD OF / UPDATE OF / WHEN and quotes identifiers', () => {
    const sql = buildCreateTriggerSql({
      name: 'v"ins',
      table: 'my_view',
      event: 'UPDATE',
      timing: 'INSTEAD OF',
      updateOfColumns: ['col a', 'col b'],
      condition: 'NEW.x <> OLD.x',
      body: 'BEGIN SELECT 1; END'
    });
    expect(sql).toContain('CREATE TRIGGER "v""ins" INSTEAD OF UPDATE OF "col a", "col b" ');
    expect(sql).toContain('ON "my_view" FOR EACH ROW WHEN (NEW.x <> OLD.x)');
    expect(sql).toContain('BEGIN SELECT 1; END');
  });

  it('omits UPDATE OF and WHEN when not provided', () => {
    const sql = buildCreateTriggerSql({
      name: 't',
      table: 'x',
      event: 'INSERT',
      timing: 'AFTER',
      body: 'BEGIN SELECT 1; END'
    });
    expect(sql).toBe('CREATE TRIGGER "t" AFTER INSERT ON "x" FOR EACH ROW\nBEGIN SELECT 1; END');
  });
});

describe('stripSqlComments', () => {
  it('removes -- line and /* block */ comments, keeping newlines', () => {
    expect(stripSqlComments('a, -- note\nb')).toBe('a, \nb');
    expect(stripSqlComments('a /* x\ny */ , b')).toBe('a  , b');
  });

  it('leaves comment-looking text inside string / identifier literals alone', () => {
    expect(stripSqlComments(`x DEFAULT '-- not a comment'`)).toBe(`x DEFAULT '-- not a comment'`);
    expect(stripSqlComments(`"col -- name" TEXT`)).toBe(`"col -- name" TEXT`);
  });
});

describe('splitSqlLines with comments', () => {
  it('does not fold a trailing -- comment into the next column', () => {
    const body = `"metadata" TEXT, -- JSON kept as TEXT\n"region_code" TEXT AS (json_extract(metadata,'$.region')) VIRTUAL`;
    const parts = splitSqlLines(body);
    expect(parts).toHaveLength(2);
    expect(parts[1]).toMatch(/^"region_code" TEXT AS/);
  });
});

describe('parseSQLiteDDLColumns after a comment line', () => {
  it('keeps the generation expression and reads AUTOINCREMENT', () => {
    const sql = `CREATE TABLE customers (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "metadata" TEXT, -- JSON kept as TEXT
      "region_code" TEXT GENERATED ALWAYS AS (json_extract(metadata,'$.region')) VIRTUAL,
      "plain_pk_only" INTEGER
    )`;
    const cols = parseSQLiteDDLColumns(sql);
    expect(cols['region_code'].isGenerated).toBe(true);
    expect(cols['region_code'].generationExpression).toContain('json_extract');
    expect(cols['id'].isAutoIncrement).toBe(true);
    expect(cols['plain_pk_only'].isAutoIncrement).toBe(false);
  });
});

describe('buildColumnDDL / buildTableColumnLines', () => {
  const col = (over: Partial<ColumnDefinition>) => ({
    name: 'c',
    type: 'INTEGER',
    nullable: true,
    isPrimaryKey: false,
    isAutoIncrement: false,
    isUnique: false,
    ...over
  });

  it('single PK stays inline with AUTOINCREMENT', () => {
    expect(
      buildColumnDDL(
        col({ name: 'id', isPrimaryKey: true, isAutoIncrement: true, nullable: false })
      )
    ).toBe('"id" INTEGER PRIMARY KEY AUTOINCREMENT');
  });

  it('drops AUTOINCREMENT for a WITHOUT ROWID table', () => {
    expect(
      buildColumnDDL(
        col({ name: 'id', isPrimaryKey: true, isAutoIncrement: true, nullable: false }),
        {
          withoutRowid: true
        }
      )
    ).toBe('"id" INTEGER PRIMARY KEY');
  });

  it('suppresses inline PK but keeps NOT NULL when inlinePrimaryKey is false', () => {
    expect(
      buildColumnDDL(col({ name: 'a', isPrimaryKey: true, nullable: false }), {
        inlinePrimaryKey: false
      })
    ).toBe('"a" INTEGER NOT NULL');
  });

  it('preserves a length modifier without doubling', () => {
    expect(buildColumnDDL(col({ name: 'x', type: 'VARCHAR', length: '120' }))).toBe(
      '"x" VARCHAR(120)'
    );
    expect(buildColumnDDL(col({ name: 'x', type: 'NUMERIC(10,2)', length: '10,2' }))).toBe(
      '"x" NUMERIC(10,2)'
    );
  });

  it('buildTableColumnLines lifts a composite PK to a table constraint', () => {
    const def: TableDefinition = {
      name: 'order_lines',
      withoutRowid: true,
      indexes: [],
      columns: [
        col({ name: 'order_id', isPrimaryKey: true, nullable: false }),
        col({ name: 'line_no', isPrimaryKey: true, nullable: false })
      ]
    };
    const lines = buildTableColumnLines(def);
    expect(lines).toEqual([
      '"order_id" INTEGER NOT NULL',
      '"line_no" INTEGER NOT NULL',
      'PRIMARY KEY ("order_id", "line_no")'
    ]);
  });

  it('does not emit a spurious per-column UNIQUE on composite-PK columns (introspection marks them isUnique)', () => {
    // Schema introspection sets isUnique: r.pk > 0 — true for every composite-PK column.
    const def: TableDefinition = {
      name: 't',
      indexes: [],
      columns: [
        col({ name: 'a', isPrimaryKey: true, isUnique: true, nullable: false }),
        col({ name: 'b', isPrimaryKey: true, isUnique: true, nullable: false })
      ]
    };
    const lines = buildTableColumnLines(def);
    expect(lines.join('\n')).not.toContain('UNIQUE');
    expect(lines).toContain('PRIMARY KEY ("a", "b")');
  });
});
