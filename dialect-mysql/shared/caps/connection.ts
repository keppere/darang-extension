import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mysqlConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 3306,
  defaultUser: 'root',
  connectionStringProtocol: 'mysql',
  supportsRichSslConfig: true,
  supportsServerStats: true,
  supportsSshTunnel: true,
  nativeReadOnlyMode: 'transaction',
  hasDatabases: true,
  defaultDatabasePlaceholder: 'None',
  credentials: () => ({ user: 'required', passwordless: false }),
  supportsConnectTimeout: true
};
