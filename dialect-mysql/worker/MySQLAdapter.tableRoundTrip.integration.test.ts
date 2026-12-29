// What the table editor reads has to come back unchanged: a save runs what the preview shows, and touches nothing else.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { ColumnDefinition, IndexDefinition, TableDefinition } from '@shared/types/query.types';
import { mysqlColumnTypeCatalog } from '../shared/caps/tableEditor';
import { parseMysqlColumnType } from '../shared/mysqlColumnDdl';
import { buildMySQLPreviewSQL } from '../shared/mysqlSqlBuilder';
import { MySQLAdapter } from './MySQLAdapter';

const testUrl = process.env.MYSQL_TEST_URL;
const DB = 'uat617_rt_editor';

const COLUMNS = [
  'id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY',
  'code INT(6) UNSIGNED ZEROFILL',
  "flag BIT(1) DEFAULT b'1'",
  'uid CHAR(36) DEFAULT (uuid())',
  'born DATE DEFAULT (curdate())',
  "joined VARCHAR(50) DEFAULT (concat('it''s', '\\\\', 'x'))",
  "ts DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6) COMMENT 'x'",
  'seen TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
  "title VARCHAR(200) NOT NULL DEFAULT ''",
  'bare VARCHAR(20) NOT NULL',
  "d_story VARCHAR(20) DEFAULT 'True story'",
  "d_null VARCHAR(20) DEFAULT 'null_value'",
  "d_null_word VARCHAR(20) DEFAULT 'NULL'",
  "d_date VARCHAR(20) DEFAULT 'CURRENT_DATE'",
  "d_call VARCHAR(20) DEFAULT 'uuid()'",
  "d_parens VARCHAR(20) DEFAULT '(a)'",
  "d_quoted VARCHAR(20) DEFAULT '''q'''",
  "d_slash VARCHAR(30) DEFAULT 'it''s a \\\\ b'",
  "d_lines VARCHAR(30) DEFAULT 'a\\nb'",
  "d_zeros VARCHAR(20) DEFAULT '007'",
  "d_hex VARCHAR(20) DEFAULT '0x41'",
  "d_bit VARCHAR(20) DEFAULT 'b''1'''",
  'amount DECIMAL(10,2) DEFAULT 1.50',
  'ratio FLOAT DEFAULT -1.5',
  "raw_bytes VARBINARY(5) DEFAULT 'ab'",
  "mood ENUM('ok','a,b','it''s','c)d','x unsigned','back\\\\s') DEFAULT 'it''s'",
  "tags SET('x','don''t')",
  'secret VARCHAR(50) INVISIBLE',
  "joined_s VARCHAR(80) GENERATED ALWAYS AS (concat(title, 'it''s \\\\')) STORED COMMENT 'gen ''q'' \\\\'",
  'size_v INT GENERATED ALWAYS AS (length(title)) VIRTUAL',
  "latin VARCHAR(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'é'",
  'doc JSON',
  'body TEXT',
  "unrelated VARCHAR(60) COMMENT 'before'"
];
const KEYS = [
  'KEY k_prefix (body(20), id DESC)',
  "UNIQUE KEY k_comment (title, bare DESC) COMMENT 'it''s \\\\ c'",
  "CONSTRAINT chk_text CHECK (title <> 'it''s' AND bare IN ('a', '\\\\'))"
];
const MYSQL_ONLY = [
  'place POINT NOT NULL SRID 4326',
  'size_nn INT GENERATED ALWAYS AS (length(title)) VIRTUAL NOT NULL',
  'SPATIAL KEY k_place (place)',
  "KEY k_expression ((lower(d_story)), (concat(d_null, 'it''s')) DESC)",
  'KEY k_hidden (bare) INVISIBLE',
  'FULLTEXT KEY k_words (body) WITH PARSER ngram',
  'CONSTRAINT chk_off CHECK (amount > 0) NOT ENFORCED'
];
const MARIADB_ONLY = [
  "age INT DEFAULT 1 COMMENT 'years' CHECK (age >= 0)",
  "packed VARCHAR(50) COMPRESSED DEFAULT 'p'",
  'KEY k_hidden (bare) IGNORED',
  'FULLTEXT KEY k_words (body)'
];

describe.skipIf(!testUrl)('MySQL table editor round trip (live)', { timeout: 60_000 }, () => {
  const url = new URL(testUrl ?? 'mysql://root@127.0.0.1:3306/');
  const adapter = new MySQLAdapter();
  const run = (sql: string) => adapter.query(sql, [], DB);

  beforeAll(async () => {
    const config: ConnectionConfig = {
      id: 'round-trip',
      name: 'round-trip',
      dialect: 'mysql',
      host: url.hostname,
      port: Number(url.port),
      user: url.username
    } as ConnectionConfig;
    await adapter.connect(config, decodeURIComponent(url.password));
  });
  beforeEach(async () => {
    await adapter.query(`DROP DATABASE IF EXISTS ${DB}`);
    await adapter.query(`CREATE DATABASE ${DB} CHARACTER SET utf8mb4`);
  });
  afterAll(async () => {
    await adapter.query(`DROP DATABASE IF EXISTS ${DB}`);
    await adapter.disconnect();
  });

  const showCreate = async (table: string) => {
    const { rows } = await run(`SHOW CREATE TABLE ${table}`);
    return String(rows[0]['Create Table']);
  };
  const serverVersion = () => (adapter.isMariaDB ? '11.4.0-MariaDB' : '8.4.0');

  /** The table as the editor holds it: its types split in type, length and UNSIGNED. */
  const loaded = async (name: string): Promise<TableDefinition> => {
    const info = (await adapter.getTables(DB)).find(t => t.name === name);
    const foreignKeys = await adapter.getForeignKeys(DB, name);
    return {
      name,
      columns: (await adapter.getColumns(DB, name)).map(c => ({
        ...c,
        ...parseMysqlColumnType(c.type),
        originalName: c.name,
        isUnique: c.isUnique ?? false
      })),
      indexes: (await adapter.getIndexes(DB, name)).map(({ type, ...i }) => ({
        ...i,
        indexType: type as IndexDefinition['indexType'],
        isPrimary: i.name === 'PRIMARY'
      })),
      foreignKeys: foreignKeys.map(fk => ({
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: fk.onUpdate as 'CASCADE',
        onDelete: fk.onDelete as 'CASCADE'
      })),
      checks: await adapter.getCheckConstraints(DB, name),
      engine: info?.engine,
      charset: info?.charset,
      collation: info?.collation,
      comment: info?.comment,
      rowFormat: info?.rowFormat,
      tableOptions: info?.tableOptions
    };
  };
  const withColumn = (
    def: TableDefinition,
    name: string,
    patch: Partial<ColumnDefinition>
  ): TableDefinition => ({
    ...def,
    columns: def.columns.map(c => (c.name === name ? { ...c, ...patch } : c))
  });

  /** Saves, and gives the statements that ran after checking that they are the ones the preview shows. */
  const save = async (def: TableDefinition, old: TableDefinition): Promise<string[]> => {
    const spy = vi.spyOn(adapter, 'query');
    const ran: string[] = [];
    try {
      await adapter.editTable(DB, old.name, def);
      ran.push(...spy.mock.calls.map(([sql]) => sql).filter(sql => sql.startsWith('ALTER')));
    } finally {
      spy.mockRestore();
    }
    const preview = buildMySQLPreviewSQL(def, 'edit', old, serverVersion());
    expect(preview).toBe(
      ran.length > 0
        ? ran.map(sql => `${sql};`).join('\n\n')
        : '-- No changes detected. Table is up to date.'
    );
    return ran;
  };

  const createKitchen = async () => {
    const own = adapter.isMariaDB ? MARIADB_ONLY : MYSQL_ONLY;
    await run(`CREATE TABLE kitchen (${[...COLUMNS, ...KEYS, ...own].join(', ')})
      COMMENT='it''s \\\\ here'`);
  };

  it('runs no statement when nothing changed, and every length passes the form', async () => {
    await createKitchen();
    const table = await loaded('kitchen');
    expect(await save(table, table)).toEqual([]);
    for (const { type, length } of table.columns) {
      expect(mysqlColumnTypeCatalog.validateLength(type, length)).toBeNull();
    }
  });

  it('changes one comment and nothing else', async () => {
    await createKitchen();
    const before = await showCreate('kitchen');
    const table = await loaded('kitchen');
    const ran = await save(withColumn(table, 'unrelated', { comment: 'after' }), table);
    expect(ran).toEqual([
      "ALTER TABLE `kitchen`\n  MODIFY COLUMN `unrelated` VARCHAR(60) NULL COMMENT 'after'"
    ]);
    expect(await showCreate('kitchen')).toBe(before.replace("'before'", "'after'"));
  });

  it('keeps all else of every column when that column is the one that changes', async () => {
    await createKitchen();
    const before = await showCreate('kitchen');
    const withoutComments = (ddl: string) => ddl.replace(/ COMMENT '(?:[^'\\]|''|\\.)*'/g, '');
    const table = await loaded('kitchen');
    const all: TableDefinition = {
      ...table,
      columns: table.columns.map(c => ({ ...c, comment: `now ${c.name}` }))
    };
    await save(all, table);
    const after = await showCreate('kitchen');
    expect(withoutComments(after)).toBe(withoutComments(before));
    expect(after.match(/COMMENT 'now /g)).toHaveLength(table.columns.length);
  });

  it('makes the same table again from the definition it shows', async () => {
    await createKitchen();
    const before = await showCreate('kitchen');
    const table = await loaded('kitchen');
    // A CHECK has a name of its own in the whole database on MySQL.
    const checks = table.checks?.map(c => ({ ...c, name: `copy_${c.name}` }));
    const wanted = { ...table, name: 'copy', checks };
    await run(buildMySQLPreviewSQL(wanted, 'create', undefined, serverVersion()));
    const copy = await loaded('copy');
    expect(copy.columns).toEqual(table.columns);
    expect(copy.indexes).toEqual(table.indexes);
    expect(copy.checks).toEqual(checks);
    expect(await showCreate('kitchen')).toBe(before);
  });

  it('moves a column alone, and rebuilds an index with all its options', async () => {
    await createKitchen();
    const table = await loaded('kitchen');
    const [id, code, ...rest] = table.columns;
    const moved = { ...table, columns: [id, ...rest, code] };
    const ran = await save(moved, table);
    expect(ran.join().match(/COLUMN/g)).toHaveLength(1);
    expect((await loaded('kitchen')).columns.map(c => c.name)).toEqual(
      moved.columns.map(c => c.name)
    );

    const now = await loaded('kitchen');
    const comment = now.indexes.find(i => i.name === 'k_comment');
    await save(
      {
        ...now,
        indexes: now.indexes.map(i => (i.name === 'k_comment' ? { ...i, unique: false } : i))
      },
      now
    );
    expect((await loaded('kitchen')).indexes.find(i => i.name === 'k_comment')).toEqual({
      ...comment,
      unique: false
    });
  });

  it('renames a referenced key column with its keys', async () => {
    await run('CREATE TABLE parent (id INT AUTO_INCREMENT PRIMARY KEY, up INT, KEY (up))');
    await run(`CREATE TABLE child (
      id INT PRIMARY KEY, parent_id INT,
      CONSTRAINT fk_child FOREIGN KEY (parent_id) REFERENCES parent (id) ON DELETE CASCADE)`);
    const parent = await loaded('parent');
    const ran = await save(withColumn(parent, 'id', { name: 'pid' }), parent);
    expect(ran).toEqual([
      'ALTER TABLE `parent`\n  CHANGE COLUMN `id` `pid` INT' +
        `${adapter.isMariaDB ? '(11)' : ''} NOT NULL AUTO_INCREMENT`
    ]);
    expect(await showCreate('parent')).toContain('PRIMARY KEY (`pid`)');
    expect(await showCreate('child')).toContain('REFERENCES `parent` (`pid`)');

    // The same foreign key with another rule needs two statements.
    const child = await loaded('child');
    const [fk] = child.foreignKeys ?? [];
    expect(
      await save({ ...child, foreignKeys: [{ ...fk, onDelete: 'RESTRICT' }] }, child)
    ).toHaveLength(2);
    expect((await adapter.getForeignKeys(DB, 'child'))[0].onDelete).toBe('RESTRICT');
  });

  it('keeps the CHECK of a column and system versioning on MariaDB', async ctx => {
    if (!adapter.isMariaDB) return ctx.skip();
    await run('CREATE TABLE people (id INT PRIMARY KEY, age INT CHECK (age >= 0))');
    const people = await loaded('people');
    expect(people.checks).toEqual([]);
    await save(withColumn(people, 'age', { name: 'years' }), people);
    expect(await showCreate('people')).toContain('CHECK (`years` >= 0)');

    await run(`CREATE TABLE history (
      id INT PRIMARY KEY, a INT, b INT WITHOUT SYSTEM VERSIONING,
      since TIMESTAMP(6) GENERATED ALWAYS AS ROW START INVISIBLE,
      until TIMESTAMP(6) GENERATED ALWAYS AS ROW END INVISIBLE,
      PERIOD FOR SYSTEM_TIME (since, until)) WITH SYSTEM VERSIONING`);
    const history = await loaded('history');
    const shown = buildMySQLPreviewSQL(
      { ...history, name: 'again' },
      'create',
      history,
      serverVersion()
    );
    expect(shown).toMatch(/WITH SYSTEM VERSIONING;$/);
    await run(shown);
    expect((await loaded('again')).columns).toEqual(history.columns);

    await save({ ...history, comment: 'kept' }, history);
    expect(await showCreate('history')).toContain("COMMENT='kept' WITH SYSTEM VERSIONING");
  });

  it('keeps a default that is a number, a keyword or in parentheses as the text it is', async () => {
    await run(`CREATE TABLE texts (
      id INT PRIMARY KEY,
      code VARCHAR(20) DEFAULT '42',
      word VARCHAR(20) DEFAULT 'TRUE',
      pair VARCHAR(30) DEFAULT '(N/A) - (TBD)',
      pick ENUM('a','b','1') DEFAULT '1',
      flags SET('3','x') DEFAULT '3')`);
    const before = await showCreate('texts');
    const table = await loaded('texts');
    const commented = table.columns.map(c => ({ ...c, comment: 'c' }));
    await save({ ...table, columns: commented }, table);
    expect((await showCreate('texts')).replaceAll(" COMMENT 'c'", '')).toBe(before);
  });

  it('swaps and passes on names, and tells a new column from the one it replaces', async () => {
    await run(`CREATE TABLE names (
      id INT PRIMARY KEY, a VARCHAR(10), b VARCHAR(20), x VARCHAR(30) INVISIBLE, KEY k_b (b))`);
    await run("INSERT INTO names (id, a, b, x) VALUES (1, 'was a', 'was b', 'was x')");
    const table = await loaded('names');
    const swapped = withColumn(withColumn(table, 'a', { name: 'tmp' }), 'b', { name: 'a' });
    await save(withColumn(swapped, 'tmp', { name: 'b' }), table);
    const row = async () => (await run('SELECT * FROM names')).rows[0];
    expect(await row()).toEqual({ id: 1, a: 'was b', b: 'was a' });
    expect((await loaded('names')).indexes.find(i => i.name === 'k_b')?.columns).toEqual(['a']);

    const now = await loaded('names');
    const passed = withColumn(withColumn(now, 'b', { name: 'c' }), 'a', { name: 'b' });
    const ownIndex = passed.indexes?.map(i => (i.name === 'k_b' ? { ...i, columns: ['b'] } : i));
    const [added] = table.columns.filter(c => c.name === 'id');
    const newX = { ...added, name: 'x', originalName: 'new_column', isPrimaryKey: false };
    await save(
      {
        ...passed,
        indexes: ownIndex,
        columns: [...passed.columns.filter(c => c.name !== 'x'), newX]
      },
      now
    );
    expect(await row()).toEqual({ id: 1, b: 'was b', c: 'was a', x: 0 });
  });

  it('drops a column together with its key, its CHECK and its foreign key', async () => {
    await run('CREATE TABLE target (id INT PRIMARY KEY)');
    await run(`CREATE TABLE full_house (
      id INT PRIMARY KEY, email VARCHAR(50), target_id INT, price INT, rest INT,
      KEY k_email (email), CONSTRAINT fk_target FOREIGN KEY (target_id) REFERENCES target (id),
      CONSTRAINT chk_price CHECK (price > 0))`);
    const table = await loaded('full_house');
    await save(
      {
        ...table,
        columns: table.columns.filter(c => c.name === 'rest'),
        indexes: [],
        foreignKeys: [],
        checks: []
      },
      table
    );
    expect((await loaded('full_house')).columns.map(c => c.name)).toEqual(['rest']);
  });

  it('reads the text of a CHECK as it was written, and changes it', async () => {
    await run(`CREATE TABLE checked (
      id INT PRIMARY KEY, name VARCHAR(50),
      CONSTRAINT chk_name CHECK (name <> 'O\\'Brien' AND name NOT REGEXP '^a\\\\.b$' AND LOCATE('\\n', name) = 0))`);
    const table = await loaded('checked');
    const [check] = table.checks ?? [];
    await save(
      { ...table, checks: [{ ...check, expression: `${check.expression} and id > 0` }] },
      table
    );
    const added = async (id: number, name: string) =>
      run(`INSERT INTO checked VALUES (${id}, ${name})`).then(
        () => true,
        () => false
      );
    expect(await added(1, "'O\\'Brien'")).toBe(false);
    expect(await added(2, "'a.b'")).toBe(false);
    expect(await added(3, "'axb'")).toBe(true);
    expect(await added(4, "'a\\nb'")).toBe(false);
    expect(await added(5, "'n'")).toBe(true);
    expect(await added(-1, "'ok'")).toBe(false);
  });

  it('reads an expression written over several lines', async () => {
    await run(`CREATE TABLE lines_ (id INT PRIMARY KEY, n INT DEFAULT (1 +
      2), g VARCHAR(20) GENERATED ALWAYS AS (concat('a\\nb', id)) VIRTUAL)`);
    const before = await showCreate('lines_');
    const table = await loaded('lines_');
    await save({ ...table, columns: table.columns.map(c => ({ ...c, comment: 'c' })) }, table);
    expect((await showCreate('lines_')).replaceAll(" COMMENT 'c'", '')).toBe(before);
  });

  it('gives the default of a time the precision of its column', async () => {
    await run(
      'CREATE TABLE times (id INT PRIMARY KEY, ts DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6))'
    );
    const table = await loaded('times');
    await save(withColumn(table, 'ts', { length: '3' }), table);
    expect(await showCreate('times')).toMatch(/datetime\(3\) DEFAULT current_timestamp\(3\)/i);
    const now = await loaded('times');
    await save(withColumn(now, 'ts', { length: undefined }), now);
    expect(await showCreate('times')).toMatch(/datetime DEFAULT current_timestamp(?:\(\))?,/i);
  });

  it('takes no parser from the comment of an index', async () => {
    await run(`CREATE TABLE words (id INT PRIMARY KEY, body TEXT,
      FULLTEXT KEY k (body) COMMENT 'WITH PARSER \`none\`')`);
    const [index] = (await loaded('words')).indexes.filter(i => !i.isPrimary);
    expect(index.createOptions).toBe("COMMENT 'WITH PARSER `none`'");
  });
});
