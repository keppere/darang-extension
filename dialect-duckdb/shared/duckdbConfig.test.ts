import { describe, it, expect } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { planDuckdbOpen, validateDuckdbOptions } from './duckdbConfig';

const base = (over: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
  id: 'c',
  name: 'c',
  dialect: 'duckdb',
  host: '',
  port: 0,
  user: '',
  filePath: '/data/a.duckdb',
  ...over
});
const exists = () => true;
const missing = () => false;

describe('planDuckdbOpen', () => {
  it('keeps extension installs off and community extensions out by default', () => {
    const plan = planDuckdbOpen(base(), exists);
    expect(plan.options.autoinstall_known_extensions).toBe('false');
    expect(plan.options.allow_community_extensions).toBe('false');
    expect(plan.readOnly).toBe(false);
    expect(plan.path).toBe('/data/a.duckdb');
  });

  it('turns auto-install on only when the connection asks for it, and still never community extensions', () => {
    const plan = planDuckdbOpen(base({ duckdbOptions: { allowExtensionInstall: true } }), exists);
    expect(plan.options.autoinstall_known_extensions).toBe('true');
    expect(plan.options.allow_community_extensions).toBe('false');
  });

  it('runs every connection in UTC', () => {
    expect(planDuckdbOpen(base(), exists).sessionStatements).toEqual([`SET TimeZone = 'UTC'`]);
  });

  it('opens :memory: for an empty path and ignores read-only on it', () => {
    const plan = planDuckdbOpen(
      base({ filePath: '  ', duckdbOptions: { readOnly: true } }),
      missing
    );
    expect(plan.inMemory).toBe(true);
    expect(plan.path).toBe(':memory:');
    expect(plan.readOnly).toBe(false);
    expect(plan.options.access_mode).toBeUndefined();
  });

  it('maps read-only to access_mode and refuses a read-only open of a missing file', () => {
    const ro = planDuckdbOpen(base({ duckdbOptions: { readOnly: true } }), exists);
    expect(ro.options.access_mode).toBe('READ_ONLY');
    expect(() => planDuckdbOpen(base({ duckdbOptions: { readOnly: true } }), missing)).toThrow(
      /no DuckDB file/
    );
  });

  it('refuses a missing file when "file must exist" is on, with a stable code', () => {
    try {
      planDuckdbOpen(base({ duckdbOptions: { fileMustExist: true } }), missing);
      expect.unreachable();
    } catch (err) {
      expect((err as { code: string }).code).toBe('DUCKDB_NOT_FOUND');
    }
    expect(() =>
      planDuckdbOpen(base({ duckdbOptions: { fileMustExist: true } }), exists)
    ).not.toThrow();
  });

  it('applies the storage version only to a file that does not exist yet', () => {
    const opts = { duckdbOptions: { storageVersion: 'v1.4.0' } };
    expect(planDuckdbOpen(base(opts), missing).options.storage_compatibility_version).toBe(
      'v1.4.0'
    );
    expect(
      planDuckdbOpen(base(opts), exists).options.storage_compatibility_version
    ).toBeUndefined();
    expect(
      planDuckdbOpen(base({ filePath: ':memory:', ...opts }), missing).options
        .storage_compatibility_version
    ).toBeUndefined();
  });

  it('rejects values that would reach SET as SQL text', () => {
    expect(() =>
      planDuckdbOpen(base({ duckdbOptions: { storageVersion: "v1'; DROP" } }), missing)
    ).toThrow(/storage version/);
    expect(() =>
      planDuckdbOpen(base({ duckdbOptions: { memoryLimit: "1GB'; --" } }), exists)
    ).toThrow(/memory limit/);
    expect(() => planDuckdbOpen(base({ duckdbOptions: { threads: 0 } }), exists)).toThrow(
      /Threads/
    );
    expect(() => planDuckdbOpen(base({ duckdbOptions: { threads: 2.5 } }), exists)).toThrow(
      /Threads/
    );
  });

  it('accepts DuckDB memory limit and thread syntax', () => {
    const plan = planDuckdbOpen(
      base({ duckdbOptions: { memoryLimit: '4GB', threads: 4 } }),
      exists
    );
    expect(plan.options.memory_limit).toBe('4GB');
    expect(plan.options.threads).toBe('4');
    for (const ok of ['80%', '512 MiB', '1.5GB', '100KB']) {
      expect(
        planDuckdbOpen(base({ duckdbOptions: { memoryLimit: ok } }), exists).options.memory_limit
      ).toBe(ok);
    }
  });

  it('rejects invalid storage version regardless of whether file exists', () => {
    expect(() =>
      planDuckdbOpen(base({ duckdbOptions: { storageVersion: 'invalid-ver' } }), exists)
    ).toThrow(/storage version/);
    expect(() =>
      planDuckdbOpen(base({ duckdbOptions: { storageVersion: 'invalid-ver' } }), missing)
    ).toThrow(/storage version/);
  });
});

describe('validateDuckdbOptions', () => {
  it('does nothing when opts are undefined', () => {
    expect(() => validateDuckdbOptions(undefined)).not.toThrow();
  });

  it('validates memory limits', () => {
    expect(() => validateDuckdbOptions({ memoryLimit: '256MB' })).not.toThrow();
    expect(() => validateDuckdbOptions({ memoryLimit: 'nonsense' })).toThrow(/memory limit/);
  });

  it('validates threads', () => {
    expect(() => validateDuckdbOptions({ threads: 4 })).not.toThrow();
    expect(() => validateDuckdbOptions({ threads: 0 })).toThrow(/Threads must be a whole number/);
    expect(() => validateDuckdbOptions({ threads: -1 })).toThrow(/Threads must be a whole number/);
    expect(() => validateDuckdbOptions({ threads: 1.5 })).toThrow(/Threads must be a whole number/);
    expect(() => validateDuckdbOptions({ threads: 300 })).toThrow(/Threads must be a whole number/);
  });

  it('validates storageVersion format', () => {
    expect(() => validateDuckdbOptions({ storageVersion: 'latest' })).not.toThrow();
    expect(() => validateDuckdbOptions({ storageVersion: 'v1.4.0' })).not.toThrow();
    expect(() => validateDuckdbOptions({ storageVersion: 'v1.0.0' })).not.toThrow();
    expect(() => validateDuckdbOptions({ storageVersion: 'not-a-version' })).toThrow(
      /storage version/
    );
  });
});
