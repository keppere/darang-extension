import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const postgresConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 5432,
  defaultUser: 'postgres',
  connectionStringProtocol: 'postgresql',
  supportsRichSslConfig: true,
  supportsServerStats: true,
  supportsSshTunnel: true,
  nativeReadOnlyMode: 'transaction',
  hasDatabases: true,
  defaultDatabasePlaceholder: 'postgres',
  credentials: () => ({ user: 'required', passwordless: false }),
  supportsConnectTimeout: true,
  optionsKey: 'pgOptions',
  systemSchemasPerDatabase: true
};
