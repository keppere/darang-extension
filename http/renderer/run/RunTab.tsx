import { useEffect, useState } from 'react';
import { Button } from '@host/renderer/ui';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { log as rootLog } from '@host/renderer/log';
import { hostDialogs } from '@host/renderer/uiState';
import { findItem } from '@ext/http/shared/collectionEdits';
import { errorMessage } from '@shared/utils/errors';
import { CollectionGate } from '../collections/CollectionGate';
import { EnvironmentPicker } from '../collections/EnvironmentPicker';
import { httpApi } from '../http.api';
import { RunReportView } from './RunReportView';
import { RunSetup } from './RunSetup';
import { findRun, useRunReport } from './runs.store';

const log = rootLog.child('http-runs');

/** A folder or a collection being run: first what to run, then the report. */
export function RunTab({
  payload: tab,
  isActive
}: Pick<TabViewProps<'http-run'>, 'payload' | 'isActive'>) {
  const { collectionId, folderId } = tab;
  const report = useRunReport(tab);
  const [isPreparing, setIsPreparing] = useState(false);
  const [otherRunId, setOtherRunId] = useState<string>();

  useEffect(() => {
    let isWanted = true;
    findRun({ collectionId, folderId }).then(
      runningId => isWanted && setOtherRunId(runningId),
      (err: unknown) =>
        log.warn('Earlier runs could not be looked up', { reason: errorMessage(err) })
    );
    return () => {
      isWanted = false;
    };
  }, [collectionId, folderId]);

  const cancelOther = async () => {
    if (otherRunId === undefined) return;
    try {
      await httpApi.cancelRun(otherRunId);
      setOtherRunId(undefined);
    } catch (err) {
      await hostDialogs.alert({ title: 'The run was not cancelled', message: errorMessage(err) });
    }
  };
  const isReportShown = report !== undefined && !isPreparing;
  return (
    <div className="bg-bg-app flex h-full min-h-0 flex-col" data-testid="http-run">
      {isReportShown && (
        <RunReportView
          key={report.runId}
          report={report}
          isVisible={isActive}
          onRunAgain={() => setIsPreparing(true)}
        />
      )}
      {/* It stays, so that running again starts from the same choices. */}
      <div className={`min-h-0 flex-1 ${isReportShown ? 'hidden' : ''}`}>
        <CollectionGate collectionId={collectionId}>
          {({ name, collection }) => (
            <>
              <div className="border-border-subtle flex shrink-0 items-center gap-2 border-b p-2 text-xs">
                <span className="text-text-primary min-w-0 truncate px-1 font-semibold">
                  {(folderId !== undefined && findItem(collection, folderId)?.name) || name}
                </span>
                {report && (
                  <Button size="sm" variant="ghost" onClick={() => setIsPreparing(false)}>
                    Back to the report
                  </Button>
                )}
                <div className="ml-auto w-48">
                  <EnvironmentPicker collectionId={collectionId} />
                </div>
              </div>
              {otherRunId !== undefined && (
                <div
                  role="status"
                  className="border-border-subtle text-text-secondary flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
                >
                  <span>Another run of this collection was going on when this tab opened.</span>
                  <Button size="sm" onClick={() => void cancelOther()}>
                    Cancel that run
                  </Button>
                </div>
              )}
              <RunSetup
                tab={tab}
                collection={collection}
                isVisible={isActive && !isReportShown}
                onStarted={() => setIsPreparing(false)}
              />
            </>
          )}
        </CollectionGate>
      </div>
    </div>
  );
}
