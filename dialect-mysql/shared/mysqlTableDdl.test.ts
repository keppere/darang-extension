import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, IndexDefinition, TableDefinition } from '@shared/types/query.types';
import { mysqlColumnTypeCatalog } from './caps/tableEditor';
import { mysqlDefaultSql, parseMysqlColumnType } from './mysqlColumnDdl';
import { createTableStatement, editTableStatements } from './mysqlTableDdl';

const MYSQL = { isMariaDB: false };
const MARIADB = { isMariaDB: true };

const column = (name: string, over: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  type: 'int',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...over
});
const index = (name: string, over: Partial<IndexDefinition> = {}): IndexDefinition => ({
  name,
  columns: ['a'],
  unique: false,
  indexType: 'BTREE',
  isPrimary: false,
  ...over
});
const table = (columns: ColumnDefinition[], over: Partial<TableDefinition> = {}) => ({
  name: 't',
  columns,
  indexes: [],
  ...over
});

describe('editTableStatements', () => {
  it('renames a key column without touching the key, its indexes or its foreign keys', () => {
    const old = table([column('a', { isPrimaryKey: true, nullable: false }), column('b')], {
      indexes: [index('PRIMARY', { isPrimary: true, unique: true }), index('i')],
      foreignKeys: [
        {
          name: 'f',
          columns: ['a'],
          referencedTable: 'p',
          referencedColumns: ['id'],
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE'
        }
      ]
    });
    const def = {
      ...old,
      columns: [{ ...old.columns[0], name: 'c', originalName: 'a' }, old.columns[1]]
    };
    const only = ['ALTER TABLE `t`\n  CHANGE COLUMN `a` `c` INT NOT NULL'];
    expect(editTableStatements(def, old, MYSQL)).toEqual(only);
    // The user may have written the new name into the index already.
    const followed = { ...def, indexes: [def.indexes[0], index('i', { columns: ['c'] })] };
    expect(editTableStatements(followed, old, MYSQL)).toEqual(only);
  });

  it('does not touch the neighbours of a dropped column', () => {
    const old = table([column('a'), column('b'), column('c')]);
    const def = table([old.columns[0], old.columns[2]]);
    expect(editTableStatements(def, old, MYSQL)).toEqual(['ALTER TABLE `t`\n  DROP COLUMN `b`']);
  });

  it('keeps what the editor has no field for when the definition does not know it', () => {
    const old = table([
      column('a', {
        type: 'datetime(6)',
        defaultValue: 'CURRENT_TIMESTAMP(6)',
        onUpdate: 'CURRENT_TIMESTAMP(6)',
        attributes: 'INVISIBLE'
      })
    ]);
    const def = table([
      column('a', { type: 'DATETIME', length: '3', defaultValue: 'CURRENT_TIMESTAMP(3)' })
    ]);
    expect(editTableStatements(def, old, MYSQL)).toEqual([
      'ALTER TABLE `t`\n  MODIFY COLUMN `a` DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) INVISIBLE'
    ]);
  });

  it('repeats the CHECK of a MariaDB column with its new name', () => {
    const old = table([column('age', { attributes: "CHECK (`age` >= 0 and 'x`age`' <> '')" })]);
    const def = table([{ ...old.columns[0], name: 'years', originalName: 'age' }]);
    expect(editTableStatements(def, old, MARIADB)).toEqual([
      "ALTER TABLE `t`\n  CHANGE COLUMN `age` `years` INT NULL CHECK (`years` >= 0 and 'x`age`' <> '')"
    ]);
  });

  it('removes a comment that was cleared', () => {
    const old = table([column('a', { comment: 'x' })], { comment: 'y' });
    expect(editTableStatements(table([column('a')]), old, MYSQL)).toEqual([
      "ALTER TABLE `t`\n  MODIFY COLUMN `a` INT NULL,\n  COMMENT=''"
    ]);
  });
});

describe('createTableStatement', () => {
  it('writes every form of index', () => {
    const def = table([column('a')], {
      indexes: [
        index('fn', {
          columns: ['lower(`a`)', 'a'],
          expressions: [true, false],
          descending: [true, false]
        }),
        index('sp', { indexType: 'SPATIAL', prefixLengths: [32] }),
        index('ft', { indexType: 'FULLTEXT', createOptions: 'WITH PARSER `ngram` INVISIBLE' }),
        index('was_ft', { createOptions: 'WITH PARSER `ngram` INVISIBLE' })
      ]
    });
    const sql = createTableStatement(def, MYSQL);
    expect(sql).toContain('KEY `fn` ((lower(`a`)) DESC, `a`)');
    expect(sql).toContain('SPATIAL KEY `sp` (`a`)');
    expect(sql).toContain('FULLTEXT KEY `ft` (`a`) WITH PARSER `ngram` INVISIBLE');
    expect(sql).toContain('  KEY `was_ft` (`a`) INVISIBLE');
  });

  it('shows system versioning with its period', () => {
    const period = (name: string, edge: string) =>
      column(name, {
        type: 'timestamp(6)',
        isGenerated: true,
        generationType: 'STORED',
        generationExpression: `ROW ${edge}`
      });
    const def = table([period('s', 'START'), period('e', 'END')], {
      tableOptions: 'WITH SYSTEM VERSIONING'
    });
    expect(createTableStatement(def, MARIADB)).toBe(
      'CREATE TABLE `t` (\n  `s` TIMESTAMP(6) GENERATED ALWAYS AS ROW START,\n' +
        '  `e` TIMESTAMP(6) GENERATED ALWAYS AS ROW END,\n' +
        '  PERIOD FOR SYSTEM_TIME (`s`, `e`)\n)\nWITH SYSTEM VERSIONING'
    );
  });
});

describe('column types and defaults', () => {
  it.each([
    ['int(6) unsigned zerofill', { type: 'INT ZEROFILL', length: '6', unsigned: true }],
    ["enum('a)','x unsigned')", { type: 'ENUM', length: "'a)','x unsigned'", unsigned: false }],
    [
      'varchar(9) /*M!100301 COMPRESSED*/',
      { type: 'VARCHAR COMPRESSED', length: '9', unsigned: false }
    ],
    ['double unsigned', { type: 'DOUBLE', length: undefined, unsigned: true }]
  ])('reads %s', (raw, parts) => {
    expect(parseMysqlColumnType(raw)).toEqual(parts);
  });

  it.each([
    ["'a,b','it''s',''", null],
    ["'a'b'", "Format must be single-quoted values, e.g. 'A','B','C'"]
  ])('checks the ENUM values %s', (values, problem) => {
    expect(mysqlColumnTypeCatalog.validateLength('ENUM', values)).toBe(problem);
  });

  it.each([
    ["b'1'", 'BIT', "b'1'"],
    ["b'1'", 'VARCHAR', "'b''1'''"],
    ['0x41', 'VARBINARY', '0x41'],
    ['007', 'VARCHAR', "'007'"],
    ["''", 'VARCHAR', "''"],
    ["'NULL'", 'VARCHAR', "'NULL'"],
    ['(uuid())', 'CHAR', '(uuid())']
  ])('writes the default %s of a %s', (value, type, sql) => {
    expect(mysqlDefaultSql(value, type)).toBe(sql);
  });
});
