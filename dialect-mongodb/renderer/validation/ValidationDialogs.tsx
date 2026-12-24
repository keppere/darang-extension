import { useState } from 'react';
import { Button, Dialog, LogoLoader, Toggle } from '@host/renderer/ui';
import { draftValidator } from '@ext/dialect-mongodb/shared/jsonSchemaDraft';
import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import { sourceText } from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import type {
  MongoSetValidatorResult,
  MongoValidationRules
} from '@ext/dialect-mongodb/shared/validationOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { useSubmit } from '../useSubmit';
import { CheckSummary } from './CheckResult';
import { useRulesCheck } from './useRulesCheck';
import { rulesText, type ValidationDraft } from './validationState';
import { ACTION_LABELS, failingText, LEVEL_LABELS, settingsText } from './validationText';

/** Asks before rules are saved, once it is known how many documents break them. */
export function SaveRulesDialog({
  target,
  loaded,
  rules,
  onSaved,
  onClose
}: {
  readonly target: MongoCollectionRef;
  readonly loaded: MongoValidationRules;
  readonly rules: MongoValidationRules;
  readonly onSaved: (result: MongoSetValidatorResult) => void;
  readonly onClose: () => void;
}) {
  const { connectionId, database, collection } = target;
  const { validatorEjson, level, action } = rules;
  const check = useRulesCheck(target, level === 'off' ? undefined : validatorEjson);
  const { isRunning, error, submit, cancel } = useSubmit(onClose);
  const { outcome } = check;
  const isBroken = outcome?.kind === 'done' && outcome.test.failing > 0;

  const save = () =>
    submit(
      signal =>
        callMongo(
          connectionId,
          'mongo.setValidator',
          { database, collection, loaded, rules },
          { signal }
        ),
      onSaved
    );

  return (
    <Dialog
      isOpen
      size="md"
      title={validatorEjson === undefined ? 'Remove Validation Rules' : 'Save Validation Rules'}
      closeOnOverlayClick={false}
      onClose={cancel}
    >
      <div data-testid="mongo-validation-save-dialog" className="contents">
        <Dialog.Body>
          <p className="text-text-primary m-0 text-sm">
            {validatorEjson === undefined
              ? `"${database}.${collection}" will have no rules, and take any document.`
              : `These rules will apply to "${database}.${collection}". ${settingsText(level, action)}`}
          </p>
          {check.isRunning && (
            <div className="text-text-secondary flex items-center gap-2 text-xs" role="status">
              <LogoLoader size="sm" />
              Checking the documents that are there…
              <Button
                variant="secondary"
                size="sm"
                data-testid="mongo-validation-skip"
                onClick={check.stop}
              >
                Skip
              </Button>
            </div>
          )}
          {outcome && <CheckSummary outcome={outcome} />}
          {isBroken && (
            <p
              data-testid="mongo-validation-consequence"
              className="bg-warning-subtle text-text-primary m-0 rounded-md p-2 text-xs"
            >
              {failingText(rules)}
            </p>
          )}
          {error && (
            <p
              role="alert"
              data-testid="mongo-validation-save-error"
              className="text-error m-0 text-xs break-words"
            >
              {error}
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={cancel}>
            {isRunning ? 'Stop' : 'Cancel'}
          </Button>
          <Button
            variant={validatorEjson === undefined ? 'danger' : 'primary'}
            size="sm"
            data-testid="mongo-validation-confirm"
            disabled={check.isRunning}
            loading={isRunning}
            onClick={save}
          >
            {confirmLabel(validatorEjson === undefined, isBroken)}
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

function confirmLabel(isRemoval: boolean, isBroken: boolean): string {
  if (isRemoval) return 'Remove';
  return isBroken ? 'Save Anyway' : 'Save';
}

/** Rules drafted from the fields that were read. */
export function DraftDialog({
  analysis,
  hasText,
  onDraft,
  onClose
}: {
  readonly analysis: MongoSchemaAnalysis;
  /** There is something the draft takes the place of. */
  readonly hasText: boolean;
  readonly onDraft: (text: string) => void;
  readonly onClose: () => void;
}) {
  const [listsValues, setListsValues] = useState(false);
  const { schema, choices = [] } = analysis;
  const start = () =>
    onDraft(prettyShellText(draftValidator(schema, listsValues ? { choices } : {})));
  return (
    <Dialog isOpen size="md" title="Start from the Schema" onClose={onClose}>
      <div data-testid="mongo-validation-draft-dialog" className="contents">
        <Dialog.Body>
          <p className="text-text-primary m-0 text-sm">
            Writes rules that every document read for the Schema tab meets: the types that were
            seen, and as required the fields that every one of them has.
          </p>
          <p className="text-text-secondary m-0 text-xs">
            {sourceText(analysis)}. Others can still break the rules; &quot;Check documents&quot;
            finds them.
          </p>
          <Toggle
            label="Limit fields with a few different texts to those texts (enum)"
            data-testid="mongo-validation-enums"
            checked={listsValues}
            disabled={choices.length === 0}
            onChange={event => setListsValues(event.target.checked)}
          />
          {choices.length > 0 ? (
            <p className="text-text-secondary m-0 text-xs break-words">
              Found: {choices.map(({ path }) => path).join(', ')}
            </p>
          ) : (
            <p className="text-text-secondary m-0 text-xs">No such field was found.</p>
          )}
          {hasText && (
            <p className="bg-warning-subtle text-text-primary m-0 rounded-md p-2 text-xs">
              This takes the place of the rules in the editor. Nothing is saved yet.
            </p>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-validation-draft-start"
            onClick={start}
          >
            Write Rules
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

/** Someone else changed the rules since they were loaded. Nothing is written over theirs unseen. */
export function CompareRulesDialog({
  draft,
  current,
  onTakeTheirs,
  onKeepMine,
  onClose
}: {
  readonly draft: ValidationDraft;
  readonly current: MongoValidationRules;
  readonly onTakeTheirs: () => void;
  readonly onKeepMine: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog isOpen size="xl" title="The Rules Changed on the Server" onClose={onClose}>
      <div data-testid="mongo-validation-compare" className="contents">
        <Dialog.Body>
          <p className="text-text-secondary m-0 text-xs">
            Someone else changed them since you loaded them, so yours were not saved.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Version
              testId="mongo-validation-theirs"
              title="On the server now"
              text={rulesText(current)}
              level={current.level}
              action={current.action}
            />
            <Version testId="mongo-validation-mine" title="Yours" {...draft} />
          </div>
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="danger"
            size="sm"
            data-testid="mongo-validation-take-theirs"
            onClick={onTakeTheirs}
          >
            Load Theirs and Drop Mine
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-validation-keep-mine"
            onClick={onKeepMine}
          >
            Keep Editing Mine
          </Button>
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

function Version({
  testId,
  title,
  text,
  level,
  action
}: Pick<ValidationDraft, 'text' | 'level' | 'action'> & {
  readonly testId: string;
  readonly title: string;
}) {
  return (
    <section data-testid={testId} className="flex min-w-0 flex-col gap-1">
      <h3 className="text-text-primary m-0 text-xs font-semibold">{title}</h3>
      <p className="text-text-secondary m-0 text-xs">
        {LEVEL_LABELS[level]}, {ACTION_LABELS[action].toLowerCase()}
      </p>
      <pre className="border-border-subtle bg-bg-base text-text-primary m-0 max-h-96 min-h-24 overflow-auto rounded-md border p-2 font-mono text-xs select-text">
        {text.trim() === '' ? 'No rules' : text}
      </pre>
    </section>
  );
}
