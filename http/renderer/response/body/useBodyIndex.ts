import { useEffect, useState } from 'react';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';
import { EMPTY_INDEX, extendIndex, type BodyIndex } from './bodyIndex';

/** Finds the rows of a body, a step at a time. For another body, mount anew. */
export function useBodyIndex(bodyId: string): { index: BodyIndex; error?: string } {
  const [index, setIndex] = useState(EMPTY_INDEX);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let isCurrent = true;
    const read = async () => {
      let found = EMPTY_INDEX;
      let from: number | undefined = 0;
      while (from !== undefined && isCurrent) {
        const step = await httpApi.indexBody(bodyId, from);
        found = extendIndex(found, step);
        from = step.next;
        if (isCurrent) setIndex(found);
      }
    };
    read().catch((err: unknown) => {
      if (isCurrent) setError(errorMessage(err));
    });
    return () => {
      isCurrent = false;
    };
  }, [bodyId]);
  return { index, error };
}
