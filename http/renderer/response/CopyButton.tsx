import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { hostDialogs } from '@host/renderer/uiState';
import { copyText } from './copyText';
import { useIsMounted } from './useIsMounted';

const DONE_MS = 1500;

interface CopyButtonProps {
  label: string;
  /** What to copy, asked for when it is pressed. */
  read: () => string | Promise<string>;
}

export function CopyButton({ label, read }: CopyButtonProps) {
  const [isDone, setIsDone] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const isMounted = useIsMounted();
  useEffect(() => {
    if (!isDone) return;
    const timer = setTimeout(() => setIsDone(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [isDone]);
  const copy = async () => {
    if (isReading) return;
    setIsReading(true);
    try {
      const text = await read();
      if (isMounted()) setIsDone(await copyText(text));
    } catch (err) {
      if (!isMounted()) return;
      await hostDialogs.alert({ title: 'Nothing was copied', message: errorMessage(err) });
    } finally {
      setIsReading(false);
    }
  };
  const title = isDone ? 'Copied' : label;
  return (
    <Button variant="icon" size="sm" title={title} aria-label={title} onClick={() => void copy()}>
      {isDone ? <Check size={13} /> : <Copy size={13} />}
    </Button>
  );
}
