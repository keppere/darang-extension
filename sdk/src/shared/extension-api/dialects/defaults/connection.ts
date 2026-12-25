import type { ConnectionCapabilities } from '../connection';

export const defaultConnectionCapabilities: ConnectionCapabilities = {
  connectionShape: 'network',
  defaultPort: null,
  defaultUser: '',
  connectionStringProtocol: null,
  supportsRichSslConfig: false,
  supportsServerStats: false,
  supportsSshTunnel: false,
  nativeReadOnlyMode: 'none',
  hasDatabases: false,
  defaultDatabasePlaceholder: '',
  credentials: () => ({ user: 'none', passwordless: true }),
  addressing: () => 'host',
  supportsConnectTimeout: false,
  optionsKey: null,
  fileOptionsKey: null,
  supportsNamedInstance: false,
  systemDatabases: [],
  systemSchemasPerDatabase: false,
  connectionStringSecureProtocol: null,
  connectionLabelSource: 'database'
};
