import { useEffect, useState } from 'react';
import { onExtensionEvent } from '@host/renderer/ipc';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpHistoryRow } from '@ext/http/shared/history.types';
import { errorMessage } from '@shared/utils/errors';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';

const TYPING_PAUSE_MS = 150;

interface History {
  rows?: readonly HttpHistoryRow[];
  error?: string;
}

/** With what it was loaded for: after a change of account, the rows of the one before must not stay. */
interface LoadedHistory extends History {
  collectionId?: string;
  environments: readonly HttpEnvironmentSummary[];
}

/** The earlier requests that match, kept up to date. */
export function useHistory(collectionId: string | undefined, search: string): History {
  // They are loaded anew for another account, and when one is deleted: both change what the history holds.
  const environments = useEnvironmentsStore(s => s.environments);
  const [loaded, setLoaded] = useState<LoadedHistory>();
  useEffect(() => {
    const show = (history: History) => setLoaded({ ...history, collectionId, environments });
    let latest = 0;
    const load = () => {
      const thisLoad = ++latest;
      httpApi.listHistory({ collectionId, search }).then(
        rows => thisLoad === latest && show({ rows }),
        (err: unknown) => thisLoad === latest && show({ error: errorMessage(err) })
      );
    };
    const timer = setTimeout(load, search === '' ? 0 : TYPING_PAUSE_MS);
    const unsubscribe = onExtensionEvent('http:history-changed', load);
    return () => {
      latest = -1;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [collectionId, search, environments]);
  const isCurrent = loaded?.collectionId === collectionId && loaded?.environments === environments;
  return isCurrent ? loaded : {};
}
