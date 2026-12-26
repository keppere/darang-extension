// ──────────────────────────────────────────────
// The Validation part of the Schema tab: the rules of a collection as text, with their level and action. A draft can be
// checked against the documents before it is saved.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { ListChecks, RefreshCw, Save, Sparkles, Square, Undo2 } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, LogoLoader, Select } from '@host/renderer/ui';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import {
  sameRules,
  VALIDATION_ACTIONS,
  VALIDATION_LEVELS,
  type MongoSetValidatorResult,
  type MongoValidation
} from '@ext/dialect-mongodb/shared/validationOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { forgetSchemas } from '../schema/schemaCache';
import type { CollectionSchema } from '../schema/useCollectionSchema';
import { CheckSummary, FailingDocuments } from './CheckResult';
import { RulesEditor } from './RulesEditor';
import { useRulesCheck, type RulesCheck } from './useRulesCheck';
import { useValidation, type ValidationEditing } from './useValidation';
import { CompareRulesDialog, DraftDialog, SaveRulesDialog } from './ValidationDialogs';
import { draftOf, readDraft, type DraftReading, type ValidationDraft } from './validationState';
import { ACTION_LABELS, LEVEL_LABELS, settingsText } from './validationText';

export interface ValidationPartProps {
  readonly tabId: string;
  readonly target: MongoCollectionRef;
  readonly schema: Pick<CollectionSchema, 'analysis' | 'isLoading'>;
}

export function ValidationPart({ tabId, target, schema }: ValidationPartProps) {
  const editing = useValidation(tabId, target);
  const { validation, draft, isConnected, error, reload } = editing;
  if (validation?.unsupported) {
    return <CentredMessage testId="mongo-validation-unsupported" title={validation.unsupported} />;
  }
  if (validation && draft) {
    return (
      <RulesForm
        target={target}
        schema={schema}
        editing={editing}
        validation={validation}
        draft={draft}
      />
    );
  }
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-validation-disconnected" title="Not connected">
        <ConnectButton connectionId={target.connectionId} />
      </CentredMessage>
    );
  }
  if (error !== undefined) {
    return (
      <CentredMessage testId="mongo-validation-error" title="The rules could not be read">
        <p role="alert" className="text-error m-0 max-w-xl break-words">
          {error}
        </p>
        <Button variant="secondary" size="sm" data-testid="mongo-validation-retry" onClick={reload}>
          Retry
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-validation-loading">
      <LogoLoader size="md" />
    </div>
  );
}

type OpenDialog = 'save' | 'draft' | 'compare';

function RulesForm({
  target,
  schema,
  editing,
  validation,
  draft
}: Omit<ValidationPartProps, 'tabId'> & {
  readonly editing: ValidationEditing;
  readonly validation: MongoValidation;
  readonly draft: ValidationDraft;
}) {
  const { isConnected, change, noteRules, reload } = editing;
  const { analysis } = schema;
  const [dialog, setDialog] = useState<OpenDialog>();
  const reading = useMemo(() => readDraft(draft), [draft]);
  const paths = useMemo(() => (analysis ? queryPaths(analysis.schema) : []), [analysis]);
  const check = useRulesCheck(target);
  const isChanged = !reading.ok || !sameRules(reading.rules, draft.loaded);
  const hasMoved = !sameRules(validation.rules, draft.loaded);
  const close = () => setDialog(undefined);

  const discard = async () => {
    const isConfirmed = await hostDialogs.confirm({
      title: 'Discard Changes',
      message: 'Drop your changes and go back to the rules on the server?',
      confirmText: 'Discard',
      isDangerous: true
    });
    if (isConfirmed) change(draftOf(validation.rules));
  };
  const finishSave = (result: MongoSetValidatorResult) => {
    if (result.kind === 'conflict') {
      noteRules(result.current);
      setDialog('compare');
      return;
    }
    noteRules(result.rules);
    change({ loaded: result.rules, level: result.rules.level, action: result.rules.action });
    // The fields that the rules name are part of the schema.
    forgetSchemas(target);
    close();
  };

  return (
    <div data-testid="mongo-validation" className="flex h-full min-h-0 flex-col">
      <RulesNotices
        validation={validation}
        isConnected={isConnected}
        connectionId={target.connectionId}
        hasMoved={hasMoved}
        onCompare={() => setDialog('compare')}
      />
      <RulesToolbar
        schema={schema}
        validation={validation}
        draft={draft}
        reading={reading}
        check={check}
        isConnected={isConnected}
        isChanged={isChanged}
        onChange={change}
        onReload={reload}
        onDiscard={() => void discard()}
        onOpen={setDialog}
      />
      <RulesEditor
        text={draft.text}
        reading={reading}
        paths={paths}
        onChange={text => change({ text })}
      />
      <CheckPanel check={check} reading={reading} />
      {dialog === 'save' && reading.ok && (
        <SaveRulesDialog
          target={target}
          loaded={draft.loaded}
          rules={reading.rules}
          onSaved={finishSave}
          onClose={close}
        />
      )}
      {dialog === 'draft' && analysis && (
        <DraftDialog
          analysis={analysis}
          hasText={draft.text.trim() !== ''}
          onDraft={text => {
            change({ text });
            close();
          }}
          onClose={close}
        />
      )}
      {dialog === 'compare' && (
        <CompareRulesDialog
          draft={draft}
          current={validation.rules}
          onTakeTheirs={() => {
            change(draftOf(validation.rules));
            close();
          }}
          onKeepMine={() => {
            change({ loaded: validation.rules });
            close();
          }}
          onClose={close}
        />
      )}
    </div>
  );
}

function RulesNotices({
  validation: { rules, saveRefusal },
  isConnected,
  connectionId,
  hasMoved,
  onCompare
}: {
  readonly validation: MongoValidation;
  readonly isConnected: boolean;
  readonly connectionId: string;
  readonly hasMoved: boolean;
  readonly onCompare: () => void;
}) {
  return (
    <>
      {!isConnected && (
        <Notice testId="mongo-validation-disconnected" tone="warning">
          Disconnected. Your changes are kept.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {saveRefusal && (
        <Notice testId="mongo-validation-readonly" tone="info">
          {saveRefusal} Rules can be written and checked, but not saved.
        </Notice>
      )}
      {hasMoved && (
        <Notice testId="mongo-validation-moved" tone="warning">
          Someone else changed the rules since you loaded them.
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-validation-open-compare"
            onClick={onCompare}
          >
            Compare
          </Button>
        </Notice>
      )}
      {rules.validatorEjson === undefined && (
        <Notice testId="mongo-validation-none" tone="info">
          This collection has no rules: it takes any document.
        </Notice>
      )}
    </>
  );
}

const LEVELS = VALIDATION_LEVELS.map(value => ({ value, label: LEVEL_LABELS[value] }));

function RulesToolbar({
  schema: { analysis, isLoading },
  validation: { rules, saveRefusal, hasErrorAndLog },
  draft: { level, action },
  reading,
  check,
  isConnected,
  isChanged,
  onChange,
  onReload,
  onDiscard,
  onOpen
}: {
  readonly schema: ValidationPartProps['schema'];
  readonly validation: MongoValidation;
  readonly draft: ValidationDraft;
  readonly reading: DraftReading;
  readonly check: RulesCheck;
  readonly isConnected: boolean;
  readonly isChanged: boolean;
  readonly onChange: ValidationEditing['change'];
  readonly onReload: () => void;
  readonly onDiscard: () => void;
  readonly onOpen: (dialog: OpenDialog) => void;
}) {
  const validatorEjson = reading.ok ? reading.rules.validatorEjson : undefined;
  const actions = VALIDATION_ACTIONS.filter(
    value => value !== 'errorAndLog' || hasErrorAndLog || rules.action === value
  ).map(value => ({ value, label: ACTION_LABELS[value] }));
  const hasSchema = analysis !== undefined && analysis.schema.documentCount > 0;
  return (
    <div className="border-border-subtle flex flex-col gap-1 border-b px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-28">
          <Select
            size="sm"
            aria-label="Level"
            data-testid="mongo-validation-level"
            options={LEVELS}
            value={level}
            onChange={({ target }) => {
              const chosen = VALIDATION_LEVELS.find(known => known === target.value);
              if (chosen) onChange({ level: chosen });
            }}
          />
        </div>
        <div className="w-36">
          <Select
            size="sm"
            aria-label="Action"
            data-testid="mongo-validation-action"
            options={actions}
            value={action}
            disabled={level === 'off'}
            onChange={({ target }) => {
              const chosen = VALIDATION_ACTIONS.find(known => known === target.value);
              if (chosen) onChange({ action: chosen });
            }}
          />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-validation-draft"
            loading={isLoading}
            disabled={!hasSchema}
            title={hasSchema ? undefined : 'No documents were read to start from'}
            onClick={() => onOpen('draft')}
          >
            <Sparkles size={13} aria-hidden="true" />
            Start from the schema
          </Button>
          {check.isRunning ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-validation-check-stop"
              onClick={check.stop}
            >
              <Square size={13} aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-validation-check"
              disabled={!isConnected || validatorEjson === undefined}
              onClick={() => {
                if (validatorEjson !== undefined) check.start(validatorEjson);
              }}
            >
              <ListChecks size={13} aria-hidden="true" />
              Check documents
            </Button>
          )}
          {isChanged ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-validation-discard"
              onClick={onDiscard}
            >
              <Undo2 size={13} aria-hidden="true" />
              Discard
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-validation-reload"
              disabled={!isConnected}
              onClick={onReload}
            >
              <RefreshCw size={13} aria-hidden="true" />
              Reload
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-validation-save"
            disabled={!isConnected || !isChanged || !reading.ok || saveRefusal !== undefined}
            title={saveRefusal}
            onClick={() => onOpen('save')}
          >
            <Save size={13} aria-hidden="true" />
            Save…
          </Button>
        </div>
      </div>
      <p data-testid="mongo-validation-settings" className="text-text-secondary m-0 text-xs">
        {settingsText(level, action)}
      </p>
    </div>
  );
}

function CheckPanel({
  check: { isRunning, outcome, checkedEjson },
  reading
}: {
  readonly check: RulesCheck;
  readonly reading: DraftReading;
}) {
  if (!isRunning && !outcome) return null;
  // Without rules there is nothing that documents could meet or break.
  if (reading.ok && reading.rules.validatorEjson === undefined) return null;
  const isOutdated = !reading.ok || reading.rules.validatorEjson !== checkedEjson;
  return (
    <section
      aria-label="Result of the check"
      data-testid="mongo-validation-result"
      className="border-border-subtle flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto border-t px-3 py-2"
    >
      {isRunning && (
        <p role="status" className="text-text-secondary m-0 flex items-center gap-2 text-xs">
          <LogoLoader size="sm" />
          Checking the documents…
        </p>
      )}
      {outcome && <CheckSummary outcome={outcome} />}
      {outcome && isOutdated && (
        <p data-testid="mongo-validation-outdated" className="text-warning-text m-0 text-xs">
          The rules were edited since this check.
        </p>
      )}
      {outcome?.kind === 'done' && <FailingDocuments test={outcome.test} />}
    </section>
  );
}
