import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

/**
 * Absent options keep SQLite's own default, so a default here is only stored
 * once it differs from it. `sqliteAllowExtensions` is deliberately not
 * offered: loading a native extension is code execution and stays a
 * per-connection, explicit choice.
 */
export const sqliteConnectionDefaults: ConnectionDefaultsCapabilities<'sqlite'> = {
  dialect: 'sqlite',
  fields: [
    {
      id: 'readOnly',
      label: 'Open read-only',
      description: 'Cannot create a new file or open :memory:.',
      target: 'draft',
      path: 'sqliteOptions.readOnly',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'fileMustExist',
      label: 'File must exist',
      description: 'Fail on connect instead of creating a new file.',
      target: 'draft',
      path: 'sqliteOptions.fileMustExist',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'busyTimeout',
      label: 'Busy timeout',
      description: 'How long to wait on a locked database before SQLITE_BUSY.',
      target: 'draft',
      path: 'sqliteOptions.busyTimeout',
      control: { kind: 'number', min: 0, max: 600_000, unit: 'ms' },
      default: 0
    },
    {
      id: 'foreignKeys',
      label: 'Enforce foreign keys',
      description: 'Darang turns this on. Switch it off to leave enforcement alone.',
      target: 'draft',
      path: 'sqliteOptions.foreignKeys',
      control: { kind: 'toggle' },
      default: true
    },
    {
      id: 'journalMode',
      label: 'Journal mode',
      description: 'Not applied to a read-only connection.',
      target: 'draft',
      path: 'sqliteOptions.journalMode',
      control: {
        kind: 'select',
        options: ['delete', 'truncate', 'persist', 'memory', 'wal', 'off'].map(v => ({
          value: v,
          label: v.toUpperCase()
        }))
      },
      default: 'delete'
    },
    {
      id: 'synchronous',
      label: 'Synchronous',
      description: 'Not applied to a read-only connection.',
      target: 'draft',
      path: 'sqliteOptions.synchronous',
      control: {
        kind: 'select',
        options: ['off', 'normal', 'full', 'extra'].map(v => ({
          value: v,
          label: v.toUpperCase()
        }))
      },
      default: 'full'
    },
    {
      id: 'cacheSize',
      label: 'Cache size',
      description: 'Pages when positive, KiB when negative.',
      target: 'draft',
      path: 'sqliteOptions.cacheSize',
      control: { kind: 'number', min: -1_000_000, max: 1_000_000 },
      default: -2000
    },
    {
      id: 'showSystemObjects',
      label: 'Show internal tables',
      description: 'sqlite_* tables and auto-indexes in the explorer.',
      target: 'draft',
      path: 'showSystemObjects',
      control: { kind: 'toggle' },
      default: false
    }
  ]
};
