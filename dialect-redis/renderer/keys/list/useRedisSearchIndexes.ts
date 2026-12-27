import { useEffect, useEffectEvent, useState } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { errorMessage } from '@shared/utils/errors';

export interface RedisSearchIndexes {
  /** Undefined while they are read. */
  readonly names?: readonly string[];
  readonly error?: string;
}

/** The names of the server's search indexes. */
export function useRedisSearchIndexes(
  connectionId: string,
  onLoaded: (names: readonly string[]) => void
): RedisSearchIndexes {
  const [indexes, setIndexes] = useState<RedisSearchIndexes>({});
  const handleLoaded = useEffectEvent(onLoaded);
  useEffect(() => {
    let isLive = true;
    extensionInvoke('redis:search-indexes', { connectionId, database: 0 }).then(
      names => {
        if (!isLive) return;
        setIndexes({ names });
        handleLoaded(names);
      },
      (err: unknown) => {
        if (isLive) setIndexes({ names: [], error: errorMessage(err) });
      }
    );
    return () => {
      isLive = false;
    };
  }, [connectionId]);
  return indexes;
}

/** The fields of an index as a query names them. */
export async function readIndexFields(connectionId: string, index: string): Promise<string[]> {
  const info = await extensionInvoke('redis:search-info', { connectionId, database: 0, index });
  return info.fields.map(field => field.alias ?? field.name);
}
