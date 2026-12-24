import { useEffect } from 'react';
import { isRecord } from '@shared/utils/guards';
import { forgetSchemas } from './schemaCache';

/** Every Refresh in the app says what it covers in this window event. */
const REFRESH_EVENT = 'schema-changed';

/** Forgets the schemas that a Refresh covers, so they are read again when they are next needed. */
export function ForgetSchemasOnRefresh() {
  useEffect(() => {
    const forget = (event: Event) => {
      const scope: unknown = event instanceof CustomEvent ? event.detail : undefined;
      if (!isRecord(scope) || typeof scope.connectionId !== 'string') return;
      const { connectionId, database } = scope;
      forgetSchemas({
        connectionId,
        database: typeof database === 'string' ? database : undefined
      });
    };
    window.addEventListener(REFRESH_EVENT, forget);
    return () => window.removeEventListener(REFRESH_EVENT, forget);
  }, []);
  return null;
}
