// ──────────────────────────────────────────────
// The pipeline builder of a collection: a line for each stage beside the same pipeline as text, with a preview after each stage.
// ──────────────────────────────────────────────

import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Select } from '@host/renderer/ui';
import {
  openPipeline,
  pipelineReducer,
  type PipelineBuilder
} from '@ext/dialect-mongodb/shared/pipelineBuilder';
import { isFirstOnly, offeredStages } from '@ext/dialect-mongodb/shared/pipelineStages';
import { countText } from '@ext/dialect-mongodb/shared/stagedEdits';
import { ConnectButton, Notice } from '../documents/DocumentsNotices';
import { useSearchIndexes } from '../indexes/useSearchIndexes';
import { PopupChoice } from '../table/PopupChoice';
import { ScreenFooter } from '../table/ScreenFooter';
import { WithDrawer } from '../table/WithDrawer';
import { PipelineBar } from './PipelineBar';
import { MONGO_PIPELINE_TAB_KIND } from './pipelineTab';
import { PipelineTextPane } from './PipelineTextPane';
import { PreviewDocuments } from './PreviewDocuments';
import { StageList } from './StageList';
import type { PreviewedDocument } from './StagePreviewPanel';
import { useIsSettled } from './useIsSettled';

type PipelineView = 'stages' | 'both' | 'text';

const VIEWS: { value: PipelineView; label: string }[] = [
  { value: 'stages', label: 'Stages' },
  { value: 'both', label: 'Both' },
  { value: 'text', label: 'Text' }
];

export function MongoPipelineTab({ tabId, isActive, payload }: TabViewProps<'mongo-pipeline'>) {
  const [builder, dispatch] = useReducer(pipelineReducer, payload.text, openPipeline);
  const [view, setView] = useState<PipelineView>('both');
  // It belongs to the pipeline it was read with.
  const [opened, setOpened] = useState<{ text: string; document: PreviewedDocument }>();
  const { connectionId } = payload;
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const { text, stages, lock, problems } = builder;
  const { answer } = useSearchIndexes(payload);
  const hasSearch = answer?.kind === 'listed';

  useEffect(() => {
    updateTabPayload(tabId, MONGO_PIPELINE_TAB_KIND, previous =>
      previous.text === text ? previous : { ...previous, text }
    );
  }, [tabId, text]);

  const lines = useRef<HTMLOListElement>(null);
  const addedAt = useRef<number>(undefined);
  /** A select takes the focus back as it closes. After an added stage it goes on to that stage's body, whose starting text
   *  is selected, so that typing writes the stage instead of picking another. */
  const goToAddedStage = () => {
    if (addedAt.current === undefined) return;
    const body = lines.current?.children[addedAt.current]?.querySelector('textarea');
    addedAt.current = undefined;
    body?.focus();
    body?.select();
  };
  const addStage = (operator: string) => {
    const afterId = isFirstOnly(operator) ? undefined : stages.at(-1)?.id;
    addedAt.current = afterId === undefined ? 0 : stages.length;
    dispatch({ type: 'add', operator, afterId });
  };

  return (
    <div data-testid="mongo-pipeline-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <PipelineBar
        tabId={tabId}
        target={payload}
        builder={builder}
        isConnected={isConnected}
        changeRefusal={answer?.changeRefusal}
      >
        <AddStage
          builder={builder}
          hasSearch={hasSearch}
          onAdd={addStage}
          onFocus={goToAddedStage}
        />
      </PipelineBar>
      <PipelineNotices builder={builder} isConnected={isConnected} connectionId={connectionId} />
      <WithDrawer
        drawer={
          opened?.text === text
            ? {
                title: `Document ${opened.document.at + 1} after stage ${
                  stages.findIndex(({ id }) => id === opened.document.stageId) + 1
                }`,
                body: <OpenedDocument document={opened.document} isVisible={isActive} />
              }
            : undefined
        }
        onClose={() => setOpened(undefined)}
      >
        <div className="flex min-h-0 flex-1">
          {view !== 'text' && (
            <div className="min-w-0 flex-1 overflow-y-auto">
              <StageList
                ref={lines}
                target={payload}
                builder={builder}
                isVisible={isActive}
                hasSearch={hasSearch}
                dispatch={dispatch}
                onOpenDocument={document => setOpened({ text, document })}
              />
            </div>
          )}
          {view !== 'stages' && (
            <div
              className={`min-w-0 ${view === 'both' ? 'border-border-subtle w-2/5 border-l' : 'flex-1'}`}
            >
              <PipelineTextPane
                text={text}
                onChange={changed => dispatch({ type: 'setText', text: changed })}
              />
            </div>
          )}
        </div>
        <ScreenFooter
          text={
            lock?.kind === 'unreadable' || problems.length > 0
              ? 'The pipeline has a mistake'
              : `${countText(stages.length, 'stage')} · a preview reads at most 20 documents and never writes`
          }
          refreshTestId="mongo-pipeline-refresh"
        >
          <PopupChoice
            label="View"
            testId="mongo-pipeline-view"
            value={view}
            options={VIEWS}
            onChange={setView}
          />
        </ScreenFooter>
      </WithDrawer>
    </div>
  );
}

function AddStage({
  builder: { stages, lock },
  hasSearch,
  onAdd,
  onFocus
}: {
  readonly builder: PipelineBuilder;
  readonly hasSearch: boolean;
  readonly onAdd: (operator: string) => void;
  readonly onFocus: () => void;
}) {
  // A search goes to the front, so one that is there already leaves no place for another.
  const startsWithSearch = stages.some(({ enabled, operator }) => enabled && isFirstOnly(operator));
  const offered = offeredStages([], hasSearch && !startsWithSearch);
  return (
    <div className="w-36">
      <Select
        size="sm"
        aria-label="Add a stage"
        data-testid="mongo-stage-add"
        placeholder="Add Stage…"
        options={offered.map(value => ({ value, label: value }))}
        value=""
        disabled={lock !== undefined}
        onFocus={onFocus}
        onChange={({ target: { value: operator } }) => {
          // The select also reports that the chosen option has left the list, as those of Search do.
          if (operator !== '') onAdd(operator);
        }}
      />
    </div>
  );
}

function PipelineNotices({
  builder: { text, lock, problems },
  isConnected,
  connectionId
}: {
  readonly builder: PipelineBuilder;
  readonly isConnected: boolean;
  readonly connectionId: string;
}) {
  const isSettled = useIsSettled(text);
  return (
    <>
      {!isConnected && (
        <Notice testId="mongo-pipeline-disconnected" tone="warning">
          Not connected. The pipeline can be written, but not run.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {lock && (isSettled || lock.kind !== 'unreadable') && (
        <Notice testId="mongo-pipeline-lock" tone="warning">
          {lock.kind === 'unreadable'
            ? `The text is no pipeline, so the stages are those from before. ${lock.message}`
            : lock.message}
        </Notice>
      )}
      {isSettled && !lock && problems.length > 0 && (
        <Notice testId="mongo-pipeline-problem" tone="error">
          Line {problems[0].line}, column {problems[0].column}: {problems[0].message}
        </Notice>
      )}
    </>
  );
}

function OpenedDocument({
  document: { documentEjson },
  isVisible
}: {
  readonly document: PreviewedDocument;
  readonly isVisible: boolean;
}) {
  const documentEjsons = useMemo(() => [documentEjson], [documentEjson]);
  return (
    <div data-testid="mongo-pipeline-document" className="min-h-0 flex-1 py-2">
      <PreviewDocuments documentEjsons={documentEjsons} isVisible={isVisible} />
    </div>
  );
}
