import { describe, it, expect } from 'vitest';
import { parseMySQLVersion, isMySQLFeatureSupported } from './versionGates';

describe('versionGates', () => {
  describe('parseMySQLVersion', () => {
    it('should parse standard MySQL version', () => {
      expect(parseMySQLVersion('8.0.25')).toEqual({
        major: 8,
        minor: 0,
        patch: 25,
        isMariaDB: false
      });
      expect(parseMySQLVersion('5.7.34-log')).toEqual({
        major: 5,
        minor: 7,
        patch: 34,
        isMariaDB: false
      });
    });

    it('should parse MariaDB version', () => {
      expect(parseMySQLVersion('10.4.19-MariaDB')).toEqual({
        major: 10,
        minor: 4,
        patch: 19,
        isMariaDB: true
      });
      expect(parseMySQLVersion('10.11.19-MariaDB-ubu2204')).toEqual({
        major: 10,
        minor: 11,
        patch: 19,
        isMariaDB: true
      });
      expect(parseMySQLVersion('5.5.5-10.11.8-MariaDB')).toEqual({
        major: 10,
        minor: 11,
        patch: 8,
        isMariaDB: true
      });
      expect(parseMySQLVersion('11.4.13-MariaDB')).toEqual({
        major: 11,
        minor: 4,
        patch: 13,
        isMariaDB: true
      });
      expect(parseMySQLVersion('5.5.5-10.6.4-MariaDB')).toEqual({
        major: 10,
        minor: 6,
        patch: 4,
        isMariaDB: true
      });
    });

    it('should handle MySQL 8.4 and proxy comments', () => {
      expect(parseMySQLVersion('8.4.0')).toEqual({
        major: 8,
        minor: 4,
        patch: 0,
        isMariaDB: false
      });
      expect(parseMySQLVersion('8.4.0', 'ProxySQL')).toEqual({
        major: 8,
        minor: 4,
        patch: 0,
        isMariaDB: false
      });
      expect(parseMySQLVersion('8.0.30', 'MariaDB Server')).toEqual({
        major: 8,
        minor: 0,
        patch: 30,
        isMariaDB: true
      });
    });

    it('should handle invalid version strings gracefully', () => {
      expect(parseMySQLVersion(undefined)).toEqual({
        major: 0,
        minor: 0,
        patch: 0,
        isMariaDB: false
      });
      expect(parseMySQLVersion('')).toEqual({ major: 0, minor: 0, patch: 0, isMariaDB: false });
      expect(parseMySQLVersion('unknown')).toEqual({
        major: 0,
        minor: 0,
        patch: 0,
        isMariaDB: false
      });
    });
  });

  describe('isMySQLFeatureSupported', () => {
    it('gates checkConstraints at MySQL 8.0.16 / MariaDB 10.2.1', () => {
      expect(isMySQLFeatureSupported('checkConstraints', '8.0.25')).toBe(true);
      expect(isMySQLFeatureSupported('checkConstraints', '8.0.16')).toBe(true);
      expect(isMySQLFeatureSupported('checkConstraints', '8.0.15')).toBe(false);
      expect(isMySQLFeatureSupported('checkConstraints', '5.7.34')).toBe(false);
      expect(isMySQLFeatureSupported('checkConstraints', '10.2.1-MariaDB')).toBe(true);
      expect(isMySQLFeatureSupported('checkConstraints', '10.2.0-MariaDB')).toBe(false);
      expect(isMySQLFeatureSupported('checkConstraints', '10.1.48-MariaDB')).toBe(false);
    });

    it('gates generatedColumns at MySQL 5.7.6 / MariaDB 10.2.0', () => {
      expect(isMySQLFeatureSupported('generatedColumns', '8.0.25')).toBe(true);
      expect(isMySQLFeatureSupported('generatedColumns', '5.7.6')).toBe(true);
      expect(isMySQLFeatureSupported('generatedColumns', '5.7.5')).toBe(false);
      expect(isMySQLFeatureSupported('generatedColumns', '5.6.50')).toBe(false);
      expect(isMySQLFeatureSupported('generatedColumns', '10.2.0-MariaDB')).toBe(true);
      expect(isMySQLFeatureSupported('generatedColumns', '10.1.48-MariaDB')).toBe(false);
    });

    it('gates jsonType at MySQL 5.7.8 / MariaDB 10.2.7', () => {
      expect(isMySQLFeatureSupported('jsonType', '5.7.8')).toBe(true);
      expect(isMySQLFeatureSupported('jsonType', '5.7.7')).toBe(false);
      expect(isMySQLFeatureSupported('jsonType', '5.6.50')).toBe(false);
      expect(isMySQLFeatureSupported('jsonType', '10.2.7-MariaDB')).toBe(true);
      expect(isMySQLFeatureSupported('jsonType', '10.2.6-MariaDB')).toBe(false);
    });

    it('gates checkConstraintsEnforcement at MySQL 8.0.16+ and never on MariaDB', () => {
      expect(isMySQLFeatureSupported('checkConstraintsEnforcement', '8.0.25')).toBe(true);
      expect(isMySQLFeatureSupported('checkConstraintsEnforcement', '8.0.16')).toBe(true);
      expect(isMySQLFeatureSupported('checkConstraintsEnforcement', '8.0.15')).toBe(false);
      expect(isMySQLFeatureSupported('checkConstraintsEnforcement', '10.11.19-MariaDB')).toBe(
        false
      );
      expect(isMySQLFeatureSupported('checkConstraintsEnforcement', '11.4.13-MariaDB')).toBe(false);
    });

    it('gates spatialSridSupported at MySQL 8.0.0+ and never on MariaDB', () => {
      expect(isMySQLFeatureSupported('spatialSridSupported', '8.0.0')).toBe(true);
      expect(isMySQLFeatureSupported('spatialSridSupported', '8.0.25')).toBe(true);
      expect(isMySQLFeatureSupported('spatialSridSupported', '5.7.34')).toBe(false);
      expect(isMySQLFeatureSupported('spatialSridSupported', '10.11.19-MariaDB')).toBe(false);
      expect(isMySQLFeatureSupported('spatialSridSupported', '11.4.13-MariaDB')).toBe(false);
    });

    it('defaults to supported when no version has loaded yet', () => {
      expect(isMySQLFeatureSupported('checkConstraints', undefined)).toBe(true);
      expect(isMySQLFeatureSupported('generatedColumns', undefined)).toBe(true);
      expect(isMySQLFeatureSupported('jsonType', undefined)).toBe(true);
    });

    it('defaults to supported for an unparseable but truthy version string (e.g. adapters reporting "Unknown")', () => {
      expect(isMySQLFeatureSupported('checkConstraints', 'Unknown')).toBe(true);
      expect(isMySQLFeatureSupported('generatedColumns', 'Unknown')).toBe(true);
      expect(isMySQLFeatureSupported('jsonType', 'Unknown')).toBe(true);
    });
  });
});
