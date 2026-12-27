import { describe, expect, it } from 'vitest';
import { filterRows, rowCells, sortedOrder, type MongoColumn } from './mongoTableRows';

interface Row {
  readonly name: string;
  readonly bytes?: number;
}

const ROWS: Row[] = [
  { name: 'orders', bytes: 2_000 },
  { name: 'Files' },
  { name: 'log', bytes: 900 }
];
const COLUMNS: MongoColumn<Row>[] = [
  { name: 'Name', text: row => row.name },
  {
    name: 'Size',
    text: ({ bytes }) => (bytes === undefined ? undefined : `${bytes} B`),
    sortBy: row => row.bytes,
    isNumber: true
  }
];

describe('a list as a table', () => {
  it('has a cell per column, empty where there is nothing to say', () => {
    expect(rowCells(COLUMNS, ROWS[1])).toEqual({ Name: 'Files', Size: undefined });
  });

  it('keeps the rows with every word of the filter in some cell', () => {
    expect(filterRows(COLUMNS, ROWS, ' ').length).toBe(3);
    expect(filterRows(COLUMNS, ROWS, 'FILE').map(({ name }) => name)).toEqual(['Files']);
    expect(filterRows(COLUMNS, ROWS, '900 log').map(({ name }) => name)).toEqual(['log']);
    expect(filterRows(COLUMNS, ROWS, 'log orders')).toEqual([]);
  });

  it('sorts by the value behind a text, rows without one last either way', () => {
    const order = (column: string, direction: 'ASC' | 'DESC') =>
      sortedOrder(COLUMNS, ROWS, { column, direction })?.map(at => ROWS[at].name);
    expect(order('Size', 'ASC')).toEqual(['log', 'orders', 'Files']);
    expect(order('Size', 'DESC')).toEqual(['orders', 'log', 'Files']);
    expect(order('Name', 'ASC')).toEqual(['Files', 'log', 'orders']);
    expect(order('Gone', 'ASC')).toBeUndefined();
  });
});
