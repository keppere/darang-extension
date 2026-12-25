import { useState } from 'react';
import { Bookmark, Check } from 'lucide-react';
import type { HttpReply } from '@ext/http/shared/send.types';
import { Button } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import { useBriefly } from '@ext/http/renderer/response/useBriefly';
import { useIsMounted } from '@ext/http/renderer/response/useIsMounted';
import type { RequestRef } from '../sends.store';
import { saveExample } from './saveExample';

interface SaveExampleButtonProps {
  requestRef: RequestRef;
  reply: HttpReply;
}

export function SaveExampleButton({ requestRef, reply }: SaveExampleButtonProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [isDone, showDone] = useBriefly();
  const isMounted = useIsMounted();
  const save = async () => {
    setIsSaving(true);
    try {
      const name = await hostDialogs.prompt({
        title: 'Save as Example',
        message:
          'The reply is saved in the collection, without its cookies and credentials. Its name:',
        promptDefaultValue: `${reply.status} ${reply.statusText}`.trim(),
        confirmText: 'Save',
        cancelText: 'Cancel'
      });
      if (!name?.trim()) return;
      const remark = await saveExample(requestRef, reply, name);
      if (isMounted()) showDone(true);
      if (remark) await hostDialogs.alert({ title: 'The example was saved', message: remark });
    } catch (err) {
      await hostDialogs.alert({ title: 'The example was not saved', message: errorMessage(err) });
    } finally {
      if (isMounted()) setIsSaving(false);
    }
  };
  const title = isDone ? 'Saved under Examples' : 'Save as example';
  return (
    <Button
      variant="icon"
      size="sm"
      title={title}
      aria-label={title}
      data-testid="http-save-example"
      disabled={isSaving}
      onClick={() => void save()}
    >
      {isDone ? <Check size={13} /> : <Bookmark size={13} />}
    </Button>
  );
}
