import { useEffect, useMemo } from 'react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { log as rootLog } from '@host/renderer/log';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import type { MockStatus } from '@ext/http/shared/mock/mock.types';
import { planMock } from '@ext/http/shared/mock/mockPlan';
import { bestEffort } from '@shared/utils/async';
import { CollectionGate } from '../collections/CollectionGate';
import {
  changeMockView,
  EMPTY_MOCK_VIEW,
  useCollectionView
} from '../collections/collectionViews.store';
import { MockControls } from './MockControls';
import { MockLog } from './MockLog';
import { MockRoutes } from './MockRoutes';
import { readMock, useMocksStore } from './mocks.store';

const log = rootLog.child('http-mocks');
const NOT_STARTED: MockStatus = { state: { kind: 'off' }, log: [] };

interface MockViewProps {
  collectionId: string;
  name: string;
  collection: HttpCollection;
  isVisible: boolean;
}

function MockView({ collectionId, name, collection, isVisible }: MockViewProps) {
  const { mock: view = EMPTY_MOCK_VIEW } = useCollectionView(collectionId);
  const { state, log: entries } = useMocksStore(s => s.statuses[collectionId] ?? NOT_STARTED);
  const updateProblem = useMocksStore(s => s.updateProblems[collectionId]);
  const { exampleIds } = view;
  const plan = useMemo(() => planMock(collection, exampleIds), [collection, exampleIds]);
  const hasRoutes = plan.some(({ route }) => route !== undefined);
  // One that runs can still be stopped after its last example was deleted.
  const isShown = hasRoutes || state.kind === 'running' || state.kind === 'starting';

  if (!isShown) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm"
        data-testid="http-mock-empty"
      >
        <span className="text-text-primary font-medium">No request has an example yet</span>
        <span className="text-text-secondary max-w-md">
          A mock server answers with saved replies. Send a request, choose &quot;Save as
          example&quot; above its reply, and come back.
        </span>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="Routes" className="border-border flex min-w-0 flex-1 flex-col border-r">
        <MockRoutes
          plan={plan}
          isVisible={isVisible}
          onChoose={(requestId, exampleId) =>
            changeMockView(collectionId, { exampleIds: { ...exampleIds, [requestId]: exampleId } })
          }
        />
      </section>
      <div className="flex w-[26rem] shrink-0 flex-col">
        <MockControls
          collectionId={collectionId}
          collectionName={name}
          state={state}
          view={view}
          updateProblem={updateProblem}
        />
        <MockLog log={entries} />
      </div>
    </div>
  );
}

/** The mock server of a collection: its saved examples, answered on this machine. */
export function MockTab({
  payload: { collectionId },
  isActive
}: Pick<TabViewProps<'http-mock'>, 'payload' | 'isActive'>) {
  useEffect(() => {
    void bestEffort(readMock(collectionId), 'read a mock server', log);
  }, [collectionId]);
  return (
    <div className="bg-bg-app flex h-full min-h-0 flex-col" data-testid="http-mock">
      <CollectionGate collectionId={collectionId}>
        {({ name, collection }) => (
          <MockView
            collectionId={collectionId}
            name={name}
            collection={collection}
            isVisible={isActive}
          />
        )}
      </CollectionGate>
    </div>
  );
}
