import { useMemo, type ReactNode } from 'react';
import { ChevronDown, Copy, Play, Save, Square } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import type { PipelineBuilder } from '@ext/dialect-mongodb/shared/pipelineBuilder';
import { pipelineCode, type PipelineLanguage } from '@ext/dialect-mongodb/shared/pipelineCode';
import { pipelineUpTo } from '@ext/dialect-mongodb/shared/pipelineStages';
import { writePipelineText } from '@ext/dialect-mongodb/shared/pipelineText';
import { openNewCollection } from '../collections/newCollection.store';
import type { MongoCollectionRef } from '../collectionTabs';
import { Notice } from '../documents/DocumentsNotices';
import { refreshDatabase } from '../refreshDatabase';
import { PopupMenuButton } from '../table/PopupChoice';
import { ScreenBar } from '../table/ScreenBar';
import { MONGO_PIPELINE_TAB_KIND } from './pipelineTab';
import { useRunPipeline, writeWarning } from './useRunPipeline';

const LANGUAGES: { language: PipelineLanguage; label: string }[] = [
  { language: 'mongosh', label: 'mongosh' },
  { language: 'node', label: 'Node.js' },
  { language: 'python', label: 'Python' }
];

/** What can be done with the pipeline as a whole, and what came of it. */
export function PipelineBar({
  tabId,
  target,
  builder,
  isConnected,
  changeRefusal,
  children
}: {
  readonly tabId: string;
  readonly target: MongoCollectionRef;
  readonly builder: PipelineBuilder;
  readonly isConnected: boolean;
  readonly changeRefusal: string | undefined;
  /** At the left end. */
  readonly children: ReactNode;
}) {
  const { connectionId, database, collection } = target;
  const { text, stages, problems, lock } = builder;
  const { isRunning, outcome, run, stop } = useRunPipeline(target);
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
      <ScreenBar>
        {children}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {/* A disabled button shows no tooltip of its own. */}
          <span title={refusal}>
            <PopupMenuButton
              label="Copy As"
              testId="mongo-pipeline-copy"
              variant="secondary"
              disabled={!ready}
              items={() =>
                LANGUAGES.map(({ language, label }) => ({
                  label,
                  onClick: () => void copy(language)
                }))
              }
            >
              <Copy size={13} aria-hidden="true" />
              Copy As
              <ChevronDown size={12} aria-hidden="true" />
            </PopupMenuButton>
          </span>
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
      </ScreenBar>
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
    </>
  );
}
