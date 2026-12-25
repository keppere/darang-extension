import { Plus } from 'lucide-react';
import type {
  BodyOperator,
  HeaderOperator,
  HttpCheck,
  KnownCheck,
  StatusOperator
} from '@ext/http/shared/collection.types';
import { JSON_TYPES, newCheck, withKind, type CheckKind } from '@ext/http/shared/checks/checkEdits';
import {
  BODY_OPERATOR_TEXTS,
  checkSubject,
  expectsTypedCredential,
  HEADER_OPERATOR_TEXTS,
  STATUS_OPERATOR_TEXTS
} from '@ext/http/shared/checks/checkTexts';
import { MAX_CHECKS } from '@ext/http/shared/checks/prepareChecks';
import { BODY_OPERATORS, HEADER_OPERATORS, STATUS_OPERATORS } from '@ext/http/shared/replyEntries';
import { Button, Input, Select } from '@host/renderer/ui';
import { variablesTitle, type VariableHint } from '../variableMarks';
import { DatabaseMeasureFields, DatabaseQueryFields } from './DatabaseCheckFields';
import { EntryRow } from './EntryRow';

const KINDS: { value: CheckKind; label: string }[] = [
  { value: 'status', label: 'Status' },
  { value: 'time', label: 'Time' },
  { value: 'header', label: 'Header' },
  { value: 'body', label: 'JSON body' },
  { value: 'database', label: 'Database' }
];

const optionsOf = <T extends string>(operators: readonly T[], texts: Record<T, string>) =>
  operators.map(value => ({ value, label: texts[value] }));
const STATUS_OPTIONS = optionsOf<StatusOperator>(STATUS_OPERATORS, STATUS_OPERATOR_TEXTS);
const HEADER_OPTIONS = optionsOf<HeaderOperator>(HEADER_OPERATORS, HEADER_OPERATOR_TEXTS);
const BODY_OPTIONS = optionsOf<BodyOperator>(BODY_OPERATORS, BODY_OPERATOR_TEXTS);

const EXAMPLES: Partial<Record<StatusOperator | HeaderOperator | BodyOperator, string>> = {
  equals: '200',
  'one-of': '200, 201',
  'in-range': '2xx',
  matches: '^application/'
};

/** Of the kinds whose operator is not one choice from a list. */
const OPERATOR_WIDTH: Partial<Record<KnownCheck['kind'], string>> = {
  time: 'shrink-0',
  database: 'flex flex-wrap items-center gap-1'
};

interface FieldProps {
  check: KnownCheck;
  what: string;
  onChange: (check: KnownCheck) => void;
}

function Operator({ check, what, onChange }: FieldProps) {
  if (check.kind === 'time') return <span className="text-text-secondary text-xs">is below</span>;
  const common = {
    size: 'sm' as const,
    'aria-label': `What ${what} must be`,
    value: check.operator
  };
  switch (check.kind) {
    case 'status':
      return (
        <Select
          {...common}
          options={STATUS_OPTIONS}
          onChange={({ target }) => {
            const operator = STATUS_OPERATORS.find(known => known === target.value);
            if (operator) onChange({ ...check, operator });
          }}
        />
      );
    case 'header':
      return (
        <Select
          {...common}
          options={HEADER_OPTIONS}
          onChange={({ target }) => {
            const operator = HEADER_OPERATORS.find(known => known === target.value);
            if (operator) onChange({ ...check, operator });
          }}
        />
      );
    case 'body':
      return (
        <Select
          {...common}
          options={BODY_OPTIONS}
          onChange={({ target }) => {
            const operator = BODY_OPERATORS.find(known => known === target.value);
            if (!operator) return;
            const isType = JSON_TYPES.some(type => type === check.expected);
            const expected = operator === 'type' && !isType ? 'string' : check.expected;
            onChange({ ...check, operator, expected });
          }}
        />
      );
    case 'database':
      return <DatabaseMeasureFields check={check} onChange={onChange} />;
    default:
      return check satisfies never;
  }
}

function Expected({ check, what, onChange, hintOf }: FieldProps & { hintOf: VariableHint }) {
  const operator = check.kind === 'time' ? undefined : check.operator;
  if (operator === 'exists') return null;
  const label = `Expected value of ${what}`;
  if (operator === 'type') {
    return (
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label={label}
          value={check.expected}
          options={[
            ...JSON_TYPES.map(type => ({ value: type, label: type })),
            ...(JSON_TYPES.some(type => type === check.expected)
              ? []
              : [{ value: check.expected, label: check.expected || '(none)' }])
          ]}
          onChange={({ target }) => onChange({ ...check, expected: target.value })}
        />
      </div>
    );
  }
  return (
    <>
      <div className="min-w-24 flex-1">
        <Input
          size="sm"
          className="font-mono"
          aria-label={label}
          placeholder={
            (check.kind === 'status' || operator === 'matches') && operator
              ? EXAMPLES[operator]
              : 'Value'
          }
          spellCheck={false}
          autoComplete="off"
          title={variablesTitle(check.expected, hintOf)}
          value={check.expected}
          onChange={event => onChange({ ...check, expected: event.target.value })}
        />
      </div>
      {check.kind === 'time' && <span className="text-text-secondary text-xs">ms</span>}
    </>
  );
}

interface CheckRowProps {
  check: KnownCheck;
  onChange: (check: KnownCheck) => void;
  onRemove: () => void;
  hintOf: VariableHint;
}

function CheckRow({ check, onChange, onRemove, hintOf }: CheckRowProps) {
  const what = checkSubject(check);
  return (
    <EntryRow
      what={`the check of ${what}`}
      testId="http-check"
      isEnabled={check.enabled !== false}
      onToggle={isEnabled => onChange({ ...check, enabled: isEnabled ? undefined : false })}
      onRemove={onRemove}
      note={
        expectsTypedCredential(check)
          ? 'This is saved in the collection as plain text. Make it a secret of the environment, and use {{name}} here.'
          : undefined
      }
      below={check.kind === 'database' && <DatabaseQueryFields check={check} onChange={onChange} />}
    >
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label={`What to check instead of ${what}`}
          value={check.kind}
          options={KINDS}
          onChange={({ target }) => {
            const kind = KINDS.find(({ value }) => value === target.value)?.value;
            if (kind) onChange(withKind(check, kind));
          }}
        />
      </div>
      {(check.kind === 'header' || check.kind === 'body') && (
        <div className="min-w-32 flex-1">
          <Input
            size="sm"
            className="font-mono"
            aria-label={check.kind === 'header' ? 'Name of the header' : 'Path in the body'}
            placeholder={check.kind === 'header' ? 'Name' : '$.user.name'}
            spellCheck={false}
            autoComplete="off"
            value={check.kind === 'header' ? check.name : check.path}
            onChange={({ target }) =>
              onChange(
                check.kind === 'header'
                  ? { ...check, name: target.value }
                  : { ...check, path: target.value }
              )
            }
          />
        </div>
      )}
      <div className={OPERATOR_WIDTH[check.kind] ?? 'w-36 shrink-0'}>
        <Operator check={check} what={what} onChange={onChange} />
      </div>
      <Expected check={check} what={what} onChange={onChange} hintOf={hintOf} />
    </EntryRow>
  );
}

export interface ChecksSectionProps {
  checks: readonly HttpCheck[];
  onChange: (checks: HttpCheck[]) => void;
  hintOf: VariableHint;
}

/** What a reply of this request must be like. The answers are in the reply, after each send. */
export function ChecksSection({ checks, onChange, hintOf }: ChecksSectionProps) {
  const remove = (id: string) => onChange(checks.filter(check => check.id !== id));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-text-muted m-0 text-xs">
        Looked at after each send. A path is written like the filter of a JSON body, such as{' '}
        <code>$.items[0].id</code>.
      </p>
      <ul aria-label="Checks" className="m-0 flex list-none flex-col gap-1 p-0">
        {checks.map(check =>
          check.kind === 'unsupported' ? (
            <EntryRow
              key={check.id}
              what="the unknown check"
              testId="http-check"
              isEnabled
              onRemove={() => remove(check.id)}
            >
              <span className="text-text-secondary text-xs">
                This version of Darang does not know this check. It is kept, and counts as failed.
              </span>
            </EntryRow>
          ) : (
            <CheckRow
              key={check.id}
              check={check}
              onChange={next =>
                onChange(checks.map(other => (other.id === next.id ? next : other)))
              }
              onRemove={() => remove(check.id)}
              hintOf={hintOf}
            />
          )
        )}
      </ul>
      <div>
        <Button
          variant="ghost"
          size="sm"
          icon={<Plus size={13} />}
          disabled={checks.length >= MAX_CHECKS}
          onClick={() => onChange([...checks, newCheck(crypto.randomUUID())])}
        >
          Add check
        </Button>
      </div>
    </div>
  );
}
