import { describe, it, expect } from 'vitest';
import {
  parsePostgresFormatType,
  canonicalizePostgresType,
  canonicalizePostgresDataType
} from './postgresTypeParsing';

describe('parsePostgresFormatType', () => {
  it('splits a trailing length/precision', () => {
    expect(parsePostgresFormatType('character varying(50)')).toEqual({
      baseType: 'CHARACTER VARYING',
      length: '50'
    });
    expect(parsePostgresFormatType('character(10)')).toEqual({
      baseType: 'CHARACTER',
      length: '10'
    });
    expect(parsePostgresFormatType('numeric(10,2)')).toEqual({
      baseType: 'NUMERIC',
      length: '10,2'
    });
    expect(parsePostgresFormatType('bit varying(10)')).toEqual({
      baseType: 'BIT VARYING',
      length: '10'
    });
  });

  it('handles types with no length/precision at all', () => {
    expect(parsePostgresFormatType('character varying')).toEqual({
      baseType: 'CHARACTER VARYING'
    });
    expect(parsePostgresFormatType('numeric')).toEqual({ baseType: 'NUMERIC' });
    expect(parsePostgresFormatType('double precision')).toEqual({
      baseType: 'DOUBLE PRECISION'
    });
  });

  it('extracts precision embedded before a time-zone suffix, not at the end', () => {
    expect(parsePostgresFormatType('timestamp(3) without time zone')).toEqual({
      baseType: 'TIMESTAMP WITHOUT TIME ZONE',
      length: '3'
    });
    expect(parsePostgresFormatType('time(3) with time zone')).toEqual({
      baseType: 'TIME WITH TIME ZONE',
      length: '3'
    });
  });

  it('handles zone-qualified types with no precision', () => {
    expect(parsePostgresFormatType('timestamp without time zone')).toEqual({
      baseType: 'TIMESTAMP WITHOUT TIME ZONE'
    });
    expect(parsePostgresFormatType('time with time zone')).toEqual({
      baseType: 'TIME WITH TIME ZONE'
    });
  });

  it('degrades safely for field-qualified INTERVAL spellings', () => {
    expect(parsePostgresFormatType('interval')).toEqual({ baseType: 'INTERVAL' });
    // No length is extracted from a field qualifier — the whole thing becomes one opaque
    // base type, same as any other unrecognized/custom type.
    expect(parsePostgresFormatType('interval hour to second')).toEqual({
      baseType: 'INTERVAL HOUR TO SECOND'
    });
  });

  it('strips a trailing array marker before parsing the rest', () => {
    expect(parsePostgresFormatType('text[]')).toEqual({ baseType: 'TEXT', isArray: true });
    expect(parsePostgresFormatType('character varying(50)[]')).toEqual({
      baseType: 'CHARACTER VARYING',
      length: '50',
      isArray: true
    });
    expect(parsePostgresFormatType('timestamp(3) without time zone[]')).toEqual({
      baseType: 'TIMESTAMP WITHOUT TIME ZONE',
      length: '3',
      isArray: true
    });
    expect(parsePostgresFormatType('integer')).toEqual({ baseType: 'INTEGER' });
  });
});

describe('canonicalizePostgresType', () => {
  it('maps catalog spellings that diverge from the app dropdown name', () => {
    expect(canonicalizePostgresType('CHARACTER VARYING')).toBe('VARCHAR');
    expect(canonicalizePostgresType('CHARACTER')).toBe('CHAR');
    expect(canonicalizePostgresType('TIMESTAMP WITHOUT TIME ZONE')).toBe('TIMESTAMP');
    expect(canonicalizePostgresType('TIMESTAMP WITH TIME ZONE')).toBe('TIMESTAMPTZ');
    expect(canonicalizePostgresType('TIME WITHOUT TIME ZONE')).toBe('TIME');
    expect(canonicalizePostgresType('TIME WITH TIME ZONE')).toBe('TIMETZ');
  });

  it('passes through types that already match verbatim', () => {
    expect(canonicalizePostgresType('DOUBLE PRECISION')).toBe('DOUBLE PRECISION');
    expect(canonicalizePostgresType('NUMERIC')).toBe('NUMERIC');
    expect(canonicalizePostgresType('BOOLEAN')).toBe('BOOLEAN');
  });
});

describe('canonicalizePostgresDataType', () => {
  it('normalizes information_schema SQL-standard spellings to the app short name', () => {
    expect(canonicalizePostgresDataType('character varying')).toBe('VARCHAR');
    expect(canonicalizePostgresDataType('character')).toBe('CHAR');
    expect(canonicalizePostgresDataType('timestamp without time zone')).toBe('TIMESTAMP');
    expect(canonicalizePostgresDataType('timestamp with time zone')).toBe('TIMESTAMPTZ');
    expect(canonicalizePostgresDataType('time with time zone')).toBe('TIMETZ');
  });

  it('uppercases builtins that need no alias', () => {
    expect(canonicalizePostgresDataType('integer')).toBe('INTEGER');
    expect(canonicalizePostgresDataType('double precision')).toBe('DOUBLE PRECISION');
    expect(canonicalizePostgresDataType('jsonb')).toBe('JSONB');
    expect(canonicalizePostgresDataType('inet')).toBe('INET');
  });
});
