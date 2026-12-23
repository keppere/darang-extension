import { describe, it, expect } from 'vitest';
import {
  buildBoundariesSql,
  buildBoundarySql,
  buildBucketHashSql,
  buildRangeDeleteSql,
  buildRangeHashSql,
  buildRangeRowsSql,
  isGeneratedExtra,
  rangePredicate,
  rowSelectList,
  rowTextExpression,
  specialLiteral
} from './mysqlHashSql';

const q = (n: string) => `\`${n.replace(/`/g, '``')}\``;
const table = { database: 'shop', table: 'orders' };

describe('rowTextExpression', () => {
  it('reads every kind of column as utf8mb4 text', () => {
    const sql = rowTextExpression(
      [
        { name: 'name', type: 'varchar(20)' },
        { name: 'qty', type: 'int unsigned' },
        { name: 'at', type: 'timestamp(6)' },
        { name: 'raw', type: 'blob' },
        { name: 'bits', type: 'bit(8)' },
        { name: 'pt', type: 'point' },
        { name: 'doc', type: 'json' },
        { name: 'ratio', type: 'float unsigned' }
      ],
      q
    );
    expect(sql).toContain('CONVERT(`name` USING utf8mb4)');
    expect(sql).toContain('CAST(`qty` AS CHAR CHARACTER SET utf8mb4)');
    expect(sql).toContain('CAST(UNIX_TIMESTAMP(`at`) AS CHAR CHARACTER SET utf8mb4)');
    expect(sql).toContain('CONVERT(HEX(`raw`) USING utf8mb4)');
    expect(sql).toContain('CONVERT(HEX(`bits`) USING utf8mb4)');
    expect(sql).toContain('ST_AsBinary(`pt`)');
    expect(sql).toContain('CAST(`doc` AS CHAR CHARACTER SET utf8mb4)');
    // A FLOAT is widened first: its own text has 6 digits and cannot tell neighbouring values apart.
    expect(sql).toContain('CAST(`ratio` + 0e0 AS CHAR CHARACTER SET utf8mb4)');
  });

  it('keeps NULL, the empty string and any text apart by writing each value with its length', () => {
    const sql = rowTextExpression(
      [
        { name: 'a', type: 'text' },
        { name: 'n', type: 'int' },
        { name: 'b', type: 'blob' }
      ],
      q
    );
    // `<characters>:<text>` or N, joined with nothing: the length says where a value ends, so no value can imitate
    // the boundary between two columns (the reason no separator or escaping is needed).
    expect(sql).toContain(
      "COALESCE(CONCAT(CHAR_LENGTH(`a`), ':', CONVERT(`a` USING utf8mb4)), 'N')"
    );
    expect(sql).toContain(
      "COALESCE(CONCAT(CHAR_LENGTH(CAST(`n` AS CHAR CHARACTER SET utf8mb4)), ':', CAST(`n` AS CHAR CHARACTER SET utf8mb4)), 'N')"
    );
    expect(sql).toContain(
      "COALESCE(CONCAT(LENGTH(`b`) * 2, ':', CONVERT(HEX(`b`) USING utf8mb4)), 'N')"
    );
    expect(sql.startsWith('CONCAT(')).toBe(true);
    expect(sql).not.toContain('REPLACE');
    expect(sql).not.toContain('CONCAT_WS');
  });

  it('is an empty string for a table with no copied column', () => {
    expect(rowTextExpression([], q)).toBe("''");
  });
});

describe('isGeneratedExtra', () => {
  it('recognises virtual and stored generated columns only', () => {
    expect(isGeneratedExtra('VIRTUAL GENERATED')).toBe(true);
    expect(isGeneratedExtra('STORED GENERATED')).toBe(true);
    expect(isGeneratedExtra('auto_increment')).toBe(false);
    expect(isGeneratedExtra('DEFAULT_GENERATED')).toBe(false);
    expect(isGeneratedExtra(null)).toBe(false);
  });
});

describe('rangePredicate', () => {
  it('is open at both ends for the whole table', () => {
    expect(rangePredicate({ lo: null, hi: null }, ['id'], {}, q)).toEqual({
      sql: '1 = 1',
      params: []
    });
  });

  it('binds a single key as lower-exclusive, upper-inclusive', () => {
    expect(rangePredicate({ lo: [10], hi: [20] }, ['id'], {}, q)).toEqual({
      sql: '`id` > ? AND `id` <= ?',
      params: [10, 20]
    });
  });

  it('compares a composite key as a tuple', () => {
    const p = rangePredicate({ lo: [1, 'a'], hi: null }, ['x', 'y'], {}, q);
    expect(p.sql).toBe('(`x`, `y`) > (?, ?)');
    expect(p.params).toEqual([1, 'a']);
  });

  it('casts BIGINT and TIMESTAMP bounds back to the column type', () => {
    const p = rangePredicate(
      { lo: ['9007199254740993', '1700000000.500000'], hi: null },
      ['id', 'at'],
      { id: 'bigint unsigned', at: 'timestamp' },
      q
    );
    expect(p.sql).toContain('CAST(? AS UNSIGNED)');
    expect(p.sql).toContain('FROM_UNIXTIME(CAST(? AS DECIMAL(20,6)))');
  });
});

describe('statement builders', () => {
  const columns = [
    { name: 'id', type: 'int' },
    { name: 'note', type: 'varchar(10)' }
  ];

  it('hashes a range with a count and two accumulators', () => {
    const built = buildRangeHashSql({
      table,
      columns,
      keyCols: ['id'],
      keyTypes: { id: 'int' },
      range: { lo: [5], hi: [9] },
      q
    });
    expect(built.sql).toContain('COUNT(*) AS n');
    expect(built.sql).toContain('BIT_XOR');
    expect(built.sql).toContain('SUM(CRC32(t))');
    expect(built.sql).toContain('FROM `shop`.`orders` WHERE `id` > ? AND `id` <= ?');
    expect(built.params).toEqual([5, 9]);
  });

  it('hashes a table with no key whole', () => {
    const built = buildRangeHashSql({
      table,
      columns,
      keyCols: [],
      keyTypes: {},
      range: { lo: null, hi: null },
      q
    });
    expect(built.sql).toContain('WHERE 1 = 1');
    expect(built.params).toEqual([]);
  });

  it('finds the key N rows into a range', () => {
    const built = buildBoundarySql({
      table,
      keyColumns: [{ name: 'id', type: 'bigint' }],
      keyTypes: { id: 'bigint' },
      range: { lo: ['7'], hi: null },
      offset: 499,
      q
    });
    expect(built.sql).toContain('ORDER BY `shop`.`orders`.`id` LIMIT 1 OFFSET 499');
    expect(built.sql).toContain('CAST(`id` AS CHAR) AS `id`');
    expect(built.params).toEqual(['7']);
  });

  it('reads and deletes the same range', () => {
    const args = {
      table,
      keyCols: ['id'],
      keyTypes: { id: 'int' },
      range: { lo: [1], hi: [2] },
      q
    };
    expect(buildRangeRowsSql({ ...args, columns }).sql).toMatch(
      /FROM `shop`.`orders` WHERE `id` > \? AND `id` <= \? ORDER BY/
    );
    expect(buildRangeDeleteSql(args).sql).toBe(
      'DELETE FROM `shop`.`orders` WHERE `id` > ? AND `id` <= ?'
    );
  });
});

describe('bucketed comparison', () => {
  const q3 = (n: string) => `\`${n}\``;
  const table2 = { database: 'shop', table: 'orders' };

  it('finds the keys at every step-th position with one window query', () => {
    const built = buildBoundariesSql({
      table: table2,
      keyColumns: [
        { name: 'a', type: 'int' },
        { name: 'b', type: 'bigint' }
      ],
      keyTypes: { a: 'int', b: 'bigint' },
      range: { lo: [1, '5'], hi: null },
      step: 250,
      q: q3
    });
    expect(built.sql).toContain(
      'ROW_NUMBER() OVER (ORDER BY `shop`.`orders`.`a`, `shop`.`orders`.`b`) AS rn'
    );
    expect(built.sql).toContain('WHERE x.rn % 250 = 0 ORDER BY x.rn');
    expect(built.sql).toContain('(`a`, `b`) > (?, CAST(? AS SIGNED))');
    expect(built.params).toEqual([1, '5']);
  });

  it('hashes every bucket in one query, numbering a row by the first boundary it is at or below', () => {
    const built = buildBucketHashSql({
      table: table2,
      columns: [{ name: 'id', type: 'int' }],
      keyColumns: [{ name: 'id', type: 'int' }],
      keyTypes: { id: 'int' },
      range: { lo: [0], hi: [900] },
      boundaries: [[100], [200], [300]],
      q: q3
    });
    expect(built.sql).toContain(
      'CASE WHEN `id` <= ? THEN 0 WHEN `id` <= ? THEN 1 WHEN `id` <= ? THEN 2 ELSE 3 END AS bucket'
    );
    expect(built.sql).toContain('GROUP BY d.bucket ORDER BY d.bucket');
    expect(built.sql).toContain('WHERE `id` > ? AND `id` <= ?');
    // The boundaries come first in the statement, then the range's own bounds.
    expect(built.params).toEqual([100, 200, 300, 0, 900]);
  });

  it('binds a composite boundary once per key column', () => {
    const built = buildBucketHashSql({
      table: table2,
      columns: [{ name: 'a', type: 'int' }],
      keyColumns: [
        { name: 'a', type: 'int' },
        { name: 'b', type: 'int' }
      ],
      keyTypes: { a: 'int', b: 'int' },
      range: { lo: null, hi: null },
      boundaries: [[1, 2]],
      q: q3
    });
    expect(built.sql).toContain('WHEN (`a`, `b`) <= (?, ?) THEN 0 ELSE 1 END');
    expect(built.params).toEqual([1, 2]);
  });
});

describe('exact reads', () => {
  const q2 = (n: string) => `\`${n}\``;

  it('reads BIT as an unsigned integer and FLOAT widened, and everything else as the exporter does', () => {
    const sql = rowSelectList(
      [
        { name: 'flags', type: 'bit(64)' },
        { name: 'ratio', type: 'float' },
        { name: 'big', type: 'bigint' },
        { name: 'price', type: 'double' },
        { name: 'doc', type: 'longtext' }
      ],
      [],
      q2
    );
    expect(sql).toBe(
      'CAST(`flags` AS UNSIGNED) AS `flags`, `ratio` + 0e0 AS `ratio`, CAST(`big` AS CHAR) AS `big`, `price`, CONVERT(`doc` USING utf8mb4) AS `doc`'
    );
  });

  it('writes a BIT as digits and a negative zero as -0e0, and leaves other values to the dump’s writer', () => {
    expect(specialLiteral('bit(64)', '18446744073709551615')).toBe('18446744073709551615');
    expect(specialLiteral('bit(8)', 170)).toBe('170');
    expect(specialLiteral('bit(1)', null)).toBeNull();
    expect(specialLiteral('bit(1)', 'not a number')).toBeNull();
    expect(specialLiteral('float', -0)).toBe('-0e0');
    expect(specialLiteral('double', -0)).toBe('-0e0');
    expect(specialLiteral('double', 0)).toBeNull();
    expect(specialLiteral('int', 5)).toBeNull();
  });
});
