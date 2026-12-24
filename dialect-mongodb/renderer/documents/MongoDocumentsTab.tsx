import { FileJson } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';

/** The tab a collection opens. It names the collection and says its documents cannot be shown yet. */
export function MongoDocumentsTab({ payload }: TabViewProps<'mongo-documents'>) {
  return (
    <div
      data-testid="mongo-documents-tab"
      className="text-text-secondary flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm"
    >
      <FileJson size={28} className="text-text-muted" aria-hidden="true" />
      <h2 className="text-text-primary m-0 font-mono text-sm font-semibold">
        {payload.database}.{payload.collection}
      </h2>
      <p className="m-0">Browsing documents is not available yet.</p>
    </div>
  );
}
