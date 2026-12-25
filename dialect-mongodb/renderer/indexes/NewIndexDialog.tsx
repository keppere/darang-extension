import { useReducer } from 'react';
import { Plus, X } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, Checkbox, Dialog, Input, Select } from '@host/renderer/ui';
import {
  indexFormReducer,
  readIndexForm,
  startIndexForm,
  type IndexFormFlags,
  type IndexFormStart,
  type IndexFormTexts
} from '@ext/dialect-mongodb/shared/indexForm';
import {
  defaultIndexName,
  type IndexKeyKind,
  type MongoCreateIndexResult
} from '@ext/dialect-mongodb/shared/indexOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { useSubmit } from '../useSubmit';

const KEY_KINDS: { value: IndexKeyKind; label: string }[] = [
  { value: 'asc', label: 'Ascending' },
  { value: 'desc', label: 'Descending' },
  { value: 'text', label: 'Text' },
  { value: '2dsphere', label: '2dsphere' },
  { value: '2d', label: '2d' },
  { value: 'hashed', label: 'Hashed' }
];

const FLAGS: { flag: keyof IndexFormFlags; label: string }[] = [
  { flag: 'isUnique', label: 'Unique: no two documents have the same value' },
  { flag: 'isSparse', label: 'Sparse: leaves out documents without the field' },
  { flag: 'isHidden', label: 'Hidden: kept up to date, but no query uses it' }
];

export function NewIndexDialog({
  target: { connectionId, database, collection },
  start,
  onClose,
  onCreated
}: {
  readonly target: MongoCollectionRef;
  /** What the form is filled in with; blank without it. */
  readonly start?: IndexFormStart;
  readonly onClose: () => void;
  readonly onCreated: (result: MongoCreateIndexResult) => void;
}) {
  const [form, dispatch] = useReducer(indexFormReducer, start, startIndexForm);
  const { isRunning, error, hasTried, submit, cancel } = useSubmit(onClose);
  const result = readIndexForm(form);
  const problems = hasTried && !result.ok ? result.problems : {};
  const defaultName = defaultIndexName(form.keys.filter(({ field }) => field.trim() !== ''));

  const create = async () => {
    if (result.ok && result.request.expireAfterSeconds === 0) {
      const isConfirmed = await hostDialogs.confirm({
        title: 'Delete Documents by Their Date',
        message:
          `With 0 seconds, MongoDB deletes every document of "${database}.${collection}" as soon as the date in the field has passed. ` +
          'Those with a date in the past are deleted within about a minute, and cannot be brought back.',
        confirmText: 'Create Index',
        isDangerous: true
      });
      if (!isConfirmed) return;
    }
    submit(
      result.ok &&
        (async signal => {
          const request = { database, collection, ...result.request };
          return callMongo(connectionId, 'mongo.createIndex', request, { signal });
        }),
      onCreated
    );
  };
  const textProps = (field: keyof IndexFormTexts) => ({
    size: 'sm' as const,
    value: form[field],
    error: problems[field],
    spellCheck: false,
    'data-testid': `mongo-index-${field}`,
    onChange: ({ target: { value } }: { target: { value: string } }) =>
      dispatch({ type: 'setText', field, text: value })
  });

  return (
    <Dialog
      isOpen
      size="lg"
      title={`New Index on ${collection}`}
      closeOnOverlayClick={false}
      onClose={cancel}
    >
      <Dialog.Body>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="text-text-secondary mb-1 p-0 text-xs">Keys, in this order</legend>
          {form.keys.map(({ id, field, kind }, at) => (
            <div key={id} className="flex items-start gap-2" data-testid="mongo-index-key">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  autoFocus={at === 0}
                  aria-label={`Field ${at + 1}`}
                  placeholder="customer.city"
                  spellCheck={false}
                  className="font-mono!"
                  value={field}
                  onChange={event => dispatch({ type: 'setField', id, field: event.target.value })}
                />
              </div>
              <div className="w-36 shrink-0">
                <Select
                  size="sm"
                  aria-label={`Type of key ${at + 1}`}
                  options={KEY_KINDS}
                  value={kind}
                  onChange={event => {
                    const chosen = KEY_KINDS.find(({ value }) => value === event.target.value);
                    if (chosen) dispatch({ type: 'setKind', id, kind: chosen.value });
                  }}
                />
              </div>
              <Button
                variant="icon"
                size="sm"
                aria-label={`Remove key ${at + 1}`}
                disabled={form.keys.length === 1}
                onClick={() => dispatch({ type: 'removeKey', id })}
              >
                <X size={13} />
              </Button>
            </div>
          ))}
          {problems.keys && (
            <p role="alert" className="text-error m-0 text-xs">
              {problems.keys}
            </p>
          )}
          <div>
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-index-add-key"
              onClick={() => dispatch({ type: 'addKey' })}
            >
              <Plus size={13} aria-hidden="true" />
              Add key
            </Button>
          </div>
        </fieldset>
        <Input {...textProps('name')} label="Name" placeholder={defaultName || 'From the keys'} />
        <div className="flex flex-col gap-1.5">
          {FLAGS.map(({ flag, label }) => (
            <Checkbox
              key={flag}
              label={label}
              checked={form[flag]}
              onChange={event => dispatch({ type: 'setFlag', flag, isOn: event.target.checked })}
            />
          ))}
        </div>
        <Input
          {...textProps('expireAfter')}
          label="Delete documents this many seconds after the date in the field"
          placeholder="Never"
          inputMode="numeric"
        />
        <Input
          {...textProps('partialFilter')}
          multiline
          rows={2}
          label="Only index documents that match"
          placeholder='{ status: "open" }'
          className="font-mono!"
        />
        <Input
          {...textProps('collation')}
          label="Collation"
          placeholder='{ locale: "en", strength: 2 }'
          className="font-mono!"
        />
        {error && (
          <p role="alert" data-testid="mongo-index-error" className="text-error m-0 text-xs">
            {error}
          </p>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" size="sm" onClick={cancel}>
          {isRunning ? 'Stop' : 'Cancel'}
        </Button>
        <Button
          variant="primary"
          size="sm"
          data-testid="mongo-index-create"
          loading={isRunning}
          onClick={() => void create()}
        >
          Create Index
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
