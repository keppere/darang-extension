import type { DashboardWidgetOutput, DashboardWidgetSource } from '@shared/types/query.types';
import { getWidgetSource } from '@host/renderer/widgetSources';
import { errorMessage } from '@shared/utils/errors';
import type { PreviewRunTracker } from './previewRun';

export type SourcePreview =
  | { status: 'ok'; output: DashboardWidgetOutput }
  | { status: 'failed'; message: string }
  /** Replaced by a newer preview, or the drawer closed: nobody waits for it. */
  | { status: 'stale' };

/** Reads the rows of an extension's source for the drawer, under the limits of a query's preview. */
export function previewSource(
  previewRun: PreviewRunTracker,
  source: DashboardWidgetSource,
  maxRows: number
): Promise<SourcePreview> {
  const definition = getWidgetSource(source.kind);
  if (!definition) {
    return Promise.resolve({ status: 'failed', message: 'Its extension is not running.' });
  }
  const runId = crypto.randomUUID();
  const abort = new AbortController();
  return new Promise(resolve => {
    previewRun.start(
      '',
      runId,
      seconds => resolve({ status: 'failed', message: `Timed out after ${seconds} s.` }),
      () => {
        abort.abort();
        return Promise.resolve(true);
      }
    );
    const settle = (preview: SourcePreview) => {
      const isCurrent = previewRun.isCurrent(runId);
      previewRun.finish(runId);
      resolve(isCurrent ? preview : { status: 'stale' });
    };
    const read = async () => definition.read(source.config, { signal: abort.signal, maxRows });
    void read().then(
      output => settle({ status: 'ok', output }),
      (err: unknown) => settle({ status: 'failed', message: errorMessage(err) })
    );
  });
}
