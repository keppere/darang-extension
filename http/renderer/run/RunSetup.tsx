import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { Button, Checkbox, Input, VirtualTree } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import type { HttpRunData } from '@ext/http/shared/run/run.types';
import { columnNotes, requestsInOrder } from '@ext/http/shared/run/runPlan';
import { resolveItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { MethodLabel } from '../collections/MethodLabel';
import { useCollectionView } from '../collections/collectionViews.store';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { prepareRun } from './prepareRun';
import { RunDataSection } from './RunDataSection';
import { RunEnvironments } from './RunEnvironments';
import { startRun } from './runs.store';
import { choiceOf, INITIAL_SETUP, runSetupReducer } from './setupState';
import type { RunTabPayload } from './runTabs';

const log = rootLog.child('http-runs');
const ROW_PX = 28;

const forget = (data: HttpRunData | undefined): void => {
  if (data) void bestEffort(httpApi.forgetRunData(data.dataId), 'forget run data', log);
};

export interface RunSetupProps {
  tab: RunTabPayload;
  collection: HttpCollection;
  isVisible: boolean;
  onStarted: () => void;
}

/** What runs, how often and with which data. */
export function RunSetup({ tab, collection, isVisible, onStarted }: RunSetupProps) {
  const { collectionId, folderId } = tab;
  const [setup, dispatch] = useReducer(runSetupReducer, INITIAL_SETUP);
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const { environmentId } = useCollectionView(collectionId);
  const environments = useEnvironmentsStore(s => s.environments);
  const requests = useMemo(() => requestsInOrder(collection, folderId), [collection, folderId]);
  const included = requests.filter(({ item }) => !setup.excludedIds.has(item.id));
  const { choice, iterations, problem } = choiceOf(setup, included.length);
  const { data } = setup;
  const usedIds = new Set(
    included.map(
      ({ item }) => resolveItemEnvironment(collection, item.id, environmentId).environmentId
    )
  );
  const notes = data
    ? new Set(
        [...usedIds].flatMap(id =>
          columnNotes(
            data.columns,
            id === undefined ? undefined : findEnvironment(environments, id),
            collection
          )
        )
      )
    : [];

  // The rows wait in main until their tab closes.
  const kept = useRef(data);
  const isMounted = useRef(false);
  useEffect(() => {
    kept.current = data;
  }, [data]);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // Not at once: StrictMode mounts it again right away.
      queueMicrotask(() => {
        if (!isMounted.current) forget(kept.current);
      });
    };
  }, []);

  const attempt = async (work: () => Promise<void>) => {
    setIsBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsBusy(false);
    }
  };
  const takeData = (read: () => Promise<HttpRunData | undefined>) =>
    attempt(async () => {
      const taken = await read();
      if (!taken) return;
      if (!isMounted.current) return forget(taken);
      forget(data);
      dispatch({ type: 'change', patch: { data: taken } });
    });
  const removeData = () => {
    forget(data);
    dispatch({ type: 'change', patch: { data: undefined } });
  };
  const run = () =>
    attempt(async () => {
      const start = await prepareRun(tab, choice);
      // Its tab was closed while a question was open.
      if (!start || !isMounted.current) return;
      await startRun(start);
      onStarted();
    });

  const allIds = requests.map(({ item }) => item.id);
  return (
    <div className="flex min-h-0 flex-1" data-testid="http-run-setup">
      <div className="border-border flex min-w-0 flex-1 flex-col border-r">
        <div className="border-border-subtle shrink-0 border-b px-3 py-2">
          <Checkbox
            label={`All requests (${included.length} of ${requests.length})`}
            checked={included.length === requests.length && requests.length > 0}
            indeterminate={included.length > 0 && included.length < requests.length}
            onChange={event =>
              dispatch({ type: 'include', ids: allIds, isIncluded: event.target.checked })
            }
          />
        </div>
        <VirtualTree
          rows={requests}
          getRowId={({ item }) => item.id}
          estimateRowSize={() => ROW_PX}
          isVisible={isVisible}
          className="min-h-0 flex-1 overflow-y-auto py-1"
          emptyState={
            <p className="text-text-muted p-6 text-center text-xs">There is no request in it.</p>
          }
          renderRow={({ item, path }) => (
            <div
              className="flex h-7 items-center gap-2 px-3 text-xs"
              data-testid="http-run-request"
            >
              <Checkbox
                aria-label={`Run ${item.name}`}
                checked={!setup.excludedIds.has(item.id)}
                onChange={event =>
                  dispatch({ type: 'include', ids: [item.id], isIncluded: event.target.checked })
                }
              />
              <MethodLabel method={methodLabelOf(item.request)} />
              <span className="text-text-primary truncate">{item.name}</span>
              <span className="text-text-muted min-w-0 truncate">{path.join(' / ')}</span>
            </div>
          )}
        />
      </div>
      <div className="flex w-[26rem] shrink-0 flex-col gap-4 overflow-y-auto p-4">
        <div className="flex gap-3">
          <Input
            size="sm"
            label="Iterations"
            inputMode="numeric"
            value={data ? String(data.rowCount) : setup.iterations}
            disabled={data !== undefined}
            onChange={event =>
              dispatch({ type: 'change', patch: { iterations: event.target.value } })
            }
          />
          <Input
            size="sm"
            label="Pause between requests (ms)"
            inputMode="numeric"
            value={setup.pause}
            onChange={event => dispatch({ type: 'change', patch: { pause: event.target.value } })}
          />
        </div>
        <Checkbox
          label="Stop at the first failure"
          checked={setup.stopsAtFailure}
          onChange={event =>
            dispatch({ type: 'change', patch: { stopsAtFailure: event.target.checked } })
          }
        />
        <Checkbox
          label="A status of 400 or more fails a request without checks"
          checked={setup.failsOnErrorStatus}
          onChange={event =>
            dispatch({ type: 'change', patch: { failsOnErrorStatus: event.target.checked } })
          }
        />
        <RunDataSection
          data={data}
          notes={[...notes]}
          isBusy={isBusy}
          onPickFile={() => void takeData(httpApi.pickRunData)}
          onAsk={query => void takeData(() => httpApi.queryRunData(query))}
          onRemove={removeData}
        />
        <RunEnvironments
          collection={collection}
          requests={included}
          outerId={environmentId}
          // While the number is being typed there may be none (`NaN`).
          iterations={iterations > 0 ? iterations : 1}
        />
        {(problem ?? error) !== undefined && (
          <p role="alert" className="text-status-error m-0 text-xs">
            {problem ?? error}
          </p>
        )}
        <Button
          variant="primary"
          icon={<Play size={13} />}
          disabled={isBusy || problem !== undefined}
          data-testid="http-run-start"
          onClick={() => void run()}
        >
          {problem === undefined
            ? `Run ${(included.length * iterations).toLocaleString('en')} ${included.length * iterations === 1 ? 'request' : 'requests'}`
            : 'Run'}
        </Button>
      </div>
    </div>
  );
}
