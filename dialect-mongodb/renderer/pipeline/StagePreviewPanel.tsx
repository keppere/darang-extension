import { useMemo } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { Button, LogoLoader, VirtualTree } from '@host/renderer/ui';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { documentLines, type DocumentLine } from '@ext/dialect-mongodb/shared/documentRows';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  PREVIEW_DOCUMENTS,
  PREVIEW_INPUT_DOCUMENTS,
  type MongoPipelinePreview
} from '@ext/dialect-mongodb/shared/pipelineOps';
import { previewPipeline, type PipelineStage } from '@ext/dialect-mongodb/shared/pipelineStages';
import type { MongoCollectionRef } from '../collectionTabs';
import { DocumentLineRow } from '../documents/DocumentLineRow';
import { openDepths, useOpenNodes } from '../documents/openNodes';
import { useStagePreview, type StagePreview } from './useStagePreview';

const HEIGHT = 'h-56';

export interface StagePreviewPanelProps {
  readonly target: MongoCollectionRef;
  readonly stages: readonly PipelineStage[];
  readonly stageId: string;
  readonly isVisible: boolean;
}

/** The first documents that come out of a stage. */
export function StagePreviewPanel({ target, stages, stageId, isVisible }: StagePreviewPanelProps) {
  const pipeline = useMemo(() => previewPipeline(stages, stageId), [stages, stageId]);
  const pipelineEjson = useMemo(
    () => (pipeline.ok ? writeEjson(pipeline.pipeline) : undefined),
    [pipeline]
  );
  const preview = useStagePreview(target, pipelineEjson);
  if (!pipeline.ok) {
    return (
      <p
        data-testid="mongo-stage-preview-refusal"
        className="border-border-subtle text-text-secondary m-0 border-t px-3 py-2 text-xs"
      >
        {pipeline.message}
      </p>
    );
  }
  const { isConnected, isLoading, stop, runAgain } = preview;
  return (
    <div
      data-testid="mongo-stage-preview"
      aria-busy={isLoading}
      className="border-border-subtle border-t"
    >
      <div className="flex min-h-8 items-center gap-2 px-3 py-1 text-xs">
        <span
          role="status"
          data-testid="mongo-stage-preview-status"
          className="text-text-secondary min-w-0 flex-1"
        >
          {statusText(preview)}
        </span>
        {isLoading ? (
          <Button variant="ghost" size="sm" data-testid="mongo-stage-preview-stop" onClick={stop}>
            <Square size={12} aria-hidden="true" />
            Stop
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            data-testid="mongo-stage-preview-again"
            disabled={!isConnected}
            onClick={runAgain}
          >
            <RefreshCw size={12} aria-hidden="true" />
            Run again
          </Button>
        )}
      </div>
      <PreviewBody preview={preview} isVisible={isVisible} />
    </div>
  );
}

function statusText({ isConnected, isLoading, ending, preview }: StagePreview): string {
  if (isLoading) return preview ? 'Reading… These are the documents from before.' : 'Reading…';
  if (!isConnected && !ending) return 'Not connected';
  switch (ending?.kind) {
    case undefined:
      return '';
    case 'stopped':
      return 'Stopped';
    case 'failed':
      return 'The preview failed';
    case 'done':
      return previewText(ending.preview);
    default:
      return ending satisfies never;
  }
}

function previewText({
  documentEjsons: { length: count },
  hasMore,
  limitedAt,
  isCutBySize,
  note
}: MongoPipelinePreview): string {
  const limit = limitedAt
    ? ` ${limitedAt} got at most the first ${PREVIEW_INPUT_DOCUMENTS.toLocaleString('en-US')} documents here, so the full result can differ.`
    : '';
  const input = note ? `${limit} ${note}` : limit;
  if (isCutBySize && count === 0) return `The first document is too large to show.${input}`;
  if (count === 0) return `No documents.${input}`;
  const documents = count === 1 ? '1 document' : `${count} documents`;
  if (isCutBySize) return `The first ${documents}: they are large.${input}`;
  return hasMore ? `The first ${PREVIEW_DOCUMENTS} documents.${input}` : `${documents}.${input}`;
}

function PreviewBody({
  preview: { ending, preview, isLoading },
  isVisible
}: {
  readonly preview: StagePreview;
  readonly isVisible: boolean;
}) {
  if (ending?.kind === 'failed') {
    return (
      <p
        role="alert"
        data-testid="mongo-stage-preview-error"
        className="text-error m-0 px-3 pb-2 text-xs break-words"
      >
        {ending.message}
      </p>
    );
  }
  if (preview && preview.documentEjsons.length > 0) {
    return (
      <div className={`${HEIGHT} ${isLoading ? 'opacity-60' : ''}`}>
        <PreviewDocuments documentEjsons={preview.documentEjsons} isVisible={isVisible} />
      </div>
    );
  }
  if (!isLoading) return null;
  return (
    <div className={`${HEIGHT} flex items-center justify-center`}>
      <LogoLoader size="sm" />
    </div>
  );
}

function PreviewDocuments({
  documentEjsons,
  isVisible
}: {
  readonly documentEjsons: readonly string[];
  readonly isVisible: boolean;
}) {
  const { isOpenTo, toggle } = useOpenNodes();
  const documents = useMemo(() => documentEjsons.map(readEjsonObject), [documentEjsons]);
  const lines = useMemo(() => {
    const depths = openDepths(
      documents.map(value => ({ kind: 'document', value, byteLength: bsonByteLength(value) }))
    );
    return documents.flatMap((document, at) =>
      documentLines(document, 'shell', `d${at}`, isOpenTo(depths[at]))
    );
  }, [documents, isOpenTo]);
  return (
    <VirtualTree<DocumentLine>
      rows={lines}
      getRowId={line => line.id}
      renderRow={line => (
        <DocumentLineRow
          line={line}
          startsDocument={line.depth === 0 && line.text !== '}'}
          onToggle={toggle}
        />
      )}
      estimateRowSize={() => 20}
      isVisible={isVisible}
      className="h-full overflow-y-auto"
    />
  );
}
