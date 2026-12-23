import type { DashboardDocument } from '@shared/types/query.types';
import { getHostActiveConnection, getHostConnection } from '@host/renderer/query';

/** The connection and database a widget or a query variable runs on. */
export interface DataSource {
  connectionId?: string;
  database?: string;
}

/**
 * Where a new widget or query variable starts: the dashboard's default connection while it exists, else the active one,
 * else nothing. The result is stored on the widget, so it never follows either of them afterwards.
 */
export function startingSource(doc: DashboardDocument | undefined): DataSource {
  const { defaultConnectionId, defaultDatabase } = doc?.metadata ?? {};
  if (defaultConnectionId && getHostConnection(defaultConnectionId)) {
    return { connectionId: defaultConnectionId, database: defaultDatabase };
  }
  const { connectionId, database } = getHostActiveConnection();
  return connectionId ? { connectionId, database: database ?? undefined } : {};
}
