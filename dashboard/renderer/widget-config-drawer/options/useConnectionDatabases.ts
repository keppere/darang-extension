import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  connectHostConnection,
  getHostConnection,
  isHostConnectionConnected,
  listHostDatabases,
  loadHostDatabaseSchema
} from '@host/renderer/query';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('widget-datasource');

const NO_DATABASES: string[] = [];

/** The database to preselect on a connection the user has just picked: its configured one, or the only one. */
export function preselectedDatabase(
  databases: readonly string[],
  configured: string | undefined
): string | undefined {
  if (configured && databases.includes(configured)) return configured;
  return databases.length === 1 ? databases[0] : undefined;
}

/**
 * The databases of a connection (connecting to it when needed). After `expectPick(id)`, the list of that connection
 * reports the database to preselect; a list loaded only to be shown never does, so opening a form changes nothing.
 */
export function useConnectionDatabases(
  connectionId: string,
  database: string,
  onPreselect: (database: string) => void
): { databases: string[]; isLoading: boolean; expectPick: (connectionId: string) => void } {
  const [loaded, setLoaded] = useState<{ connectionId: string; databases: string[] }>();
  const pickedRef = useRef<string>(undefined);
  const preselect = useEffectEvent((databases: string[]) => {
    if (pickedRef.current !== connectionId) return;
    pickedRef.current = undefined;
    const choice = preselectedDatabase(databases, getHostConnection(connectionId)?.database);
    if (choice && !database) onPreselect(choice);
  });

  useEffect(() => {
    if (!connectionId || !getHostConnection(connectionId)) return;
    let cancelled = false;
    const load = async () => {
      let databases = NO_DATABASES;
      try {
        if (!isHostConnectionConnected(connectionId)) await connectHostConnection(connectionId);
        databases = await listHostDatabases(connectionId);
      } catch (err) {
        log.error('Failed to fetch databases', err, { connectionId });
      }
      if (cancelled) return;
      setLoaded({ connectionId, databases });
      preselect(databases);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  const isLoaded = loaded?.connectionId === connectionId;
  const databases = isLoaded ? loaded.databases : NO_DATABASES;
  const isKnownDatabase = Boolean(database) && databases.includes(database);
  useEffect(() => {
    if (isKnownDatabase) loadHostDatabaseSchema(connectionId, database);
  }, [connectionId, database, isKnownDatabase]);

  return {
    databases,
    isLoading: Boolean(connectionId) && !isLoaded && getHostConnection(connectionId) !== undefined,
    expectPick: id => {
      pickedRef.current = id;
    }
  };
}
