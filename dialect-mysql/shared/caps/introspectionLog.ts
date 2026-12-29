import { SHOW_STATEMENT_INTROSPECTION_LOG } from '@host/shared/dialects/introspectionLog';
import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mysqlIntrospectionLog: CapsInput<'introspectionLog'> = {
  ...SHOW_STATEMENT_INTROSPECTION_LOG,
  listDatabasesLogText: 'SHOW DATABASES;'
};
