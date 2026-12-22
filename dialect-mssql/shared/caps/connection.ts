import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// No adapter is registered for 'mssql' in electron/adapters/registry.ts, and no connection form
// offers it — this dialect is unreachable in the running app today (see the same reasoning in
// src/dialects/schema/mssql.ts and src/dialects/table-editor/mssql.ts). Values reflect real SQL
// Server behavior (network connection, default port 1433, "mssql" URI scheme) so this stays a
// faithful placeholder rather than an arbitrary stand-in.
export const mssqlConnectionCapabilities: CapsInput<'connection'> = {
  connectionShape: 'network',
  defaultPort: 1433,
  defaultUser: 'sa',
  connectionStringProtocol: 'mssql',
  supportsRichSslConfig: true,
  supportsServerStats: true,
  supportsSshTunnel: true,
  hasDatabases: true,
  defaultDatabasePlaceholder: 'None',
  credentials: ({ mssqlOptions }) => {
    const authType = mssqlOptions?.authType;
    switch (authType) {
      case 'entra-service-principal':
        return { user: 'none', passwordless: false };
      case 'entra-interactive':
        return { user: 'none', passwordless: true };
      case 'sql':
      case 'ntlm':
      case 'entra-password':
      case undefined:
        return { user: 'required', passwordless: false };
      default:
        return authType satisfies never;
    }
  },
  supportsConnectTimeout: true,
  optionsKey: 'mssqlOptions',
  fileOptionsKey: null,
  supportsNamedInstance: true,
  systemDatabases: ['master', 'model', 'msdb', 'tempdb'],
  systemSchemasPerDatabase: false,
  connectionStringSecureProtocol: null,
  connectionLabelSource: 'database'
};
