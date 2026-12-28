// ──────────────────────────────────────────────
// The Validation part of the Schema tab: the rules of a collection as text, with their level and action. A draft can be
// checked against the documents before it is saved.
// ──────────────────────────────────────────────

import { useMemo, useState, type ReactNode } from 'react';
import { ListChecks, Sparkles, Square } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, LogoLoader, Select } from '@host/renderer/ui';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import {
  sameRules,
  VALIDATION_ACTIONS,
  VALIDATION_LEVELS,
  type MongoFailingDocument,
  type MongoSetValidatorResult,
  type MongoValidation
} from '@ext/dialect-mongodb/shared/validationOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { forgetSchemas } from '../schema/schemaCache';
import type { CollectionSchema } from '../schema/useCollectionSchema';
import { ScreenBar } from '../table/ScreenBar';
import { ScreenFooter } from '../table/ScreenFooter';
import { SaveBar } from '../table/SaveBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { CheckSummary, FailingDocument, FailingDocuments, failingId } from './CheckResult';
import { RulesEditor } from './RulesEditor';
import { useRulesCheck, type RulesCheck } from './useRulesCheck';
import { useValidation, type ValidationEditing } from './useValidation';
import { CompareRulesDialog, DraftDialog, SaveRulesDialog } from './ValidationDialogs';
import { draftOf, readDraft, type DraftReading, type ValidationDraft } from './validationState';
import { ACTION_LABELS, LEVEL_LABELS, settingsText } from './validationText';

export interface ValidationPartProps {
  readonly tabId: string;
  readonly target: MongoCollectionRef;
  readonly isActive: boolean;
  readonly schema: Pick<CollectionSchema, 'analysis' | 'isLoading'>;
  /** Between the fields and the validation. */
  readonly partSwitch: ReactNode;
}

export function ValidationPart(props: ValidationPartProps) {
  const { tabId, target, partSwitch } = props;
  const editing = useValidation(tabId, target);
  const { validation, draft } = editing;
  if (validation && draft && !validation.unsupported) {
    return <RulesForm {...props} editing={editing} validation={validation} draft={draft} />;
  }
  return (
    <>
      <ScreenBar>{partSwitch}</ScreenBar>
      <div className="min-h-0 flex-1">
        <NoRules editing={editing} connectionId={target.connectionId} />
      </div>
    </>
  );
}

function NoRules({
  editing: { validation, isConnected, error, reload },
  connectionId
}: {
  readonly editing: ValidationEditing;
  readonly connectionId: string;
}) {
  if (validation?.unsupported) {
    return <CentredMessage testId="mongo-validation-unsupported" title={validation.unsupported} />;
  }
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-validation-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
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

const NO_FAILING: readonly MongoFailingDocument[] = [];

function RulesForm({
  isActive,
  target,
  schema,
  partSwitch,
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
  const failing = check.outcome?.kind === 'done' ? check.outcome.test.first : NO_FAILING;
  const failingRow = useOpenRow(failing, failingId);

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
    <div data-testid="mongo-validation" className="flex min-h-0 flex-1 flex-col">
      <RulesToolbar
        partSwitch={partSwitch}
        schema={schema}
        validation={validation}
        draft={draft}
        reading={reading}
        check={check}
        isConnected={isConnected}
        onChange={change}
        onStart={() => setDialog('draft')}
      />
      <RulesNotices
        validation={validation}
        isConnected={isConnected}
        connectionId={target.connectionId}
        hasMoved={hasMoved}
        onCompare={() => setDialog('compare')}
      />
      <WithDrawer
        drawer={
          failingRow.row && {
            title: 'Document that breaks the rules',
            body: <FailingDocument document={failingRow.row} />
          }
        }
        onClose={failingRow.close}
      >
        <RulesEditor
          text={draft.text}
          reading={reading}
          paths={paths}
          onChange={text => change({ text })}
        />
        <CheckPanel
          check={check}
          reading={reading}
          onOpen={failingRow.open}
          onSelect={failingRow.select}
        />
        <ScreenFooter
          text={
            <span data-testid="mongo-validation-settings">
              {draft.text.trim() ? settingsText(draft.level, draft.action) : 'Nothing is checked'}
            </span>
          }
          refreshTestId="mongo-validation-reload"
          canRefresh={isConnected && !isChanged}
          onRefresh={reload}
        />
      </WithDrawer>
      {isChanged && (
        <SaveBar
          testId="mongo-validation"
          isActive={isActive && dialog === undefined}
          summary="Validation rules not saved"
          isSaving={false}
          problem={isConnected ? validation.saveRefusal : 'Not connected'}
          canSave={reading.ok}
          onDiscard={() => void discard()}
          onSave={() => setDialog('save')}
        />
      )}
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
  partSwitch,
  schema: { analysis, isLoading },
  validation: { rules, hasErrorAndLog },
  draft: { level, action },
  reading,
  check,
  isConnected,
  onChange,
  onStart
}: {
  readonly partSwitch: ReactNode;
  readonly schema: ValidationPartProps['schema'];
  readonly validation: MongoValidation;
  readonly draft: ValidationDraft;
  readonly reading: DraftReading;
  readonly check: RulesCheck;
  readonly isConnected: boolean;
  readonly onChange: ValidationEditing['change'];
  readonly onStart: () => void;
}) {
  const validatorEjson = reading.ok ? reading.rules.validatorEjson : undefined;
  const actions = VALIDATION_ACTIONS.filter(
    value => value !== 'errorAndLog' || hasErrorAndLog || rules.action === value
  ).map(value => ({ value, label: ACTION_LABELS[value] }));
  const hasSchema = analysis !== undefined && analysis.schema.documentCount > 0;
  return (
    <ScreenBar>
      {partSwitch}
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
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-validation-draft"
          loading={isLoading}
          disabled={!hasSchema}
          title={hasSchema ? undefined : 'No documents were read to start from'}
          onClick={onStart}
        >
          <Sparkles size={13} aria-hidden="true" />
          Start from the Schema…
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
            Check Documents
          </Button>
        )}
      </div>
    </ScreenBar>
  );
}

function CheckPanel({
  check: { isRunning, outcome, checkedEjson },
  reading,
  onOpen,
  onSelect
}: {
  readonly check: RulesCheck;
  readonly reading: DraftReading;
  readonly onOpen: (document: MongoFailingDocument) => void;
  readonly onSelect: (document: MongoFailingDocument) => void;
}) {
  if (!isRunning && !outcome) return null;
  // Without rules there is nothing that documents could meet or break.
  if (reading.ok && reading.rules.validatorEjson === undefined) return null;
  const isOutdated = !reading.ok || reading.rules.validatorEjson !== checkedEjson;
  return (
    <section
      aria-label="Result of the check"
      data-testid="mongo-validation-result"
      className="border-border-subtle flex max-h-[55%] shrink-0 flex-col gap-2 overflow-y-auto border-t px-3 py-2"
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
      {outcome?.kind === 'done' && (
        <FailingDocuments test={outcome.test} onOpen={onOpen} onSelect={onSelect} />
      )}
    </section>
  );
}
