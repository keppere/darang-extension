import { expect, it } from 'vitest';
import type { RunReadOnlyQuery } from '../checks/databaseChecks';
import { queryRunRows } from './queryRows';

type Found = Awaited<ReturnType<RunReadOnlyQuery>>;
const query = { connectionId: 'db', sql: 'SELECT id, name FROM people' };
const ask = (found: Partial<Found>) =>
  queryRunRows(query, async () => ({
    columns: ['id', 'name'],
    types: ['int8', 'text'],
    rows: [['1', 'Ann']],
    isCut: false,
    ...found
  }));

it('makes a text of every value, and no value of NULL', async () => {
  const at = new Date('2026-12-25T10:00:00Z');
  expect(
    await ask({
      rows: [
        [1n, null],
        [{ a: [1] }, at]
      ]
    })
  ).toEqual({
    columns: ['id', 'name'],
    rows: [
      ['1', undefined],
      ['{"a":[1]}', '2026-12-25T10:00:00.000Z']
    ]
  });
});

it('refuses rows that a run cannot use', async () => {
  await expect(ask({ rows: [] })).rejects.toThrow('no row');
  await expect(ask({ isCut: true })).rejects.toThrow('more than 1,000 rows. Add a limit');
  await expect(ask({ columns: ['id', ''] })).rejects.toThrow('Column 2 of the query has no name');
  await expect(ask({ columns: ['id', 'id'] })).rejects.toThrow('Two columns are called "id"');
  await expect(ask({ rows: [['1', new Uint8Array(1)]] })).rejects.toThrow(
    '"name" has a value that is not text'
  );
});
