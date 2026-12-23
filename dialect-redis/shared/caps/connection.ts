import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const redisConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 6379,
  connectionStringProtocol: 'redis',
  supportsRichSslConfig: true,
  supportsSshTunnel: true,
  hasDatabases: true,
  defaultDatabasePlaceholder: 'db0',
  credentials: () => ({ user: 'optional', passwordless: false }),
  supportsConnectTimeout: true,
  connectionStringSecureProtocol: 'rediss'
};
