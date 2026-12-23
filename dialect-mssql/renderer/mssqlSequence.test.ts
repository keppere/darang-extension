import { describe, it, expect } from 'vitest';
import {
  buildMssqlSequenceAlter,
  buildMssqlSequenceCreate,
  mssqlSequenceAdvanceSql,
  mssqlSequenceRestartSql,
  mssqlSequenceSetNextSql
} from './mssqlSequence';

const base = {
  schema: 'app',
  name: 'invoice_no',
  incrementBy: '5',
  minVal: '1000',
  maxVal: '',
  cacheSize: '50',
  cycle: false
};

describe('buildMssqlSequenceCreate', () => {
  it('writes a T-SQL CREATE SEQUENCE with bracketed names, no PostgreSQL clauses', () => {
    const sql = buildMssqlSequenceCreate('app', 'inv', base);
    expect(sql).toBe(
      'CREATE SEQUENCE [app].[inv] AS bigint START WITH 1000 INCREMENT BY 5 MINVALUE 1000 NO MAXVALUE NO CYCLE CACHE 50;'
    );
    expect(sql).not.toMatch(/OWNED BY|"/);
  });

  it('starts at 1, not at the type minimum, when no minimum is given', () => {
    expect(buildMssqlSequenceCreate('s', 'n', { ...base, minVal: '' })).toContain(
      'START WITH 1 INCREMENT BY 5 NO MINVALUE'
    );
    expect(
      buildMssqlSequenceCreate('s', 'n', { ...base, minVal: '', incrementBy: '-1' })
    ).not.toContain('START WITH');
  });

  it('escapes a closing bracket in the name and uses NO CACHE for 0', () => {
    expect(buildMssqlSequenceCreate('s', 'a]b', { ...base, cacheSize: '0' })).toContain(
      '[s].[a]]b]'
    );
    expect(buildMssqlSequenceCreate('s', 'x', { ...base, cacheSize: '0' })).toContain('NO CACHE');
  });
});

describe('buildMssqlSequenceAlter', () => {
  it('renames with sp_rename, transfers schema, then alters the options, in that order', () => {
    const sqls = buildMssqlSequenceAlter(base, {
      ...base,
      name: 'inv2',
      schema: 'hr',
      incrementBy: '10',
      cycle: true
    });
    expect(sqls).toEqual([
      "EXEC sp_rename N'[app].[invoice_no]', N'inv2';",
      'ALTER SCHEMA [hr] TRANSFER [app].[inv2];',
      'ALTER SEQUENCE [hr].[inv2] INCREMENT BY 10 CYCLE;'
    ]);
  });

  it('changes only what changed, and says nothing when nothing did', () => {
    expect(buildMssqlSequenceAlter(base, { ...base, maxVal: '9999' })).toEqual([
      'ALTER SEQUENCE [app].[invoice_no] MAXVALUE 9999;'
    ]);
    expect(buildMssqlSequenceAlter(base, { ...base })).toEqual([]);
  });

  it('removes a limit with NO MAXVALUE / NO MINVALUE', () => {
    expect(
      buildMssqlSequenceAlter({ ...base, maxVal: '9' }, { ...base, maxVal: '', minVal: '' })
    ).toEqual(['ALTER SEQUENCE [app].[invoice_no] NO MINVALUE NO MAXVALUE;']);
  });
});

describe('sequence actions', () => {
  it('advances with NEXT VALUE FOR, restarts, and sets the next value', () => {
    expect(mssqlSequenceAdvanceSql('app', 'inv')).toBe('SELECT NEXT VALUE FOR [app].[inv] AS val;');
    expect(mssqlSequenceRestartSql('app', 'inv')).toBe('ALTER SEQUENCE [app].[inv] RESTART;');
    expect(mssqlSequenceSetNextSql('app', 'inv', 2000)).toBe(
      'ALTER SEQUENCE [app].[inv] RESTART WITH 2000;'
    );
    // A bigint past 2^53 must not pass through a JS number.
    expect(mssqlSequenceSetNextSql('app', 'inv', '9007199254740995')).toBe(
      'ALTER SEQUENCE [app].[inv] RESTART WITH 9007199254740995;'
    );
    expect(() => mssqlSequenceSetNextSql('app', 'inv', '1; DROP TABLE x')).toThrow();
  });
});
