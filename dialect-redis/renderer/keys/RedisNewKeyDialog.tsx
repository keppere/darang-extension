// ──────────────────────────────────────────────
// The new-key dialog. A name and a value can be typed as text or as hex.
// ──────────────────────────────────────────────

import { useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  isRedisScore,
  REDIS_NEW_KEY_TYPES,
  type RedisNewKeyType,
  type RedisNewKeyValue
} from '@ext/dialect-redis/shared/redisEdits';
import { inputInOtherMode, inputToBase64, type RedisBytesInputMode } from './redisEditBytes';
import { parseExpiry } from './redisExpiry';

const MODE_OPTIONS = [
  { value: 'text' as const, label: 'Text' },
  { value: 'hex' as const, label: 'Hex' }
];

const TTL_ERROR = 'Write the time as 30m, 2h or 1d 12h.';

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

interface BytesFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: BytesInput;
  readonly onChange: (next: BytesInput) => void;
  readonly multiline?: boolean;
  readonly autoFocus?: boolean;
  readonly error?: string;
}

function BytesField({ id, label, value, onChange, multiline, autoFocus, error }: BytesFieldProps) {
  const switchMode = (mode: RedisBytesInputMode) => {
    if (mode !== value.mode) onChange({ mode, text: inputInOtherMode(value.text, value.mode) });
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-text-secondary text-xs font-medium">
          {label}
        </label>

        <SegmentedControl
          size="sm"
          ariaLabel={`${label} format`}
          value={value.mode}
          onChange={switchMode}
          options={MODE_OPTIONS}
        />
      </div>
      <Input
        id={id}
        data-testid={`redis-edit-${id}`}
        size="sm"
        className="font-mono"
        multiline={multiline}
        rows={multiline ? 8 : undefined}
        value={value.text}
        autoFocus={autoFocus}
        error={error}
        spellCheck={false}
        onChange={e => onChange({ ...value, text: e.target.value })}
      />
    </div>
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

type FieldErrors = Partial<Record<'name' | 'first' | 'second' | 'ttl', string>>;

export interface RedisNewKeyDialogProps {
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (key: string, value: RedisNewKeyValue, ttlMs?: string) => void;
  readonly onClose: () => void;
}

export function RedisNewKeyDialog({ busy, error, onSubmit, onClose }: RedisNewKeyDialogProps) {
  const [name, setName] = useState<BytesInput>({ text: '', mode: 'text' });
  const [type, setType] = useState<RedisNewKeyType>('string');
  const [first, setFirst] = useState<BytesInput>({ text: '', mode: 'text' });
  const [secondBytes, setSecondBytes] = useState<BytesInput>({ text: '', mode: 'text' });
  const [score, setScore] = useState('0');
  const [ttl, setTtl] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const inputs = NEW_KEY_INPUTS[type];
  const typeOptions = useMemo(
    () => REDIS_NEW_KEY_TYPES.map(value => ({ value, label: TYPE_LABELS[value] })),
    []
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const next: FieldErrors = {};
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
    const ttlMs = parseExpiry(ttl);
    if (ttlMs === undefined) next.ttl = TTL_ERROR;
    setErrors(next);
    if (
      Object.keys(next).length > 0 ||
      key === null ||
      firstBytes === null ||
      ttlMs === undefined
    ) {
      return;
    }
    onSubmit(key, buildNewKeyValue(type, firstBytes, second), ttlMs ?? undefined);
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
            onChange={e => {
              setType(e.target.value as RedisNewKeyType);
              // They are about the inputs of the type before.
              setErrors(shown => ({ name: shown.name, ttl: shown.ttl }));
            }}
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
            label="Expires in (optional)"
            placeholder="30m, 2h or 1d 12h"
            size="sm"
            className="font-mono"
            value={ttl}
            error={errors.ttl}
            onChange={e => setTtl(e.target.value)}
          />
          {error && (
            <div role="alert" data-testid="redis-edit-error" className="text-status-error text-xs">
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
