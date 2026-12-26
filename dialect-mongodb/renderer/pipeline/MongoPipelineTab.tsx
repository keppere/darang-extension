// ──────────────────────────────────────────────
// The pipeline builder of a collection: its stages as cards beside the same pipeline as text, with a preview after each stage.
// ──────────────────────────────────────────────

import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type FocusEvent
} from 'react';
import { Copy, Layers, Play, Save, Square } from 'lucide-react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button, ContextMenu, SegmentedControl, Select } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/dialogs';
import { writeHostClipboardText } from '@host/renderer/uiState';
import {
  openPipeline,
  pipelineReducer,
  type PipelineAction,
  type PipelineBuilder
} from '@ext/dialect-mongodb/shared/pipelineBuilder';
import { pipelineCode, type PipelineLanguage } from '@ext/dialect-mongodb/shared/pipelineCode';
import {
  isFirstOnly,
  offeredStages,
  pipelineUpTo
} from '@ext/dialect-mongodb/shared/pipelineStages';
import { writePipelineText } from '@ext/dialect-mongodb/shared/pipelineText';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import { openNewCollection } from '../collections/newCollection.store';
import type { MongoCollectionRef } from '../collectionTabs';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { useSearchIndexes } from '../indexes/useSearchIndexes';
import { refreshDatabase } from '../refreshDatabase';
import { useCollectionSchema } from '../schema/useCollectionSchema';
import { MONGO_PIPELINE_TAB_KIND } from './pipelineTab';
import { PipelineTextPane } from './PipelineTextPane';
import { StageCard } from './StageCard';
import { useRunPipeline, writeWarning } from './useRunPipeline';

type PipelineView = 'stages' | 'both' | 'text';

const VIEWS: { value: PipelineView; label: string }[] = [
  { value: 'stages', label: 'Stages' },
  { value: 'both', label: 'Both' },
  { value: 'text', label: 'Text' }
];

const LANGUAGES: { language: PipelineLanguage; label: string }[] = [
  { language: 'mongosh', label: 'mongosh' },
  { language: 'node', label: 'Node.js' },
  { language: 'python', label: 'Python' }
];

/** After these a document still has the collection's own fields. */
const KEEPS_FIELDS: ReadonlySet<string> = new Set([
  '$addFields',
  '$limit',
  '$match',
  '$sample',
  '$search',
  '$set',
  '$skip',
  '$sort',
  '$vectorSearch'
]);

export function MongoPipelineTab({ tabId, isActive, payload }: TabViewProps<'mongo-pipeline'>) {
  const [builder, dispatch] = useReducer(pipelineReducer, payload.text, openPipeline);
  const [view, setView] = useState<PipelineView>('both');
  const { connectionId } = payload;
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const { text, lock, problems } = builder;
  const { answer } = useSearchIndexes(payload);

  useEffect(() => {
    updateTabPayload(tabId, MONGO_PIPELINE_TAB_KIND, previous =>
      previous.text === text ? previous : { ...previous, text }
    );
  }, [tabId, text]);

  return (
    <div data-testid="mongo-pipeline-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <PipelineHeader
        tabId={tabId}
        target={payload}
        builder={builder}
        isConnected={isConnected}
        changeRefusal={answer?.changeRefusal}
        view={view}
        onView={setView}
      />
      {!isConnected && (
        <Notice testId="mongo-pipeline-disconnected" tone="warning">
          Not connected. The pipeline can be written, but not run.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {lock && (
        <Notice testId="mongo-pipeline-lock" tone="warning">
          {lock.kind === 'unreadable'
            ? `The text is no pipeline, so the stages are those from before. ${lock.message}`
            : lock.message}
        </Notice>
      )}
      {!lock && problems.length > 0 && (
        <Notice testId="mongo-pipeline-problem" tone="error">
          Line {problems[0].line}, column {problems[0].column}: {problems[0].message}
        </Notice>
      )}
      <div className="flex min-h-0 flex-1">
        {view !== 'text' && (
          <div className="min-w-0 flex-1 overflow-y-auto p-3">
            <StageList
              target={payload}
              builder={builder}
              isVisible={isActive}
              hasSearch={answer?.kind === 'listed'}
              dispatch={dispatch}
            />
          </div>
        )}
        {view !== 'stages' && (
          <div
            className={`min-w-0 flex-1 ${view === 'both' ? 'border-border-subtle border-l' : ''}`}
          >
            <PipelineTextPane
              text={text}
              onChange={changed => dispatch({ type: 'setText', text: changed })}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ── The header ──

function PipelineHeader({
  tabId,
  target,
  builder,
  isConnected,
  changeRefusal,
  view,
  onView
}: {
  readonly tabId: string;
  readonly target: MongoCollectionRef;
  readonly builder: PipelineBuilder;
  readonly isConnected: boolean;
  readonly changeRefusal: string | undefined;
  readonly view: PipelineView;
  readonly onView: (view: PipelineView) => void;
}) {
  const { connectionId, database, collection } = target;
  const { text, stages, problems, lock } = builder;
  const { isRunning, outcome, run, stop } = useRunPipeline(target);
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number }>();
  const pipeline = useMemo(() => pipelineUpTo(stages), [stages]);
  // Stages that are not those of the text must not run, be saved or be copied.
  const ready = pipeline.ok && lock?.kind !== 'unreadable' && problems.length === 0;
  const warning = ready ? writeWarning(target, pipeline.pipeline) : undefined;
  const refusal = ready ? undefined : 'The pipeline has a mistake';

  const enabledText = () => writePipelineText(stages.filter(({ enabled }) => enabled));
  const copy = async (language: PipelineLanguage) => {
    if (!pipeline.ok) return;
    const source = { database, collection, text: enabledText(), pipeline: pipeline.pipeline };
    const { success, error } = await writeHostClipboardText(pipelineCode(language, source));
    if (!success) {
      await hostDialogs.alert({ title: 'Not copied', message: error ?? 'Unknown error' });
    }
  };
  const saveAsView = () =>
    openNewCollection({
      connectionId,
      database,
      view: { source: collection, pipeline: enabledText() },
      onCreated: () => {
        updateTabPayload(tabId, MONGO_PIPELINE_TAB_KIND, previous => ({
          ...previous,
          savedText: text
        }));
        return refreshDatabase(connectionId, database);
      }
    });

  return (
    <>
      <div className="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <Layers size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2 className="text-text-primary m-0 min-w-0 truncate font-mono text-sm font-semibold">
          {database}.{collection}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <SegmentedControl
            size="sm"
            ariaLabel="View"
            value={view}
            options={VIEWS}
            onChange={onView}
          />
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-pipeline-copy"
            aria-haspopup="menu"
            disabled={!ready}
            title={refusal}
            onClick={event => {
              const { left, bottom } = event.currentTarget.getBoundingClientRect();
              setCopyMenu({ x: left, y: bottom });
            }}
          >
            <Copy size={13} aria-hidden="true" />
            Copy As…
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-pipeline-save-view"
            disabled={
              !ready || !isConnected || warning !== undefined || changeRefusal !== undefined
            }
            title={refusal ?? (warning ? 'A view cannot write' : changeRefusal)}
            onClick={saveAsView}
          >
            <Save size={13} aria-hidden="true" />
            Save as View…
          </Button>
          {isRunning && (
            <Button variant="secondary" size="sm" data-testid="mongo-pipeline-stop" onClick={stop}>
              <Square size={13} aria-hidden="true" />
              Stop
            </Button>
          )}
          {!isRunning && warning && pipeline.ok && (
            // A disabled button shows no tooltip of its own.
            <span className="flex" title={changeRefusal}>
              <Button
                variant="danger"
                size="sm"
                data-testid="mongo-pipeline-run"
                disabled={!isConnected || changeRefusal !== undefined}
                onClick={() => void run(pipeline.pipeline, warning)}
              >
                <Play size={13} aria-hidden="true" />
                Run and Write…
              </Button>
            </span>
          )}
        </div>
      </div>
      {warning && changeRefusal && (
        <Notice testId="mongo-pipeline-read-only" tone="info">
          {changeRefusal} This pipeline writes, so it cannot run here. Its stages can still be
          previewed.
        </Notice>
      )}
      {outcome && (
        <Notice testId="mongo-pipeline-outcome" tone={outcome.tone}>
          {outcome.text}
        </Notice>
      )}
      {copyMenu && (
        <ContextMenu
          {...copyMenu}
          items={LANGUAGES.map(({ language, label }) => ({
            label,
            onClick: () => void copy(language)
          }))}
          onClose={() => setCopyMenu(undefined)}
        />
      )}
    </>
  );
}

// ── The stages ──

function StageList({
  target,
  builder: { stages, lock },
  isVisible,
  hasSearch,
  dispatch
}: {
  readonly target: MongoCollectionRef;
  readonly builder: PipelineBuilder;
  readonly isVisible: boolean;
  readonly hasSearch: boolean;
  readonly dispatch: Dispatch<PipelineAction>;
}) {
  const [previewed, setPreviewed] = useState<ReadonlySet<string>>(() => new Set());
  // The names of the fields are read when someone starts to write, not for every tab that opens.
  const [hasBeenUsed, setHasBeenUsed] = useState(false);
  const { analysis } = useCollectionSchema(target, 'small', hasBeenUsed);
  const paths = useMemo(() => (analysis ? queryPaths(analysis.schema) : []), [analysis]);
  // A search goes to the front, so one that is there already leaves no place for another.
  const startsWithSearch = stages.some(({ enabled, operator }) => enabled && isFirstOnly(operator));
  const offered = offeredStages([], hasSearch && !startsWithSearch);
  const isLocked = lock !== undefined;
  const firstChange = stages.findIndex(
    ({ enabled, operator }) => enabled && !KEEPS_FIELDS.has(operator)
  );
  const togglePreview = (id: string) =>
    setPreviewed(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const addSelect = useRef<HTMLButtonElement>(null);
  const cards = useRef<HTMLOListElement>(null);
  const addedAt = useRef<number>(undefined);
  // A select takes the focus back as it closes. After an added stage it goes on to that stage's body, whose starting text
  // is selected, so that typing writes the stage instead of picking another.
  const handleFocus = ({ target: focused }: FocusEvent<HTMLElement>) => {
    setHasBeenUsed(true);
    if (addedAt.current === undefined || focused !== addSelect.current) return;
    const body = cards.current?.children[addedAt.current]?.querySelector('textarea');
    addedAt.current = undefined;
    body?.focus();
    body?.select();
  };

  return (
    <div onFocus={handleFocus}>
      {stages.length === 0 && (
        <CentredMessage testId="mongo-pipeline-empty" title="No stages yet">
          <p className="m-0">Add a stage here, or write the pipeline as text.</p>
        </CentredMessage>
      )}
      <ol ref={cards} className="m-0 flex flex-col gap-2 p-0">
        {stages.map((stage, at) => (
          <StageCard
            key={stage.id}
            target={target}
            stages={stages}
            at={at}
            isLocked={isLocked}
            paths={firstChange === -1 || at <= firstChange ? paths : undefined}
            showsPreview={previewed.has(stage.id)}
            isVisible={isVisible}
            hasSearch={hasSearch}
            dispatch={dispatch}
            onTogglePreview={togglePreview}
          />
        ))}
      </ol>
      <div className="mt-2 w-48">
        <Select
          ref={addSelect}
          size="sm"
          aria-label="Add a stage"
          data-testid="mongo-stage-add"
          placeholder="Add stage…"
          options={offered.map(value => ({ value, label: value }))}
          value=""
          disabled={isLocked}
          onChange={({ target: { value: operator } }) => {
            // The select also reports that the chosen option has left the list, as those of Search do.
            if (operator === '') return;
            const afterId = isFirstOnly(operator) ? undefined : stages.at(-1)?.id;
            addedAt.current = afterId === undefined ? 0 : stages.length;
            dispatch({ type: 'add', operator, afterId });
          }}
        />
      </div>
    </div>
  );
}
