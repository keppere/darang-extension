import { useId, useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { HttpField } from '@ext/http/shared/collection.types';
import { credentialStart, type Stretch } from '@ext/http/shared/headers';
import { hasLiteralText } from '@ext/http/shared/variables';
import { Button, Checkbox, Input, SuggestInput } from '@host/renderer/ui';
import { VariableInput } from './VariableInput';
import { variablesTitle, type VariableHint } from './variableMarks';

export interface FieldTableProps {
  /** What one row is, such as "Header". */
  label: string;
  fields: readonly HttpField[];
  onChange: (fields: HttpField[]) => void;
  hintOf: VariableHint;
  problems?: ReadonlyMap<string | undefined, string>;
  /** Whether what is typed out in a value is hidden. */
  isHidden?: (field: HttpField) => boolean;
  /** What a variable replaces in a value with the cursor at a place. Otherwise it is what is hidden, or nothing. */
  replacedIn?: (field: HttpField, cursor: number) => Stretch | undefined;
  /** Shown under a row. */
  noteOf?: (field: HttpField) => ReactNode;
  hasDescriptions?: boolean;
  nameSuggestions?: readonly string[];
  /** The usual values under a name. */
  valueSuggestionsOf?: (name: string) => readonly string[];
  /** Whether a secret would be refused in a value. */
  refusesSecrets?: (field: HttpField) => boolean;
  /** The values are those of variables: one cannot be made of itself. */
  definesVariables?: boolean;
}

const GRID = 'grid items-center gap-1';

/** Names with values that are sent in this order, such as headers. A row can be turned off without losing it. */
export function FieldTable({
  label,
  fields,
  onChange,
  hintOf,
  problems,
  isHidden,
  replacedIn,
  noteOf,
  hasDescriptions = true,
  nameSuggestions,
  valueSuggestionsOf,
  refusesSecrets,
  definesVariables = false
}: FieldTableProps) {
  const [addedId, setAddedId] = useState<string>();
  const change = (id: string, patch: Partial<HttpField>) =>
    onChange(fields.map(field => (field.id === id ? { ...field, ...patch } : field)));
  const add = () => {
    const id = crypto.randomUUID();
    setAddedId(id);
    onChange([...fields, { id, name: '', value: '' }]);
  };
  const columns = hasDescriptions
    ? 'grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.5fr)_1.75rem] @lg:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)_1.75rem]'
    : 'grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.5fr)_1.75rem]';
  const tableId = useId();
  return (
    <div className="flex flex-col gap-1" role="group" aria-label={`${label}s`}>
      {fields.map((field, index) => {
        const problem = problems?.get(field.id);
        const isMasked = isHidden?.(field) === true && hasLiteralText(field.value);
        const what = field.name.trim() || `${label} ${index + 1}`;
        const nameBox = {
          size: 'sm' as const,
          className: 'font-mono',
          'aria-label': `${label} name`,
          placeholder: 'Name',
          spellCheck: false,
          autoComplete: 'off',
          autoFocus: field.id === addedId,
          value: field.name
        };
        return (
          <div key={field.id} className="flex flex-col gap-0.5">
            <div
              className={`group/row ${GRID} ${columns} ${field.enabled === false ? 'opacity-60' : ''}`}
            >
              <Checkbox
                aria-label={`Send ${what}`}
                checked={field.enabled !== false}
                onChange={event =>
                  change(field.id, { enabled: event.target.checked ? undefined : false })
                }
              />
              {nameSuggestions ? (
                <SuggestInput
                  {...nameBox}
                  suggestions={nameSuggestions}
                  onValueChange={name => change(field.id, { name })}
                />
              ) : (
                <Input
                  {...nameBox}
                  onChange={event => change(field.id, { name: event.target.value })}
                />
              )}
              <VariableInput
                size="sm"
                isInRow
                suggestions={valueSuggestionsOf?.(field.name)}
                refusesSecrets={refusesSecrets?.(field)}
                ownName={definesVariables ? field.name : undefined}
                className={`font-mono ${problem ? 'border-error' : ''}`}
                aria-label={`Value of ${what}`}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? `${tableId}-${field.id}` : undefined}
                placeholder="Value"
                spellCheck={false}
                autoComplete="off"
                type={isMasked ? 'password' : 'text'}
                replacedAt={cursor =>
                  replacedIn?.(field, cursor) ??
                  (isMasked
                    ? { start: credentialStart(field), end: field.value.length }
                    : undefined)
                }
                title={variablesTitle(field.value, hintOf)}
                value={field.value}
                onText={value => change(field.id, { value })}
              />
              {hasDescriptions && (
                <div className="hidden @lg:block">
                  <Input
                    size="sm"
                    aria-label={`Description of ${what}`}
                    placeholder="Description"
                    value={field.description ?? ''}
                    onChange={event =>
                      change(field.id, { description: event.target.value || undefined })
                    }
                  />
                </div>
              )}
              <Button
                variant="icon"
                size="sm"
                title="Remove"
                aria-label={`Remove ${what}`}
                onClick={() => onChange(fields.filter(({ id }) => id !== field.id))}
              >
                <Trash2 size={13} />
              </Button>
            </div>
            {problem && (
              <p id={`${tableId}-${field.id}`} className="text-error pl-7 text-xs">
                {problem}
              </p>
            )}
            {noteOf?.(field)}
          </div>
        );
      })}
      <div>
        <Button variant="ghost" size="sm" icon={<Plus size={13} />} onClick={add}>
          Add {label.toLowerCase()}
        </Button>
      </div>
    </div>
  );
}
