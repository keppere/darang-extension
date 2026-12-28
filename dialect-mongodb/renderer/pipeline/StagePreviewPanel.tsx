import { useMemo, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { Button, LogoLoader } from '@host/renderer/ui';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  PREVIEW_DOCUMENTS,
  PREVIEW_INPUT_DOCUMENTS,
  type MongoPipelinePreview
} from '@ext/dialect-mongodb/shared/pipelineOps';
import { previewPipeline, type PipelineStage } from '@ext/dialect-mongodb/shared/pipelineStages';
import type { MongoCollectionRef } from '../collectionTabs';
import { PopupChoice } from '../table/PopupChoice';
import { PreviewDocuments } from './PreviewDocuments';
import { PreviewTable } from './PreviewTable';
import { useStagePreview, type StagePreview } from './useStagePreview';

const HEIGHT = 'h-56';

type PreviewView = 'table' | 'json';

const VIEWS: { value: PreviewView; label: string }[] = [
  { value: 'table', label: 'Table' },
  { value: 'json', label: 'JSON' }
];

/** A document of a preview whose details are open. */
export interface PreviewedDocument {
  readonly stageId: string;
  /** Its place in the preview, from 0. */
  readonly at: number;
  readonly documentEjson: string;
}

export interface StagePreviewPanelProps {
  readonly target: MongoCollectionRef;
  readonly stages: readonly PipelineStage[];
  readonly stageId: string;
  readonly isVisible: boolean;
  readonly onOpenDocument: (document: PreviewedDocument) => void;
}

/** The first documents that come out of a stage. */
export function StagePreviewPanel({
  target,
  stages,
  stageId,
  isVisible,
  onOpenDocument
}: StagePreviewPanelProps) {
  const [view, setView] = useState<PreviewView>('table');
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
        className="text-text-secondary m-0 pr-3 pb-2 pl-10 text-xs"
      >
        {pipeline.message}
      </p>
    );
  }
  const { isConnected, isLoading, stop, runAgain } = preview;
  return (
    <div data-testid="mongo-stage-preview" aria-busy={isLoading} className="pr-1.5 pb-2 pl-10">
      <div className="flex min-h-7 items-center gap-1 text-xs">
        <span
          role="status"
          data-testid="mongo-stage-preview-status"
          className="text-text-secondary min-w-0 flex-1"
        >
          {statusText(preview)}
        </span>
        <PopupChoice
          label="View"
          testId="mongo-stage-preview-view"
          value={view}
          options={VIEWS}
          onChange={setView}
        />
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
            Run Again
          </Button>
        )}
      </div>
      <PreviewBody
        preview={preview}
        view={view}
        isVisible={isVisible}
        onOpen={(at, documentEjson) => onOpenDocument({ stageId, at, documentEjson })}
      />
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
  view,
  isVisible,
  onOpen
}: {
  readonly preview: StagePreview;
  readonly view: PreviewView;
  readonly isVisible: boolean;
  readonly onOpen: (at: number, documentEjson: string) => void;
}) {
  if (ending?.kind === 'failed') {
    return (
      <p
        role="alert"
        data-testid="mongo-stage-preview-error"
        className="text-error m-0 text-xs break-words"
      >
        {ending.message}
      </p>
    );
  }
  if (preview && preview.documentEjsons.length > 0) {
    return (
      <div className={isLoading ? 'opacity-60' : ''}>
        {view === 'table' ? (
          <PreviewTable
            documentEjsons={preview.documentEjsons}
            onOpen={at => onOpen(at, preview.documentEjsons[at])}
          />
        ) : (
          <div className={HEIGHT}>
            <PreviewDocuments documentEjsons={preview.documentEjsons} isVisible={isVisible} />
          </div>
        )}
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
