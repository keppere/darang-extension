import { environmentField } from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const mssqlConnectionDefaults: ConnectionDefaultsCapabilities<'mssql'> = {
  dialect: 'mssql',
  fields: [
    {
      id: 'authType',
      label: 'Authentication',
      target: 'draft',
      path: 'mssqlOptions.authType',
      control: {
        kind: 'select',
        options: [
          { value: 'sql', label: 'SQL Server login' },
          { value: 'ntlm', label: 'Windows (NTLM)' },
          { value: 'entra-password', label: 'Entra ID password' },
          { value: 'entra-service-principal', label: 'Entra service principal' },
          { value: 'entra-interactive', label: 'Entra ID interactive' }
        ]
      },
      default: 'sql'
    },
    environmentField,
    {
      id: 'applicationName',
      label: 'Application name',
      description: 'Shown in sys.dm_exec_sessions. Empty reports Darang.',
      target: 'draft',
      path: 'mssqlOptions.applicationName',
      control: { kind: 'text', maxLength: 128 },
      default: ''
    },
    {
      id: 'requestTimeoutSec',
      label: 'Request timeout',
      description:
        'Seconds before a batch you run is cancelled. 0 means no limit, like SSMS. Catalog reads are never limited.',
      target: 'draft',
      path: 'mssqlOptions.requestTimeoutSec',
      control: { kind: 'number', min: 0, max: 86_400, unit: 's' },
      default: 0
    },
    {
      id: 'packetSize',
      label: 'Packet size',
      target: 'draft',
      path: 'mssqlOptions.packetSize',
      control: { kind: 'number', min: 512, max: 32_767, unit: 'bytes' },
      default: 4096
    },
    {
      id: 'strictTds',
      label: 'Strict TDS 8 (TLS 1.3)',
      description: 'Encrypt = Strict. Requires TLS 1.3 on the server.',
      target: 'draft',
      path: 'mssqlOptions.strictTds',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'readOnlyIntent',
      label: 'Read-only intent',
      description: 'Route to a readable secondary in an Always On group.',
      target: 'draft',
      path: 'mssqlOptions.readOnlyIntent',
      control: { kind: 'toggle' },
      default: false
    },
    {
      id: 'multiSubnetFailover',
      label: 'Multi-subnet failover',
      description: 'Retry the other IPs in the listener’s DNS record.',
      target: 'draft',
      path: 'mssqlOptions.multiSubnetFailover',
      control: { kind: 'toggle' },
      default: false
    }
  ]
};
