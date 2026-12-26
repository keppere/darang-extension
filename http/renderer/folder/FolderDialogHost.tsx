import { lazy, Suspense, useEffect } from 'react';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { loadFolderLinks, useFolderStore } from './folder.store';

const log = rootLog.child('http-folder');

const FolderDialog = lazy(() =>
  import('./FolderDialog').then(module => ({ default: module.FolderDialog }))
);

/** Knows which collections have a folder, and shows the changes over whatever the user opened them from. */
export function FolderDialogHost() {
  const session = useFolderStore(s => s.session);
  useEffect(() => {
    void bestEffort(loadFolderLinks(), 'list the folders of collections', log);
  }, []);
  return <Suspense fallback={null}>{session && <FolderDialog session={session} />}</Suspense>;
}
