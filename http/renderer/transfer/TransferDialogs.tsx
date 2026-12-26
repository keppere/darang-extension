import { lazy, Suspense } from 'react';
import { useExportStore } from './export.store';
import { useImportStore } from './import.store';
import { useRequestCodeStore } from './requestCode.store';

const ImportDialog = lazy(() =>
  import('./ImportDialog').then(module => ({ default: module.ImportDialog }))
);
const ExportDialog = lazy(() =>
  import('./ExportDialog').then(module => ({ default: module.ExportDialog }))
);
const RequestCodeDialog = lazy(() =>
  import('./RequestCodeDialog').then(module => ({ default: module.RequestCodeDialog }))
);

/** The dialogs, over whatever the user opened them from. */
export function TransferDialogs() {
  const importing = useImportStore(s => s.session);
  const exporting = useExportStore(s => s.session);
  const requestCode = useRequestCodeStore(s => s.session);
  return (
    <Suspense fallback={null}>
      {importing && <ImportDialog session={importing} />}
      {exporting && <ExportDialog session={exporting} />}
      {requestCode && <RequestCodeDialog session={requestCode} />}
    </Suspense>
  );
}
