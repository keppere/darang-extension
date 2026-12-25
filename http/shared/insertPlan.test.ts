import { describe, expect, it } from 'vitest';
import {
  columnsLeftEmpty,
  countMaskedRows,
  matchColumns,
  rowsToInsert,
  withTarget,
  type TargetColumn
} from './insertPlan';

const column = (name: string, type = 'TEXT', more: Partial<TargetColumn> = {}): TargetColumn => ({
  name,
  type,
  nullable: true,
  isPrimaryKey: false,
  ...more
});

describe('an insert plan', () => {
  it('matches columns by name, the closest first, and each only once', () => {
    const targets = [column('user_id'), column('NAME'), column('name'), column('other')];
    expect(matchColumns(['userId', 'name', 'Name', 'extra', '-'], targets)).toEqual([
      'user_id',
      'name',
      'NAME',
      undefined,
      undefined
    ]);
  });

  it('gives a column to one key only', () => {
    expect(withTarget(['a', 'b', undefined], 2, 'a')).toEqual([undefined, 'b', 'a']);
    expect(withTarget(['a', undefined], 0, undefined)).toEqual([undefined, undefined]);
  });

  it('names the columns that need a value and get none', () => {
    const targets = [
      column('id', 'INTEGER', { nullable: false, isPrimaryKey: true }),
      column('name', 'TEXT', { nullable: false }),
      column('state', 'TEXT', { nullable: false, defaultValue: "'new'" })
    ];
    expect(columnsLeftEmpty([undefined], targets)).toEqual(['name']);
    expect(columnsLeftEmpty(['name'], targets)).toEqual([]);
  });

  it('keeps digits as text, and a boolean as words only for a text column', () => {
    const targets = [
      column('n', 'INTEGER'),
      column('flag', 'BOOLEAN'),
      column('word', 'VARCHAR(5)')
    ];
    expect(
      rowsToInsert(
        [
          ['12345678901234567890', 'true', 'true', '1'],
          [undefined, 'null', '{"a":1}', '2']
        ],
        ['n', 'flag', 'word', undefined],
        targets,
        'as-shown'
      )
    ).toEqual({
      columns: ['n', 'flag', 'word'],
      rows: [
        ['12345678901234567890', true, 'true'],
        [null, null, '{"a":1}']
      ]
    });
  });

  it('uses only columns the table has', () => {
    expect(rowsToInsert([['1', '2']], ['a', 'gone'], [column('a')], 'as-shown').columns).toEqual([
      'a'
    ]);
  });

  it('does with masked values what was chosen, and only for columns that are inserted', () => {
    const rows = [
      ['1', '"••••"'],
      ['2', '"b"']
    ];
    const targets = [column('id'), column('key')];
    expect(countMaskedRows(rows, ['id', undefined])).toBe(0);
    expect(countMaskedRows(rows, ['id', 'key'])).toBe(1);
    const insert = (choice: Parameters<typeof rowsToInsert>[3]) =>
      rowsToInsert(rows, ['id', 'key'], targets, choice).rows;
    expect(insert('leave-out-rows')).toEqual([['2', 'b']]);
    expect(insert('null')).toEqual([
      ['1', null],
      ['2', 'b']
    ]);
    expect(insert('as-shown')).toEqual([
      ['1', '••••'],
      ['2', 'b']
    ]);
  });
});
