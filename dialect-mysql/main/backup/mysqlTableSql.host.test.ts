import { describe, it, expect } from 'vitest';
import { buildInserts, normaliseRows } from './mysqlTableSql';

const q = (n: string) => `\`${n}\``;
const table = { database: 'shop', table: 'items' };
const columns = [
  { name: 'id', type: 'int' },
  { name: 'label', type: 'varchar(20)' }
];

describe('buildInserts', () => {
  it('writes values as the SQL dump does: escapes, hex binary, NULL, big integers', () => {
    const [sql] = buildInserts(
      {
        table,
        columns: [
          { name: 'id', type: 'bigint unsigned' },
          { name: 'label', type: 'varchar(20)' },
          { name: 'raw', type: 'blob' }
        ]
      },
      [
        { id: '18446744073709551615', label: "it's\r\n", raw: Buffer.from([0, 255]) },
        { id: '2', label: null, raw: null }
      ],
      { q }
    );
    expect(sql).toBe(
      "INSERT INTO `shop`.`items` (`id`, `label`, `raw`) VALUES (18446744073709551615, 'it''s\\r\\n', X'00ff'), (2, NULL, NULL)"
    );
  });

  it('splits a long list by the byte budget so a statement stays inside the packet', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: i, label: 'x'.repeat(100) }));
    const statements = buildInserts({ table, columns }, rows, { q, maxAllowedPacket: 4 * 500 });
    expect(statements.length).toBeGreaterThan(1);
    expect(statements.join('').match(/\(\d+, /g)).toHaveLength(10);
  });

  it('writes nothing for no rows', () => {
    expect(buildInserts({ table, columns }, [], { q })).toEqual([]);
  });
});

describe('normaliseRows', () => {
  it('turns TIMESTAMP epoch text into UTC wall-clock text', () => {
    const rows = [
      { at: '1700000000.500000', other: 'x' },
      { at: null, other: 'y' }
    ];
    normaliseRows(rows, [
      { name: 'at', type: 'timestamp(6)' },
      { name: 'other', type: 'varchar(1)' }
    ]);
    expect(rows[0].at).toBe('2023-11-14 22:13:20.500000');
    expect(rows[1].at).toBeNull();
  });
});
