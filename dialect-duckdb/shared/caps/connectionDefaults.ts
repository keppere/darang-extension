import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

/**
 * Absent options keep DuckDB's own default, so a default here is only stored once it differs from it.
 * `allowExtensionInstall` is deliberately not offered: letting the engine download and load extensions is
 * code execution from the network and stays a per-connection, explicit choice.
 */
export const duckdbConnectionDefaults: ConnectionDefaultsCapabilities<'duckdb'> = {
  dialect: 'duckdb',
  fields: [
    {
      id: 'readOnly',
      label: 'Open read-only',
      description: 'Cannot create a new file or open :memory:.',
      target: 'draft',
      path: 'duckdbOptions.readOnly',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'fileMustExist',
      label: 'File must exist',
      description: 'Fail on connect instead of creating a new file.',
      target: 'draft',
      path: 'duckdbOptions.fileMustExist',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'storageVersion',
      label: 'Format of a new file',
      description: 'Storage format for databases created by Darang.',
      target: 'draft',
      path: 'duckdbOptions.storageVersion',
      control: {
        kind: 'select',
        options: [
          { value: '', label: 'Latest (DuckDB 2.0 and newer only)' },
          { value: 'v1.4.0', label: 'v1.4.0 (readable by DuckDB 1.4 and newer)' },
          { value: 'v1.0.0', label: 'v1.0.0 (readable by DuckDB 1.0 and newer)' }
        ]
      },
      default: ''
    },
    {
      id: 'threads',
      label: 'Threads',
      description: 'Worker threads per query. 0 leaves DuckDB to use one per core.',
      target: 'draft',
      path: 'duckdbOptions.threads',
      control: { kind: 'number', min: 0, max: 256 },
      default: 0
    },
    {
      id: 'memoryLimit',
      label: 'Memory limit',
      description: "In DuckDB's syntax, for example 4GB or 80%. Empty leaves DuckDB's default.",
      target: 'draft',
      path: 'duckdbOptions.memoryLimit',
      control: { kind: 'text', maxLength: 16 },
      default: ''
    }
  ]
};
