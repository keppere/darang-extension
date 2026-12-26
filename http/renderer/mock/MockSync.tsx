import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { onExtensionEvent } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { useCollectionsStore } from '../collections/collections.store';
import { useCollectionView } from '../collections/collectionViews.store';
import { readMock, stopMock, updateMock, useMocksStore } from './mocks.store';

const log = rootLog.child('http-mocks');

/** While somebody types, a server need not follow every letter. */
const UPDATE_DELAY_MS = 300;

/** Keeps one running server in step with its collection, and ends it with that. */
function MockFollower({ collectionId }: { collectionId: string }) {
  // Closed, deleted and unreadable are the same here: the collection is not open any more.
  const collection = useCollectionsStore(s => s.open[collectionId]?.collection);
  const { mock } = useCollectionView(collectionId);
  useEffect(() => {
    if (!collection) {
      void stopMock(collectionId);
      return undefined;
    }
    const timer = setTimeout(() => void updateMock(collectionId), UPDATE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [collectionId, collection, mock]);
  return null;
}

/** Follows the mock servers, also those whose tab is hidden or closed. */
export function MockSync() {
  const running = useMocksStore(
    useShallow(s => Object.keys(s.statuses).filter(id => s.statuses[id].state.kind === 'running'))
  );
  useEffect(
    () =>
      onExtensionEvent('http:mock-changed', ({ collectionId }) => {
        void bestEffort(readMock(collectionId), 'read a mock server', log);
      }),
    []
  );
  return running.map(collectionId => (
    <MockFollower key={collectionId} collectionId={collectionId} />
  ));
}
