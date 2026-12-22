import {
  connectTimeoutField,
  environmentField,
  sslModeField
} from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const mysqlConnectionDefaults: ConnectionDefaultsCapabilities<'mysql'> = {
  dialect: 'mysql',
  fields: [connectTimeoutField, sslModeField('How the connection is encrypted.'), environmentField]
};
