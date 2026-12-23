// ──────────────────────────────────────────────
// The stream tools' forms (R8 #484): a new consumer group, moving a group's last-delivered id, claiming and
// auto-claiming pending entries, and trimming. Each builds one `RedisStreamAction`; names are typed as UTF-8 text.
// ──────────────────────────────────────────────

import { useState, type FormEvent } from 'react';
import { Button, Checkbox, Dialog, Input, Select } from '@host/renderer/ui';
import {
  REDIS_STREAM_AUTOCLAIM_MAX,
  type RedisStreamAction
} from '@ext/dialect-redis/shared/redisStreams';
import { textToBase64 } from './redisEditBytes';

const STREAM_ID = /^\d{1,20}(?:-\d{1,20})?$/;
const WHOLE = /^\d{1,15}$/;

export type RedisStreamFormKind = 'groupCreate' | 'groupSetId' | 'claim' | 'autoclaim' | 'trim';

type Built = RedisStreamAction | Record<string, string>;

interface FieldSpec {
  readonly id: string;
  readonly label: string;
  readonly initial: string;
  readonly kind?: 'text' | 'checkbox' | 'strategy';
}

interface FormSpec {
  readonly title: string;
  readonly submitLabel: string;
  readonly fields: readonly FieldSpec[];
  /** The action, or the errors by field id. */
  build(values: Record<string, string>): Built;
}

function secondsToMs(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  return WHOLE.test(trimmed) ? Number(trimmed) * 1_000 : null;
}

/** The form for `kind`; `group` and `ids` come from the row or the selection it was opened from. */
export function streamFormSpec(
  kind: RedisStreamFormKind,
  context: { group?: string; ids?: readonly string[] } = {}
): FormSpec {
  const group = context.group ?? '';
  switch (kind) {
    case 'groupCreate':
      return {
        title: 'New consumer group',
        submitLabel: 'Create',
        fields: [
          { id: 'group', label: 'Group name', initial: '' },
          { id: 'id', label: 'Start at ($ for new entries only, 0 for all)', initial: '$' },
          {
            id: 'mkstream',
            label: 'Create the stream if it is missing',
            initial: '',
            kind: 'checkbox'
          }
        ],
        build: (v): Built => {
          const errors: Record<string, string> = {};
          if (v.group?.trim() === '') errors.group = 'A group needs a name.';
          const id = v.id?.trim() ?? '';
          if (id !== '$' && !STREAM_ID.test(id))
            errors.id = 'Use $, 0 or an entry id such as 1700000000000-0.';
          if (Object.keys(errors).length > 0) return errors;
          return {
            kind: 'groupCreate',
            group: textToBase64(v.group ?? ''),
            id,
            mkstream: v.mkstream === 'true'
          };
        }
      };
    case 'groupSetId':
      return {
        title: 'Move the group',
        submitLabel: 'Move',
        fields: [
          { id: 'id', label: 'Last delivered id ($ for the newest, 0 to replay all)', initial: '$' }
        ],
        build: (v): Built => {
          const id = v.id?.trim() ?? '';
          if (id !== '$' && !STREAM_ID.test(id)) return { id: 'Use $, 0 or an entry id.' };
          return { kind: 'groupSetId', group, id };
        }
      };
    case 'claim':
      return {
        title: `Claim ${context.ids?.length ?? 0} pending ${context.ids?.length === 1 ? 'entry' : 'entries'}`,
        submitLabel: 'Claim',
        fields: [
          { id: 'consumer', label: 'Give them to consumer', initial: '' },
          { id: 'idle', label: 'Only if idle at least (seconds)', initial: '0' }
        ],
        build: (v): Built => {
          const errors: Record<string, string> = {};
          if (v.consumer?.trim() === '') errors.consumer = 'Name the consumer.';
          const minIdleMs = secondsToMs(v.idle ?? '');
          if (minIdleMs === null) errors.idle = 'Whole seconds.';
          if (Object.keys(errors).length > 0 || minIdleMs === null) return errors;
          return {
            kind: 'claim',
            group,
            consumer: textToBase64(v.consumer ?? ''),
            minIdleMs,
            ids: [...(context.ids ?? [])]
          };
        }
      };
    case 'autoclaim':
      return {
        title: 'Auto-claim idle entries',
        submitLabel: 'Claim',
        fields: [
          { id: 'consumer', label: 'Give them to consumer', initial: '' },
          { id: 'idle', label: 'Idle at least (seconds)', initial: '60' },
          {
            id: 'count',
            label: `How many at most (1 to ${REDIS_STREAM_AUTOCLAIM_MAX})`,
            initial: '100'
          }
        ],
        build: (v): Built => {
          const errors: Record<string, string> = {};
          if (v.consumer?.trim() === '') errors.consumer = 'Name the consumer.';
          const minIdleMs = secondsToMs(v.idle ?? '');
          if (minIdleMs === null) errors.idle = 'Whole seconds.';
          const count = Number(v.count);
          if (!WHOLE.test(v.count ?? '') || count < 1 || count > REDIS_STREAM_AUTOCLAIM_MAX) {
            errors.count = `From 1 to ${REDIS_STREAM_AUTOCLAIM_MAX}.`;
          }
          if (Object.keys(errors).length > 0 || minIdleMs === null) return errors;
          return {
            kind: 'autoclaim',
            group,
            consumer: textToBase64(v.consumer ?? ''),
            minIdleMs,
            start: '0-0',
            count
          };
        }
      };
    case 'trim':
      return {
        title: 'Trim the stream',
        submitLabel: 'Trim',
        fields: [
          { id: 'strategy', label: 'Keep', initial: 'maxlen', kind: 'strategy' },
          {
            id: 'threshold',
            label: 'Newest entries to keep, or the oldest id to keep',
            initial: ''
          },
          { id: 'approximate', label: 'Approximate (~), faster', initial: 'true', kind: 'checkbox' }
        ],
        build: (v): Built => {
          const strategy = v.strategy === 'minid' ? 'minid' : 'maxlen';
          const threshold = v.threshold?.trim() ?? '';
          const ok =
            strategy === 'maxlen' ? /^\d{1,20}$/.test(threshold) : STREAM_ID.test(threshold);
          if (!ok) {
            return {
              threshold:
                strategy === 'maxlen'
                  ? 'A whole number of entries.'
                  : 'An entry id such as 1700000000000-0.'
            };
          }
          return { kind: 'trim', strategy, threshold, approximate: v.approximate === 'true' };
        }
      };
  }
}

const STRATEGY_OPTIONS = [
  { value: 'maxlen', label: 'The newest N entries (MAXLEN)' },
  { value: 'minid', label: 'Entries from an id on (MINID)' }
];

/** An error record never has a `kind`; every action does. */
function isAction(built: Built): built is RedisStreamAction {
  return 'kind' in built;
}

export interface RedisStreamFormDialogProps {
  readonly spec: FormSpec;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (action: RedisStreamAction) => void;
  readonly onClose: () => void;
}

export function RedisStreamFormDialog({
  spec,
  busy,
  error,
  onSubmit,
  onClose
}: RedisStreamFormDialogProps) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(spec.fields.map(f => [f.id, f.initial]))
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (id: string, value: string) => setValues(prev => ({ ...prev, [id]: value }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const built = spec.build(values);
    if (isAction(built)) {
      setErrors({});
      onSubmit(built);
      return;
    }
    setErrors(built);
  };

  return (
    <Dialog isOpen onClose={onClose} title={spec.title} size="md">
      <form data-testid="redis-stream-form" className="flex min-h-0 flex-col" onSubmit={submit}>
        <Dialog.Body>
          {spec.fields.map(field => {
            if (field.kind === 'checkbox') {
              return (
                <Checkbox
                  key={field.id}
                  label={field.label}
                  aria-label={field.label}
                  checked={values[field.id] === 'true'}
                  onChange={e => set(field.id, String(e.target.checked))}
                />
              );
            }
            if (field.kind === 'strategy') {
              return (
                <Select
                  key={field.id}
                  label={field.label}
                  size="sm"
                  value={values[field.id] ?? 'maxlen'}
                  options={STRATEGY_OPTIONS}
                  onChange={e => set(field.id, e.target.value)}
                />
              );
            }
            return (
              <Input
                key={field.id}
                id={`redis-stream-${field.id}`}
                data-testid={`redis-stream-field-${field.id}`}
                label={field.label}
                size="sm"
                className="font-mono"
                value={values[field.id] ?? ''}
                error={errors[field.id]}
                onChange={e => set(field.id, e.target.value)}
              />
            );
          })}
          {error && (
            <div data-testid="redis-stream-form-error" className="text-status-error text-xs">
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
            data-testid="redis-stream-form-submit"
          >
            {spec.submitLabel}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}
