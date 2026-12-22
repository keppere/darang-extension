import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const sqliteConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'file',
  nativeReadOnlyMode: 'connection',
  hasDatabases: true,
  defaultDatabasePlaceholder: 'None',
  credentials: () => ({ user: 'none', passwordless: true }),
  fileOptionsKey: 'sqliteOptions'
};
