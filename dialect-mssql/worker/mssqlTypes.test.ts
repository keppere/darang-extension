import { describe, it, expect } from 'vitest';
import { TYPES } from 'tedious';
import {
  TYPE_NAME_TO_TEDIOUS,
  inferTediousType,
  mapDeclaredTypeToTedious,
  parseDeclaredTypeOptions,
  formatMssqlType,
  tediousRuntimeTypeToDisplayName,
  TEDIOUS_TYPE_TO_SQL_DISPLAY,
  mssqlTemporalKind
} from './mssqlTypes';

describe('mssqlTypes', () => {
  describe('TYPE_NAME_TO_TEDIOUS', () => {
    it('maps standard SQL Server types to tedious TYPES', () => {
      expect(TYPE_NAME_TO_TEDIOUS.int).toBe(TYPES.Int);
      expect(TYPE_NAME_TO_TEDIOUS.bigint).toBe(TYPES.BigInt);
      expect(TYPE_NAME_TO_TEDIOUS.varchar).toBe(TYPES.VarChar);
      expect(TYPE_NAME_TO_TEDIOUS.nvarchar).toBe(TYPES.NVarChar);
      expect(TYPE_NAME_TO_TEDIOUS.datetime2).toBe(TYPES.DateTime2);
      expect(TYPE_NAME_TO_TEDIOUS.bit).toBe(TYPES.Bit);
      expect(TYPE_NAME_TO_TEDIOUS.uniqueidentifier).toBe(TYPES.UniqueIdentifier);
    });
  });

  describe('inferTediousType', () => {
    it('infers null/undefined as NVarChar with null value', () => {
      expect(inferTediousType(null)).toEqual({ type: TYPES.NVarChar, value: null });
      expect(inferTediousType(undefined)).toEqual({ type: TYPES.NVarChar, value: null });
    });

    it('infers boolean as Bit', () => {
      expect(inferTediousType(true)).toEqual({ type: TYPES.Bit, value: true });
      expect(inferTediousType(false)).toEqual({ type: TYPES.Bit, value: false });
    });

    it('infers 32-bit integer as Int and out-of-range as BigInt', () => {
      expect(inferTediousType(42)).toEqual({ type: TYPES.Int, value: 42 });
      expect(inferTediousType(-2147483648)).toEqual({ type: TYPES.Int, value: -2147483648 });
      expect(inferTediousType(2147483648)).toEqual({ type: TYPES.BigInt, value: 2147483648 });
    });

    it('infers bigint primitive as BigInt', () => {
      expect(inferTediousType(9007199254740993n)).toEqual({
        type: TYPES.BigInt,
        value: 9007199254740993n
      });
    });

    it('infers float numbers as Float', () => {
      expect(inferTediousType(3.14159)).toEqual({ type: TYPES.Float, value: 3.14159 });
    });

    it('infers Date as DateTime2', () => {
      const d = new Date('2026-01-01T12:00:00Z');
      expect(inferTediousType(d)).toEqual({ type: TYPES.DateTime2, value: d });
    });

    it('infers bytes that lost the Buffer class as VarBinary', () => {
      const { type, value } = inferTediousType(new Uint8Array([1, 2]));
      expect(type).toBe(TYPES.VarBinary);
      expect(Buffer.isBuffer(value)).toBe(true);
    });

    it('infers Buffer as VarBinary', () => {
      const buf = Buffer.from('hello');
      expect(inferTediousType(buf)).toEqual({ type: TYPES.VarBinary, value: buf });
    });

    it('infers strings and arbitrary objects as NVarChar', () => {
      expect(inferTediousType('hello')).toEqual({ type: TYPES.NVarChar, value: 'hello' });
      expect(inferTediousType({ foo: 'bar' })).toEqual({
        type: TYPES.NVarChar,
        value: '[object Object]'
      });
    });
  });

  describe('mapDeclaredTypeToTedious', () => {
    it('strips lengths/precisions and maps to tedious types', () => {
      expect(mapDeclaredTypeToTedious('varchar(255)')).toBe(TYPES.VarChar);
      expect(mapDeclaredTypeToTedious('nvarchar(max)')).toBe(TYPES.NVarChar);
      expect(mapDeclaredTypeToTedious('decimal(18, 2)')).toBe(TYPES.Decimal);
      expect(mapDeclaredTypeToTedious('datetime2(7)')).toBe(TYPES.DateTime2);
    });

    it('handles whitespace and case insensitivity', () => {
      expect(mapDeclaredTypeToTedious('  BIGINT ')).toBe(TYPES.BigInt);
      expect(mapDeclaredTypeToTedious('NVarChar(50)')).toBe(TYPES.NVarChar);
    });

    it('falls back to NVarChar for unknown types', () => {
      expect(mapDeclaredTypeToTedious('geometry')).toBe(TYPES.NVarChar);
      expect(mapDeclaredTypeToTedious('custom_user_type')).toBe(TYPES.NVarChar);
    });
  });

  describe('formatMssqlType', () => {
    it('formats nvarchar and nchar with length / 2', () => {
      expect(formatMssqlType('nvarchar', 510)).toBe('NVARCHAR(255)');
      expect(formatMssqlType('nchar', 20)).toBe('NCHAR(10)');
      expect(formatMssqlType('nvarchar', -1)).toBe('NVARCHAR(MAX)');
    });

    it('formats varchar, char, varbinary with byte length', () => {
      expect(formatMssqlType('varchar', 50)).toBe('VARCHAR(50)');
      expect(formatMssqlType('char', 1)).toBe('CHAR(1)');
      expect(formatMssqlType('varbinary', 8000)).toBe('VARBINARY(8000)');
      expect(formatMssqlType('varchar', -1)).toBe('VARCHAR(MAX)');
      expect(formatMssqlType('varbinary', -1)).toBe('VARBINARY(MAX)');
    });

    it('formats decimal and numeric with precision and scale', () => {
      expect(formatMssqlType('decimal', undefined, 10, 2)).toBe('DECIMAL(10,2)');
      expect(formatMssqlType('numeric', undefined, 18, 0)).toBe('NUMERIC(18,0)');
      expect(formatMssqlType('decimal', undefined, 5)).toBe('DECIMAL(5)');
      expect(formatMssqlType('decimal')).toBe('DECIMAL');
    });

    it('formats float with precision only when different from default 53', () => {
      expect(formatMssqlType('float', undefined, 53)).toBe('FLOAT');
      expect(formatMssqlType('float', undefined, 24)).toBe('FLOAT(24)');
      expect(formatMssqlType('float')).toBe('FLOAT');
    });

    it('formats datetime2, datetimeoffset, and time with scale', () => {
      expect(formatMssqlType('datetime2', undefined, undefined, 7)).toBe('DATETIME2(7)');
      expect(formatMssqlType('datetime2', undefined, undefined, 3)).toBe('DATETIME2(3)');
      expect(formatMssqlType('time', undefined, undefined, 0)).toBe('TIME(0)');
      expect(formatMssqlType('datetimeoffset', undefined, undefined, 7)).toBe('DATETIMEOFFSET(7)');
    });

    it('formats standard scalar types in uppercase without arguments', () => {
      expect(formatMssqlType('int')).toBe('INT');
      expect(formatMssqlType('bigint')).toBe('BIGINT');
      expect(formatMssqlType('bit')).toBe('BIT');
      expect(formatMssqlType('uniqueidentifier')).toBe('UNIQUEIDENTIFIER');
      expect(formatMssqlType('date')).toBe('DATE');
      expect(formatMssqlType('datetime')).toBe('DATETIME');
    });
  });

  describe('tediousRuntimeTypeToDisplayName', () => {
    it('maps tedious runtime type constants to standard SQL keywords', () => {
      expect(tediousRuntimeTypeToDisplayName('Int')).toBe('INT');
      expect(tediousRuntimeTypeToDisplayName('IntN')).toBe('INT');
      expect(tediousRuntimeTypeToDisplayName('VarChar')).toBe('VARCHAR');
      expect(tediousRuntimeTypeToDisplayName('NVarChar')).toBe('NVARCHAR');
      expect(tediousRuntimeTypeToDisplayName('BigInt')).toBe('BIGINT');
      expect(tediousRuntimeTypeToDisplayName('Bit')).toBe('BIT');
      expect(tediousRuntimeTypeToDisplayName('Decimal')).toBe('DECIMAL');
      expect(tediousRuntimeTypeToDisplayName('DecimalN')).toBe('DECIMAL');
      expect(tediousRuntimeTypeToDisplayName('Numeric')).toBe('NUMERIC');
      expect(tediousRuntimeTypeToDisplayName('DateTime2')).toBe('DATETIME2');
      expect(tediousRuntimeTypeToDisplayName('DateTimeOffset')).toBe('DATETIMEOFFSET');
      expect(tediousRuntimeTypeToDisplayName('UniqueIdentifier')).toBe('UNIQUEIDENTIFIER');
    });

    it('maps Variant to SQL_VARIANT', () => {
      expect(tediousRuntimeTypeToDisplayName('Variant')).toBe('SQL_VARIANT');
    });

    it('maps object with name property', () => {
      expect(tediousRuntimeTypeToDisplayName({ name: 'SmallMoney' })).toBe('SMALLMONEY');
      expect(tediousRuntimeTypeToDisplayName({ name: 'FloatN' })).toBe('FLOAT');
    });

    it('handles UDT types with and without udtTypeName', () => {
      expect(tediousRuntimeTypeToDisplayName('UDT')).toBe('UDT');
      expect(tediousRuntimeTypeToDisplayName('UDT', 'geometry')).toBe('GEOMETRY');
      expect(tediousRuntimeTypeToDisplayName('UDT', 'geography')).toBe('GEOGRAPHY');
      expect(tediousRuntimeTypeToDisplayName('UDT', 'hierarchyid')).toBe('HIERARCHYID');
    });

    it('falls back to uppercase rawName or UNKNOWN', () => {
      expect(tediousRuntimeTypeToDisplayName('custom_unknown_type')).toBe('CUSTOM_UNKNOWN_TYPE');
      expect(tediousRuntimeTypeToDisplayName(undefined)).toBe('UNKNOWN');
      expect(tediousRuntimeTypeToDisplayName('')).toBe('UNKNOWN');
    });

    it('maps all keys in TEDIOUS_TYPE_TO_SQL_DISPLAY', () => {
      for (const [key, expected] of Object.entries(TEDIOUS_TYPE_TO_SQL_DISPLAY)) {
        expect(tediousRuntimeTypeToDisplayName(key)).toBe(expected);
      }
    });
  });

  describe('parseDeclaredTypeOptions', () => {
    it('parses length for string types', () => {
      expect(parseDeclaredTypeOptions('VARCHAR(50)')).toEqual({ length: 50 });
      expect(parseDeclaredTypeOptions('char(10)')).toEqual({ length: 10 });
      expect(parseDeclaredTypeOptions('NVARCHAR(255)')).toEqual({ length: 255 });
      expect(parseDeclaredTypeOptions('nchar(20)')).toEqual({ length: 20 });
    });

    it('parses length Infinity for MAX string and binary types', () => {
      expect(parseDeclaredTypeOptions('VARCHAR(MAX)')).toEqual({ length: Infinity });
      expect(parseDeclaredTypeOptions('nvarchar(max)')).toEqual({ length: Infinity });
      expect(parseDeclaredTypeOptions('varbinary(MAX)')).toEqual({ length: Infinity });
    });

    it('parses length for binary types', () => {
      expect(parseDeclaredTypeOptions('BINARY(16)')).toEqual({ length: 16 });
      expect(parseDeclaredTypeOptions('varbinary(100)')).toEqual({ length: 100 });
    });

    it('parses precision and scale for decimal and numeric types', () => {
      expect(parseDeclaredTypeOptions('DECIMAL(10,2)')).toEqual({ precision: 10, scale: 2 });
      expect(parseDeclaredTypeOptions('numeric(18, 4)')).toEqual({ precision: 18, scale: 4 });
      expect(parseDeclaredTypeOptions('DECIMAL(10)')).toEqual({ precision: 10, scale: 0 });
    });

    it('parses scale for time and datetime types', () => {
      expect(parseDeclaredTypeOptions('TIME(3)')).toEqual({ scale: 3 });
      expect(parseDeclaredTypeOptions('datetime2(7)')).toEqual({ scale: 7 });
      expect(parseDeclaredTypeOptions('datetimeoffset(4)')).toEqual({ scale: 4 });
      expect(parseDeclaredTypeOptions('time(0)')).toEqual({ scale: 0 });
    });

    it('parses precision for float', () => {
      expect(parseDeclaredTypeOptions('FLOAT(24)')).toEqual({ precision: 24 });
    });

    it('returns undefined for types without length or precision suffix', () => {
      expect(parseDeclaredTypeOptions('INT')).toBeUndefined();
      expect(parseDeclaredTypeOptions('bigint')).toBeUndefined();
      expect(parseDeclaredTypeOptions('bit')).toBeUndefined();
      expect(parseDeclaredTypeOptions('uniqueidentifier')).toBeUndefined();
      expect(parseDeclaredTypeOptions('date')).toBeUndefined();
      expect(parseDeclaredTypeOptions('datetime')).toBeUndefined();
    });
  });
});

describe('mssqlTemporalKind', () => {
  it('treats datetimeoffset as an instant and the other date/time types as wall clocks', () => {
    expect(mssqlTemporalKind({ typeName: 'DateTimeOffset' })).toBe('instant');
    expect(mssqlTemporalKind({ type: { name: 'DateTime2' } })).toBe('wallclock');
    expect(mssqlTemporalKind({ type: { name: 'DateTimeN' } })).toBe('wallclock');
    expect(mssqlTemporalKind({ typeName: 'SmallDateTime' })).toBe('wallclock');
    expect(mssqlTemporalKind({ typeName: 'Date' })).toBe('date');
    expect(mssqlTemporalKind({ typeName: 'Time' })).toBe('time');
    expect(mssqlTemporalKind({ typeName: 'VarChar' })).toBeUndefined();
    expect(mssqlTemporalKind({})).toBeUndefined();
  });
});

// 1.6.0 UAT R-3: IntN covers tinyint to bigint; a bigint column was headed INT.
describe('tediousRuntimeTypeToDisplayName with the column size', () => {
  it.each([
    ['IntN', 1, 'TINYINT'],
    ['IntN', 2, 'SMALLINT'],
    ['IntN', 4, 'INT'],
    ['IntN', 8, 'BIGINT'],
    ['FloatN', 4, 'REAL'],
    ['FloatN', 8, 'FLOAT'],
    ['MoneyN', 4, 'SMALLMONEY'],
    ['DateTimeN', 4, 'SMALLDATETIME']
  ])('names %s of %i bytes %s', (name, length, display) => {
    expect(tediousRuntimeTypeToDisplayName(name, undefined, length)).toBe(display);
  });
});
