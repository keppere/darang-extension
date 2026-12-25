import { useEffect, useState } from 'react';
import { onExtensionEvent } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import type { HttpCapturedValue } from '@ext/http/shared/send.types';
import { bestEffort } from '@shared/utils/async';
import { httpApi } from '@ext/http/renderer/http.api';

const log = rootLog.child('http-captured');
const NONE: readonly HttpCapturedValue[] = [];

/** The values captured for an environment, without the values themselves, kept up to date. */
export function useCaptured(environmentId: string | undefined): readonly HttpCapturedValue[] {
  const [loaded, setLoaded] = useState<{
    environmentId: string;
    values: readonly HttpCapturedValue[];
  }>();
  useEffect(() => {
    if (environmentId === undefined) return undefined;
    let latest = 0;
    const load = () => {
      const thisLoad = ++latest;
      void bestEffort(httpApi.listCaptured(environmentId), 'list the captured values', log).then(
        values => {
          if (thisLoad !== latest || !values) return;
          // The same list again must not make everything that shows it start over.
          setLoaded(before =>
            before?.environmentId === environmentId && before.values.length + values.length === 0
              ? before
              : { environmentId, values: values.length === 0 ? NONE : values }
          );
        }
      );
    };
    load();
    const unsubscribe = onExtensionEvent('http:captured-changed', load);
    return () => {
      latest = -1;
      unsubscribe();
    };
  }, [environmentId]);
  return loaded && loaded.environmentId === environmentId ? loaded.values : NONE;
}
