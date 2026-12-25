import {
  connectTimeoutField,
  environmentField,
  sslModeField
} from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const mongoConnectionDefaults: ConnectionDefaultsCapabilities<'mongodb'> = {
  dialect: 'mongodb',
  fields: [
    connectTimeoutField,
    sslModeField(
      'TLS mode for new MongoDB connections. A pasted mongodb+srv:// URI starts with Verify full.'
    ),
    environmentField
  ]
};
