import type { Dispatch } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Button } from '@host/renderer/ui';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import type { DocumentsAction } from './documentsState';
import { MarkBadge } from './StagedMark';
import type { DocumentEditing } from './useDocumentEditing';

/** Which stubs can be loaded now. One at a time, since each can be 16 MB. */
export interface StubLoading {
  /** The place on the page of the one being loaded. */
  readonly at?: number;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
}

export type UnloadedDocument = Exclude<ShownDocument, { kind: 'document' }>;

/** A document that did not come with its page: its key, its size and buttons to load or delete it. */
export function StubRow({
  row,
  document,
  loading,
  editing
}: {
  readonly row: DocumentRow;
  readonly document: UnloadedDocument;
  readonly loading: StubLoading;
  readonly editing: DocumentEditing;
}) {
  const { at, staged } = row;
  return (
    <div
      data-testid="mongo-document-stub"
      className="text-text-secondary flex min-h-8 items-center gap-2 px-3 py-1 text-xs"
    >
      <code className="text-text-primary min-w-0 truncate font-mono">
        {previewText(document.key)}
      </code>
      {staged && <MarkBadge staged={staged} />}
      {document.kind === 'gone' ? (
        <span>This document no longer exists.</span>
      ) : (
        <>
          <span className="shrink-0">
            {formatBytesKB(document.byteLength)}, too large to load with the page
          </span>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-document-load"
            loading={at !== undefined && loading.at === at}
            disabled={!loading.isConnected || loading.at !== undefined}
            onClick={() => at !== undefined && loading.dispatch({ type: 'readStub', at })}
          >
            Load
          </Button>
          {staged ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => editing.stage({ type: 'discard', id: staged.id })}
            >
              Undo Delete
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              data-testid="mongo-document-delete"
              onClick={() => editing.deleteDocuments([row])}
            >
              Delete
            </Button>
          )}
          {document.error !== undefined && (
            <span role="alert" className="text-error min-w-0 truncate" title={document.error}>
              {document.error}
            </span>
          )}
        </>
      )}
    </div>
  );
}
