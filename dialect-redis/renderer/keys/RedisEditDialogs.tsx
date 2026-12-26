// ──────────────────────────────────────────────
// The key browser's edit forms (R4): one dialog shape for every entry edit (a field and its value, a list element, a
// member and its score…) and the new-key dialog. Byte fields can be typed as UTF-8 text or as hex, and open in hex
// when the loaded bytes are not UTF-8, so saving an untouched binary field writes back the same bytes.
// ──────────────────────────────────────────────

import { useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  isRedisScore,
  REDIS_NEW_KEY_TYPES,
  type RedisNewKeyType,
  type RedisNewKeyValue
} from '@ext/dialect-redis/shared/redisEdits';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import {
  bytesToInput,
  inputModeFor,
  inputToBase64,
  ttlSecondsToMs,
  type RedisBytesInputMode
} from './redisEditBytes';

const MODE_OPTIONS = [
  { value: 'text' as const, label: 'Text' },
  { value: 'hex' as const, label: 'Hex' }
];

const OUTDATED_ERROR =
  'This key changed since it was loaded, so nothing was saved. Copy what you still need, then close this to see the new value.';
const TTL_ERROR = 'Whole seconds, from 1 up to 100 years; empty for none.';

/** Ctrl+Enter (or ⌘ Enter) saves from any field: in a text area, Enter alone is a new line. */
function submitOnCtrlEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  event.currentTarget.requestSubmit();
}

interface BytesInput {
  readonly text: string;
  readonly mode: RedisBytesInputMode;
}

function bytesInput(initial: RedisBytes | undefined): BytesInput {
  const mode = inputModeFor(initial);
  return { text: bytesToInput(initial, mode), mode };
}

interface BytesFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: BytesInput;
  readonly onChange: (next: BytesInput) => void;
  readonly multiline?: boolean;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly error?: string;
}

function BytesField({
  id,
  label,
  value,
  onChange,
  multiline,
  disabled,
  autoFocus,
  error
}: BytesFieldProps) {
  const switchMode = (mode: RedisBytesInputMode) => {
    if (mode === value.mode) return;
    // Convert what was typed so far, when it converts; otherwise start the other mode empty.
    const bytes = inputToBase64(value.text, value.mode);
    const asBytes: RedisBytes | undefined =
      bytes === null ? undefined : { bytes, display: value.text, isUtf8: value.mode === 'text' };
    onChange({ mode, text: asBytes ? bytesToInput(asBytes, mode) : '' });
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-text-secondary text-xs font-medium">
          {label}
        </label>
        {!disabled && (
          <SegmentedControl
            size="sm"
            ariaLabel={`${label} format`}
            value={value.mode}
            onChange={switchMode}
            options={MODE_OPTIONS}
          />
        )}
      </div>
      <Input
        id={id}
        data-testid={`redis-edit-${id}`}
        size="sm"
        className="font-mono"
        multiline={multiline}
        rows={multiline ? 8 : undefined}
        value={value.text}
        disabled={disabled}
        autoFocus={autoFocus}
        error={error}
        spellCheck={false}
        onChange={e => onChange({ ...value, text: e.target.value })}
      />
    </div>
  );
}

/** One input of an entry form. */
export type RedisEditField =
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'bytes';
      readonly initial?: RedisBytes;
      readonly multiline?: boolean;
      readonly readOnly?: boolean;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'score';
      readonly initial?: string;
    }
  | {
      readonly id: string;
      readonly label: string;
      /** Whole seconds until a key expires, or empty for never. */
      readonly kind: 'ttl';
      readonly initial: string;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'choice';
      readonly initial: string;
      readonly options: readonly { value: string; label: string }[];
    };

/** What a submitted form holds: base64 bytes, a TTL in ms (or empty), the trimmed text of a score, a choice. */
export type RedisEditValues = Readonly<Record<string, string>>;

export interface RedisEntryDialogProps {
  readonly title: string;
  readonly fields: readonly RedisEditField[];
  readonly submitLabel?: string;
  /** The key changed since the form opened: what was typed stays to be copied, but can't be saved. */
  readonly isOutdated?: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (values: RedisEditValues) => void;
  readonly onClose: () => void;
}

export function RedisEntryDialog({
  title,
  fields,
  submitLabel = 'Save',
  isOutdated = false,
  busy,
  error,
  onSubmit,
  onClose
}: RedisEntryDialogProps) {
  const [inputs, setInputs] = useState<Record<string, BytesInput | string>>(() =>
    Object.fromEntries(
      fields.map(field => [
        field.id,
        field.kind === 'bytes' ? bytesInput(field.initial) : (field.initial ?? '')
      ])
    )
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const firstEditable = fields.find(
    field => field.kind !== 'choice' && !(field.kind === 'bytes' && field.readOnly)
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isOutdated || busy) return;
    const values: Record<string, string> = {};
    const errors: Record<string, string> = {};
    for (const field of fields) {
      const input = inputs[field.id];
      if (field.kind === 'bytes') {
        const bytesValue = input as BytesInput;
        const bytes = inputToBase64(bytesValue.text, bytesValue.mode);
        if (bytes === null) errors[field.id] = 'Hex must be pairs of hex digits.';
        else values[field.id] = bytes;
      } else if (field.kind === 'score') {
        const score = (input as string).trim();
        if (!isRedisScore(score)) errors[field.id] = 'A score is a number, +inf or -inf.';
        else values[field.id] = score;
      } else if (field.kind === 'ttl') {
        const seconds = (input as string).trim();
        const ms = seconds === '' ? '' : ttlSecondsToMs(seconds);
        if (ms === null) errors[field.id] = TTL_ERROR;
        else values[field.id] = ms;
      } else {
        values[field.id] = input as string;
      }
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length === 0) onSubmit(values);
  };

  return (
    <Dialog isOpen onClose={onClose} title={title} size="lg">
      <form
        data-testid="redis-edit-dialog"
        className="flex min-h-0 flex-col"
        onSubmit={submit}
        onKeyDown={submitOnCtrlEnter}
      >
        <Dialog.Body>
          {fields.map(field => {
            const input = inputs[field.id];
            if (field.kind === 'bytes') {
              return (
                <BytesField
                  key={field.id}
                  id={field.id}
                  label={field.label}
                  value={input as BytesInput}
                  multiline={field.multiline}
                  disabled={field.readOnly}
                  autoFocus={field === firstEditable}
                  error={fieldErrors[field.id]}
                  onChange={next => setInputs(prev => ({ ...prev, [field.id]: next }))}
                />
              );
            }
            if (field.kind === 'score' || field.kind === 'ttl') {
              return (
                <Input
                  key={field.id}
                  id={field.id}
                  data-testid={`redis-edit-${field.id}`}
                  label={field.label}
                  size="sm"
                  className="font-mono"
                  value={input as string}
                  autoFocus={field === firstEditable}
                  error={fieldErrors[field.id]}
                  onChange={e => setInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
                />
              );
            }
            return (
              <Select
                key={field.id}
                label={field.label}
                size="sm"
                value={input as string}
                options={[...field.options]}
                onChange={e => setInputs(prev => ({ ...prev, [field.id]: e.target.value }))}
              />
            );
          })}
          {(isOutdated || error) && (
            <div data-testid="redis-edit-error" className="text-status-error text-xs">
              {isOutdated ? OUTDATED_ERROR : error}
            </div>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            {isOutdated ? 'Close' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={busy}
            disabled={isOutdated}
            data-testid="redis-edit-save"
          >
            {submitLabel}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}

const TYPE_LABELS: Readonly<Record<RedisNewKeyType, string>> = {
  string: 'String',
  hash: 'Hash',
  list: 'List',
  set: 'Set',
  zset: 'Sorted set',
  stream: 'Stream'
};

/** The first value's inputs of each new key type: `first` is a value, field or member, `second` a value or score. */
const NEW_KEY_INPUTS: Readonly<
  Record<RedisNewKeyType, { first: string; second?: { label: string; kind: 'bytes' | 'score' } }>
> = {
  string: { first: 'Value' },
  hash: { first: 'Field', second: { label: 'Value', kind: 'bytes' } },
  list: { first: 'First element' },
  set: { first: 'First member' },
  zset: { first: 'First member', second: { label: 'Score', kind: 'score' } },
  stream: { first: 'Field', second: { label: 'Value', kind: 'bytes' } }
};

export function buildNewKeyValue(
  type: RedisNewKeyType,
  first: string,
  second: string
): RedisNewKeyValue {
  switch (type) {
    case 'string':
      return { type, value: first };
    case 'hash':
      return { type, field: first, value: second };
    case 'list':
      return { type, values: [first] };
    case 'set':
      return { type, members: [first] };
    case 'zset':
      return { type, member: first, score: second };
    case 'stream':
      return { type, fields: [{ field: first, value: second }] };
  }
}

export interface RedisNewKeyDialogProps {
  readonly busy: boolean;
  readonly error: string | null;
  readonly initialName?: string;
  readonly onSubmit: (key: string, value: RedisNewKeyValue, ttlMs?: string) => void;
  readonly onClose: () => void;
}

export function RedisNewKeyDialog({
  busy,
  error,
  initialName = '',
  onSubmit,
  onClose
}: RedisNewKeyDialogProps) {
  const [name, setName] = useState<BytesInput>({ text: initialName, mode: 'text' });
  const [type, setType] = useState<RedisNewKeyType>('string');
  const [first, setFirst] = useState<BytesInput>({ text: '', mode: 'text' });
  const [secondBytes, setSecondBytes] = useState<BytesInput>({ text: '', mode: 'text' });
  const [score, setScore] = useState('0');
  const [ttl, setTtl] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const inputs = NEW_KEY_INPUTS[type];
  const typeOptions = useMemo(
    () => REDIS_NEW_KEY_TYPES.map(value => ({ value, label: TYPE_LABELS[value] })),
    []
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    const key = inputToBase64(name.text, name.mode);
    if (key === null) next.name = 'Hex must be pairs of hex digits.';
    else if (key === '') next.name = 'A key needs a name.';
    const firstBytes = inputToBase64(first.text, first.mode);
    if (firstBytes === null) next.first = 'Hex must be pairs of hex digits.';
    let second = '';
    if (inputs.second?.kind === 'score') {
      if (!isRedisScore(score.trim())) next.second = 'A score is a number, +inf or -inf.';
      second = score.trim();
    } else if (inputs.second) {
      const bytes = inputToBase64(secondBytes.text, secondBytes.mode);
      if (bytes === null) next.second = 'Hex must be pairs of hex digits.';
      second = bytes ?? '';
    }
    const ttlMs = ttl.trim() === '' ? undefined : ttlSecondsToMs(ttl);
    if (ttlMs === null) next.ttl = TTL_ERROR;
    setErrors(next);
    if (Object.keys(next).length > 0 || key === null || firstBytes === null || ttlMs === null) {
      return;
    }
    onSubmit(key, buildNewKeyValue(type, firstBytes, second), ttlMs);
  };

  return (
    <Dialog isOpen onClose={onClose} title="New key" size="lg">
      <form
        data-testid="redis-new-key-dialog"
        className="flex min-h-0 flex-col"
        onSubmit={submit}
        onKeyDown={submitOnCtrlEnter}
      >
        <Dialog.Body>
          <BytesField
            id="new-key-name"
            label="Key name"
            value={name}
            autoFocus
            onChange={setName}
            error={errors.name}
          />
          <Select
            label="Type"
            size="sm"
            value={type}
            options={typeOptions}
            onChange={e => setType(e.target.value as RedisNewKeyType)}
          />
          <BytesField
            id="new-key-first"
            label={inputs.first}
            value={first}
            multiline={type === 'string'}
            onChange={setFirst}
            error={errors.first}
          />
          {inputs.second?.kind === 'bytes' && (
            <BytesField
              id="new-key-second"
              label={inputs.second.label}
              value={secondBytes}
              onChange={setSecondBytes}
              error={errors.second}
            />
          )}
          {inputs.second?.kind === 'score' && (
            <Input
              id="new-key-score"
              data-testid="redis-edit-new-key-score"
              label="Score"
              size="sm"
              className="font-mono"
              value={score}
              error={errors.second}
              onChange={e => setScore(e.target.value)}
            />
          )}
          <Input
            id="new-key-ttl"
            data-testid="redis-edit-new-key-ttl"
            label="TTL in seconds (optional)"
            size="sm"
            className="font-mono"
            value={ttl}
            error={errors.ttl}
            onChange={e => setTtl(e.target.value)}
          />
          {error && (
            <div data-testid="redis-edit-error" className="text-status-error text-xs">
              {error}
            </div>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={busy}
            data-testid="redis-new-key-create"
          >
            Create
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}
