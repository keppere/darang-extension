import { useCallback, useEffect, useRef } from 'react';

/** Tells, after a wait, whether the component is still there to say something. */
export function useIsMounted(): () => boolean {
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  return useCallback(() => isMounted.current, []);
}
