import type { Dispatch } from 'react';
import { Plus, X } from 'lucide-react';
import { Button, Checkbox, Input, Select } from '@host/renderer/ui';
import type {
  IndexForm,
  IndexFormAction,
  IndexFormFlags,
  IndexFormProblems,
  IndexFormTexts
} from '@ext/dialect-mongodb/shared/indexForm';
import { defaultIndexName, type IndexKeyKind } from '@ext/dialect-mongodb/shared/indexOps';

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

/** What a new index is on and what it does, as a form. */
export function IndexFormFields({
  form,
  problems,
  isDisabled = false,
  dispatch
}: {
  readonly form: IndexForm;
  readonly problems: IndexFormProblems;
  readonly isDisabled?: boolean;
  readonly dispatch: Dispatch<IndexFormAction>;
}) {
  const defaultName = defaultIndexName(form.keys.filter(({ field }) => field.trim() !== ''));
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
    <fieldset disabled={isDisabled} className="m-0 flex flex-col gap-3 border-0 p-0">
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="text-text-secondary mb-1 p-0 text-xs">Keys, in this order</legend>
        {form.keys.map(({ id, field, kind }, at) => (
          <div key={id} className="flex items-start gap-2" data-testid="mongo-index-key">
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                autoFocus={at === form.keys.length - 1 && field === ''}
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
    </fieldset>
  );
}
