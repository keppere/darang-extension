import { describe, it, expect } from 'vitest';
import { mysqlDialect, pickKeyColumns } from './mysqlDialect';

const columns = ['id', 'tenant', 'email', 'code'].map(name => ({ name, type: 'int' }));
const idx = (idx: string, seq: number, col: string | null, over: Record<string, unknown> = {}) => ({
  idx,
  nonUnique: 0,
  seq,
  col,
  nullable: '',
  sub: null,
  ...over
});

describe('pickKeyColumns', () => {
  it('prefers the primary key', () => {
    const rows = [
      idx('uq_email', 1, 'email'),
      idx('PRIMARY', 1, 'tenant'),
      idx('PRIMARY', 2, 'id')
    ];
    expect(pickKeyColumns(rows, columns)?.map(c => c.name)).toEqual(['tenant', 'id']);
  });

  it('falls back to the shortest unique index of non-null columns', () => {
    const rows = [idx('uq_two', 1, 'tenant'), idx('uq_two', 2, 'code'), idx('uq_one', 1, 'email')];
    expect(pickKeyColumns(rows, columns)?.map(c => c.name)).toEqual(['email']);
  });

  it('skips non-unique, nullable, prefix and expression indexes', () => {
    const rows = [
      idx('ix', 1, 'id', { nonUnique: 1 }),
      idx('uq_null', 1, 'email', { nullable: 'YES' }),
      idx('uq_prefix', 1, 'code', { sub: 10 }),
      idx('uq_expr', 1, null)
    ];
    expect(pickKeyColumns(rows, columns)).toBeNull();
  });

  it('returns null for a table with no index at all', () => {
    expect(pickKeyColumns([], columns)).toBeNull();
  });

  it('does not use an index on a column that is not copied', () => {
    expect(pickKeyColumns([idx('uq', 1, 'generated_col')], columns)).toBeNull();
  });
});

describe('mysqlDialect', () => {
  it('registers under mysql with the dump write session preamble', () => {
    expect(mysqlDialect.id).toBe('mysql');
    expect(mysqlDialect.label).toBe('MySQL');
    expect(mysqlDialect.session).toEqual({
      sqlMode: 'NO_AUTO_VALUE_ON_ZERO',
      timeZone: '+00:00',
      foreignKeyChecks: false,
      uniqueChecks: true,
      lockWaitTimeoutSec: 60
    });
  });
});
