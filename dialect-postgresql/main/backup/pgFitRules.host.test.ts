import { describe, expect, it } from 'vitest';
import { fitWarnings, type ObjectDefinition, type ServerIdentity } from '@host/main/backup';
import { PG_FIT_RULES } from './pgFitRules';

const id = (over: Partial<ServerIdentity>): ServerIdentity => ({
  flavor: 'mysql',
  version: '8.0.46',
  series: '8.0',
  pin: 'a',
  maxAllowedPacket: 0,
  ...over
});

const table = (name: string, ddl: string): ObjectDefinition => ({
  ref: { kind: 'table', name },
  ddl,
  signature: ddl
});

describe('fitWarnings (PostgreSQL)', () => {
  const pg = (n: number) => id({ flavor: 'postgresql', version: `${n}.0`, series: String(n) });
  it('finds NULLS NOT DISTINCT on a PostgreSQL 14 destination only', () => {
    const t = {
      ...table('t', 'x'),
      statements: [
        'CREATE TABLE s.t (a int)',
        'CREATE UNIQUE INDEX i ON s.t (a) NULLS NOT DISTINCT'
      ]
    };
    expect(fitWarnings(PG_FIT_RULES, pg(16), pg(14), [t])).toHaveLength(1);
    expect(fitWarnings(PG_FIT_RULES, pg(16), pg(17), [t])).toEqual([]);
  });
});
