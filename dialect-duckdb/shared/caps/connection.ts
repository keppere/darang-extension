import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const duckdbConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'file',
  // An embedded engine: no server process to ask for uptime or connection counts.
  // `BEGIN TRANSACTION READ ONLY` refuses every database write. It still allows `COPY … TO <file>`,
  // `ATTACH`, `INSTALL` and file readers, so read-only execution also needs the statement guard.
  nativeReadOnlyMode: 'transaction',
  hasDatabases: true,
  defaultDatabasePlaceholder: 'None',
  credentials: () => ({ user: 'none', passwordless: true }),
  fileOptionsKey: 'duckdbOptions',
  connectionLabelSource: 'file-path'
};
