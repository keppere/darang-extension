import { describe, it, expect } from 'vitest';
import { parseProductMajorVersion, mssqlVersionGates } from './mssqlVersionGates';

describe('mssqlVersionGates', () => {
  describe('parseProductMajorVersion', () => {
    it('parses numeric input', () => {
      expect(parseProductMajorVersion(16)).toBe(16);
      expect(parseProductMajorVersion(16.5)).toBe(16);
    });

    it('parses version strings with dotted components', () => {
      expect(parseProductMajorVersion('13.0.4001.0')).toBe(13);
      expect(parseProductMajorVersion('14.0.1000.169')).toBe(14);
      expect(parseProductMajorVersion('15.0.2000.5')).toBe(15);
      expect(parseProductMajorVersion('16.0.1000.6 (RTM)')).toBe(16);
      expect(parseProductMajorVersion('17.0.0-preview')).toBe(17);
    });

    it('returns 0 for null, undefined, or invalid inputs', () => {
      expect(parseProductMajorVersion(undefined)).toBe(0);
      expect(parseProductMajorVersion(null)).toBe(0);
      expect(parseProductMajorVersion('')).toBe(0);
      expect(parseProductMajorVersion('unknown')).toBe(0);
      expect(parseProductMajorVersion(NaN)).toBe(0);
    });
  });

  describe('mssqlVersionGates version matrix', () => {
    function gatesFor(version: number | string) {
      return {
        supportsCreateOrAlter: mssqlVersionGates.supportsCreateOrAlter(version),
        supportsDropIfExists: mssqlVersionGates.supportsDropIfExists(version),
        supportsStringAgg: mssqlVersionGates.supportsStringAgg(version),
        supportsUtf8Collations: mssqlVersionGates.supportsUtf8Collations(version),
        supportsLedger: mssqlVersionGates.supportsLedger(version),
        supportsGreatestLeast: mssqlVersionGates.supportsGreatestLeast(version),
        supportsJsonType: mssqlVersionGates.supportsJsonType(version),
        supportsVectorType: mssqlVersionGates.supportsVectorType(version)
      };
    }

    it('gates features correctly for SQL Server 2014 (version 12)', () => {
      expect(gatesFor(12)).toEqual({
        supportsCreateOrAlter: false,
        supportsDropIfExists: false,
        supportsStringAgg: false,
        supportsUtf8Collations: false,
        supportsLedger: false,
        supportsGreatestLeast: false,
        supportsJsonType: false,
        supportsVectorType: false
      });
    });

    it('gates features correctly for SQL Server 2016 (version 13)', () => {
      expect(gatesFor('13.0.5026.0')).toEqual({
        supportsCreateOrAlter: true,
        supportsDropIfExists: true,
        supportsStringAgg: false,
        supportsUtf8Collations: false,
        supportsLedger: false,
        supportsGreatestLeast: false,
        supportsJsonType: false,
        supportsVectorType: false
      });
    });

    it('gates features correctly for SQL Server 2017 (version 14)', () => {
      expect(gatesFor(14)).toEqual({
        supportsCreateOrAlter: true,
        supportsDropIfExists: true,
        supportsStringAgg: true,
        supportsUtf8Collations: false,
        supportsLedger: false,
        supportsGreatestLeast: false,
        supportsJsonType: false,
        supportsVectorType: false
      });
    });

    it('gates features correctly for SQL Server 2019 (version 15)', () => {
      expect(gatesFor(15)).toEqual({
        supportsCreateOrAlter: true,
        supportsDropIfExists: true,
        supportsStringAgg: true,
        supportsUtf8Collations: true,
        supportsLedger: false,
        supportsGreatestLeast: false,
        supportsJsonType: false,
        supportsVectorType: false
      });
    });

    it('gates features correctly for SQL Server 2022 (version 16)', () => {
      expect(gatesFor(16)).toEqual({
        supportsCreateOrAlter: true,
        supportsDropIfExists: true,
        supportsStringAgg: true,
        supportsUtf8Collations: true,
        supportsLedger: true,
        supportsGreatestLeast: true,
        supportsJsonType: false,
        supportsVectorType: false
      });
    });

    it('gates features correctly for SQL Server 2025 (version 17)', () => {
      expect(gatesFor(17)).toEqual({
        supportsCreateOrAlter: true,
        supportsDropIfExists: true,
        supportsStringAgg: true,
        supportsUtf8Collations: true,
        supportsLedger: true,
        supportsGreatestLeast: true,
        supportsJsonType: true,
        supportsVectorType: true
      });
    });
  });

  describe('mssqlVersionGates individual methods', () => {
    it('tests individual gate functions', () => {
      expect(mssqlVersionGates.supportsCreateOrAlter(13)).toBe(true);
      expect(mssqlVersionGates.supportsCreateOrAlter(12)).toBe(false);

      expect(mssqlVersionGates.supportsDropIfExists(13)).toBe(true);
      expect(mssqlVersionGates.supportsDropIfExists(12)).toBe(false);

      expect(mssqlVersionGates.supportsStringAgg(14)).toBe(true);
      expect(mssqlVersionGates.supportsStringAgg(13)).toBe(false);

      expect(mssqlVersionGates.supportsUtf8Collations(15)).toBe(true);
      expect(mssqlVersionGates.supportsUtf8Collations(14)).toBe(false);

      expect(mssqlVersionGates.supportsLedger(16)).toBe(true);
      expect(mssqlVersionGates.supportsLedger(15)).toBe(false);

      expect(mssqlVersionGates.supportsGreatestLeast(16)).toBe(true);
      expect(mssqlVersionGates.supportsGreatestLeast(15)).toBe(false);

      expect(mssqlVersionGates.supportsJsonType(17)).toBe(true);
      expect(mssqlVersionGates.supportsJsonType(16)).toBe(false);

      expect(mssqlVersionGates.supportsVectorType(17)).toBe(true);
      expect(mssqlVersionGates.supportsVectorType(16)).toBe(false);
    });
  });
});
