import { describe, it, expect } from 'vitest';
import { mapMysqlToPostgresType } from './postgresTypeMap';

describe('mapMysqlToPostgresType', () => {
  it('should map datetime and timestamp to timestamp', () => {
    expect(mapMysqlToPostgresType('datetime')).toBe('timestamp');
    expect(mapMysqlToPostgresType('timestamp')).toBe('timestamp');
  });

  it('should map tinyint(1) to boolean', () => {
    expect(mapMysqlToPostgresType('tinyint(1)')).toBe('boolean');
  });

  it('should map int to integer', () => {
    expect(mapMysqlToPostgresType('int(11)')).toBe('integer');
  });

  it('should map blobs to bytea', () => {
    expect(mapMysqlToPostgresType('longblob')).toBe('bytea');
  });
});
