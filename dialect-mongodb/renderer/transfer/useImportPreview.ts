import { useEffect, useEffectEvent, type Dispatch } from 'react';
import { cancelJob, runDialectJob } from '@host/renderer/jobs';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { startMongoJob } from '../mongo.api';
import type { ImportAction, PreviewLook } from './importState';

const log = rootLog.child('mongo-transfer');

/** Looks at the start of the chosen file whenever `look` changes. */
export function useImportPreview(
  connectionId: string,
  look: PreviewLook | undefined,
  dispatch: Dispatch<ImportAction>
): void {
  const read = useEffectEvent(async ({ id, ...request }: PreviewLook, signal: AbortSignal) => {
    let answer: ImportAction;
    try {
      const preview = await runDialectJob<'mongo.importPreview'>({
        start: () => startMongoJob(connectionId, 'mongo.importPreview', request),
        onStarted: jobId => {
          const cancel = () => void bestEffort(cancelJob(jobId), 'stop a preview', log);
          if (signal.aborted) cancel();
          else signal.addEventListener('abort', cancel, { once: true });
        }
      });
      answer = { type: 'previewRead', id, preview };
    } catch (err) {
      answer = { type: 'previewFailed', id, message: errorMessage(err) };
    }
    if (!signal.aborted) dispatch(answer);
  });

  useEffect(() => {
    if (!look) return;
    const controller = new AbortController();
    void read(look, controller.signal);
    return () => controller.abort();
  }, [look]);
}
