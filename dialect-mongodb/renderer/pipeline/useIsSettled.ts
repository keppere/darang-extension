import { useEffect, useState } from 'react';

/** Longer than between two keys, shorter than one waits for an answer. */
const PAUSE_MS = 600;

/** Whether `text` has been left alone for a moment. Half a word is no mistake yet, and a message about it moves the page while one types. */
export function useIsSettled(text: string): boolean {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled === text;
}
