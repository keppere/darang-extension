import { describe, it, expect } from 'vitest';
import { parsePostgresVersion, isPostgresFeatureSupported } from './postgresVersionGates';

describe('postgresVersionGates', () => {
  describe('parsePostgresVersion', () => {
    it('parses major.minor from a server_version string', () => {
      expect(parsePostgresVersion('14.5')).toEqual({ major: 14, minor: 5 });
      expect(parsePostgresVersion('9.6.24')).toEqual({ major: 9, minor: 6 });
      expect(parsePostgresVersion('16.4')).toEqual({ major: 16, minor: 4 });
    });

    it('handles missing/invalid version strings gracefully', () => {
      expect(parsePostgresVersion(undefined)).toEqual({ major: 0, minor: 0 });
      expect(parsePostgresVersion('unknown')).toEqual({ major: 0, minor: 0 });
    });
  });

  describe('isPostgresFeatureSupported', () => {
    it('gates partitions at PG 10', () => {
      expect(isPostgresFeatureSupported('partitions', '10.0')).toBe(true);
      expect(isPostgresFeatureSupported('partitions', '9.6.24')).toBe(false);
    });

    it('gates generatedColumns at PG 12', () => {
      expect(isPostgresFeatureSupported('generatedColumns', '12.0')).toBe(true);
      expect(isPostgresFeatureSupported('generatedColumns', '11.9')).toBe(false);
    });

    it('gates rls at PG 9.5', () => {
      expect(isPostgresFeatureSupported('rls', '9.5.0')).toBe(true);
      expect(isPostgresFeatureSupported('rls', '9.4.26')).toBe(false);
    });

    it('gates brinIndex at PG 9.5', () => {
      expect(isPostgresFeatureSupported('brinIndex', '9.5.0')).toBe(true);
      expect(isPostgresFeatureSupported('brinIndex', '9.4.26')).toBe(false);
    });

    it('defaults to supported when no version has loaded yet or is unparseable', () => {
      expect(isPostgresFeatureSupported('partitions', undefined)).toBe(true);
      expect(isPostgresFeatureSupported('rls', 'unknown')).toBe(true);
    });
  });
});
