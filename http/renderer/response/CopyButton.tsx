import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { hostDialogs } from '@host/renderer/uiState';
import { copyText } from './copyText';
import { useBriefly } from './useBriefly';
import { useIsMounted } from './useIsMounted';

interface CopyButtonProps {
  label: string;
  /** What to copy, asked for when it is pressed. */
  read: () => string | Promise<string>;
}

export function CopyButton({ label, read }: CopyButtonProps) {
  const [isDone, showDone] = useBriefly();
  const [isReading, setIsReading] = useState(false);
  const isMounted = useIsMounted();
  const copy = async () => {
    if (isReading) return;
    setIsReading(true);
    try {
      const text = await read();
      if (isMounted()) showDone(await copyText(text));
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
