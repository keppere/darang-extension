import { describe, it, expect } from 'vitest';
import { stripPostgresDefaultCast } from './postgresDefaultValue';

describe('stripPostgresDefaultCast', () => {
  it('strips a quoted literal with a trailing type cast', () => {
    expect(stripPostgresDefaultCast("'member'::user_role")).toBe('member');
    expect(stripPostgresDefaultCast("'2024-01-01'::date")).toBe('2024-01-01');
    expect(stripPostgresDefaultCast("'{}'::jsonb")).toBe('{}');
    expect(stripPostgresDefaultCast("'hello'::character varying")).toBe('hello');
  });

  it('strips a quoted literal with no cast at all', () => {
    expect(stripPostgresDefaultCast("'hello'")).toBe('hello');
  });

  it('unescapes doubled single quotes inside the literal', () => {
    expect(stripPostgresDefaultCast("'it''s'::text")).toBe("it's");
  });

  it('passes through non-literal defaults unchanged', () => {
    expect(stripPostgresDefaultCast('0')).toBe('0');
    expect(stripPostgresDefaultCast('now()')).toBe('now()');
    expect(stripPostgresDefaultCast('TRUE')).toBe('TRUE');
    expect(stripPostgresDefaultCast('NULL')).toBe('NULL');
    expect(stripPostgresDefaultCast('CURRENT_TIMESTAMP')).toBe('CURRENT_TIMESTAMP');
  });

  it('passes through an already-bare value unchanged', () => {
    expect(stripPostgresDefaultCast('hello')).toBe('hello');
  });
});
