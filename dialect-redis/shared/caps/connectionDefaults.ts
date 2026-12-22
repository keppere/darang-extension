import {
  connectTimeoutField,
  environmentField,
  sslModeField
} from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const redisConnectionDefaults: ConnectionDefaultsCapabilities<'redis'> = {
  dialect: 'redis',
  fields: [
    connectTimeoutField,
    sslModeField(
      'TLS mode for new Redis and Valkey connections. Pasted rediss:// URIs default to Verify full.'
    ),
    environmentField
  ]
};
