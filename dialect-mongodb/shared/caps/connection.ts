import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { mongoAddressing, mongoAuthMechanism } from '../mongoConfig';

export const mongoSystemDatabases = ['admin', 'config', 'local'];

export const mongoConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 27017,
  connectionStringProtocol: 'mongodb',
  supportsRichSslConfig: true,
  supportsSshTunnel: true,
  hasDatabases: true,
  defaultDatabasePlaceholder: 'Optional',
  credentials: config =>
    mongoAuthMechanism(config) === 'MONGODB-X509'
      ? { user: 'none', passwordless: true }
      : { user: 'optional', passwordless: false },
  addressing: mongoAddressing,
  supportsConnectTimeout: true,
  systemDatabases: mongoSystemDatabases
};
