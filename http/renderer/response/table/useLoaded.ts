import { useEffect, useEffectEvent, useState } from 'react';
import { errorMessage } from '@shared/utils/errors';

export interface Loaded<T> {
  /** What the last `load` that ended gave, also while another key is on its way. */
  value?: T;
  error?: string;
  isLoading: boolean;
}

/** Loads something again whenever `key` changes. Without a key, there is nothing to load. */
export function useLoaded<T>(key: string | undefined, load: () => Promise<T>): Loaded<T> {
  const [loaded, setLoaded] = useState<{ key: string; value?: T; error?: string }>();
  const start = useEffectEvent(load);
  useEffect(() => {
    if (key === undefined) return;
    let isCurrent = true;
    const settle = (result: { value?: T; error?: string }) => {
      if (isCurrent) setLoaded({ key, ...result });
    };
    start().then(
      value => settle({ value }),
      (err: unknown) => settle({ error: errorMessage(err) })
    );
    return () => {
      isCurrent = false;
    };
  }, [key]);
  if (key === undefined) return { isLoading: false };
  const { value, error } = loaded ?? {};
  return loaded?.key === key ? { value, error, isLoading: false } : { value, isLoading: true };
}
