import { useEffect, useState } from 'react';

const SHOWN_MS = 1500;

/** Whether something was done just now, for a mark that goes away by itself. */
export function useBriefly(): [isShown: boolean, show: (isDone?: boolean) => void] {
  const [isShown, setIsShown] = useState(false);
  useEffect(() => {
    if (!isShown) return;
    const timer = setTimeout(() => setIsShown(false), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [isShown]);
  return [isShown, (isDone = true) => setIsShown(isDone)];
}
