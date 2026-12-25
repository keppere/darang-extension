import { lazy } from 'react';
import { closeNewCollection, useNewCollectionStore } from './newCollection.store';

const LazyNewCollectionDialog = lazy(() =>
  import('./NewCollectionDialog').then(module => ({ default: module.NewCollectionDialog }))
);

/** Mounted once in the app, so the dialog opens from any menu. */
export function NewCollectionHost() {
  const request = useNewCollectionStore(state => state.request);
  if (!request) return null;
  return <LazyNewCollectionDialog request={request} onClose={closeNewCollection} />;
}
