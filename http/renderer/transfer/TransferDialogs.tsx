import { lazy, Suspense } from 'react';
import { useExportStore } from './export.store';
import { useImportStore } from './import.store';

const ImportDialog = lazy(() =>
  import('./ImportDialog').then(module => ({ default: module.ImportDialog }))
);
const ExportDialog = lazy(() =>
  import('./ExportDialog').then(module => ({ default: module.ExportDialog }))
);

/** The dialogs, over whatever the user opened them from. */
export function TransferDialogs() {
  const importing = useImportStore(s => s.session);
  const exporting = useExportStore(s => s.session);
  return (
    <Suspense fallback={null}>
      {importing && <ImportDialog session={importing} />}
      {exporting && <ExportDialog session={exporting} />}
    </Suspense>
  );
}
