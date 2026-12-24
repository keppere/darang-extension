import { lazy, Suspense } from 'react';
import { useTransferDialog } from './transferDialog.store';

const ExportDialog = lazy(() =>
  import('./ExportDialog').then(module => ({ default: module.ExportDialog }))
);
const ImportDialog = lazy(() =>
  import('./ImportDialog').then(module => ({ default: module.ImportDialog }))
);

/** Mounted once in the app, so that a menu can open a dialog with no tab of the pack around it. */
export function TransferDialogs() {
  const dialog = useTransferDialog(s => s.dialog);
  const close = useTransferDialog(s => s.close);
  if (!dialog) return null;
  return (
    <Suspense fallback={null}>
      {dialog.kind === 'export' ? (
        <ExportDialog subject={dialog.subject} onClose={close} />
      ) : (
        <ImportDialog subject={dialog.subject} onClose={close} />
      )}
    </Suspense>
  );
}
