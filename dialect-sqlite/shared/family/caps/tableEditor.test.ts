import { describe, it, expect } from 'vitest';
import { validateSqliteTableOptions } from './tableEditor';

const pk = { name: 'id', type: 'INTEGER', isPrimaryKey: true };

describe('validateSqliteTableOptions', () => {
  it('is silent when neither option is set', () => {
    expect(
      validateSqliteTableOptions({
        withoutRowid: false,
        strict: false,
        columns: [{ name: 'id', type: 'INTEGER', isAutoIncrement: true }]
      })
    ).toEqual([]);
  });

  describe('WITHOUT ROWID', () => {
    it('requires a PRIMARY KEY column', () => {
      const errs = validateSqliteTableOptions({
        withoutRowid: true,
        strict: false,
        columns: [{ name: 'a', type: 'TEXT' }]
      });
      expect(errs).toEqual(['WITHOUT ROWID requires at least one PRIMARY KEY column']);
    });

    it('rejects AUTOINCREMENT — the default new-table state', () => {
      const errs = validateSqliteTableOptions({
        withoutRowid: true,
        strict: false,
        columns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isAutoIncrement: true }]
      });
      expect(errs).toEqual(['WITHOUT ROWID disallows AUTOINCREMENT (on id)']);
    });

    it('accepts an explicit non-autoincrement PK', () => {
      expect(
        validateSqliteTableOptions({
          withoutRowid: true,
          strict: false,
          columns: [{ name: 'k', type: 'TEXT', isPrimaryKey: true }]
        })
      ).toEqual([]);
    });
  });

  describe('STRICT', () => {
    it('rejects a type outside the allowed set', () => {
      const errs = validateSqliteTableOptions({
        withoutRowid: false,
        strict: true,
        columns: [pk, { name: 'v', type: 'VARCHAR' }, { name: 'd', type: 'DATETIME' }]
      });
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('"v" (VARCHAR)');
      expect(errs[0]).toContain('"d" (DATETIME)');
    });

    it('accepts INT / INTEGER / REAL / TEXT / BLOB / ANY (any case)', () => {
      expect(
        validateSqliteTableOptions({
          withoutRowid: false,
          strict: true,
          columns: [
            pk,
            { name: 'a', type: 'text' },
            { name: 'b', type: 'Blob' },
            { name: 'c', type: 'ANY' }
          ]
        })
      ).toEqual([]);
    });

    it('flags a column with no type', () => {
      const errs = validateSqliteTableOptions({
        withoutRowid: false,
        strict: true,
        columns: [pk, { name: 'v', type: '' }]
      });
      expect(errs[0]).toContain('"v" (no type)');
    });

    it('ignores blank-named (incomplete) column rows', () => {
      expect(
        validateSqliteTableOptions({
          withoutRowid: false,
          strict: true,
          columns: [pk, { name: '  ', type: 'VARCHAR' }]
        })
      ).toEqual([]);
    });
  });

  it('reports WITHOUT ROWID and STRICT problems together', () => {
    const errs = validateSqliteTableOptions({
      withoutRowid: true,
      strict: true,
      columns: [{ name: 'id', type: 'VARCHAR', isAutoIncrement: true }]
    });
    expect(errs).toHaveLength(3); // no PK, AUTOINCREMENT, bad STRICT type
  });
});
