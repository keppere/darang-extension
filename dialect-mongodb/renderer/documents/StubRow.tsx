import type { Dispatch } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Button } from '@host/renderer/ui';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import type { DocumentsAction } from './documentsState';

/** Which stubs can be loaded now. One at a time, since each can be 16 MB. */
export interface StubLoading {
  /** The place on the page of the one being loaded. */
  readonly at?: number;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
}

export type UnloadedDocument = Exclude<ShownDocument, { kind: 'document' }>;

/** A document that did not come with its page: its key, its size and a button to load it. */
export function StubRow({
  document,
  at,
  loading
}: {
  readonly document: UnloadedDocument;
  readonly at: number;
  readonly loading: StubLoading;
}) {
  return (
    <div
      data-testid="mongo-document-stub"
      className="text-text-secondary flex min-h-8 items-center gap-2 px-3 py-1 text-xs"
    >
      <code className="text-text-primary min-w-0 truncate font-mono">
        {previewText(document.key)}
      </code>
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
            loading={loading.at === at}
            disabled={!loading.isConnected || loading.at !== undefined}
            onClick={() => loading.dispatch({ type: 'readStub', at })}
          >
            Load
          </Button>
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
