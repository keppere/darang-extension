// ──────────────────────────────────────────────
// Which form each entry action opens, and which value edits a submitted form becomes (R4, D6's edit column). Pure, so
// each mapping is unit-tested; RedisValueViewer only shows the forms and runs the edits in order.
// ──────────────────────────────────────────────

import type { RedisValueEdit } from '@ext/dialect-redis/shared/redisEdits';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisEditField, RedisEditValues } from './RedisEditDialogs';

/** One loaded entry of a collection, with the exact bytes an edit addresses and compares. */
export type RedisValueEntry =
  | { readonly type: 'hash'; readonly field: RedisBytes; readonly value: RedisBytes }
  | { readonly type: 'list'; readonly index: string; readonly value: RedisBytes }
  | { readonly type: 'set'; readonly member: RedisBytes }
  | { readonly type: 'zset'; readonly member: RedisBytes; readonly score: string }
  | { readonly type: 'stream'; readonly id: string };

export type RedisCollectionType = RedisValueEntry['type'];

export interface RedisEntryForm {
  readonly title: string;
  readonly submitLabel: string;
  readonly fields: readonly RedisEditField[];
}

/** The edit form for an entry; null when its type has nothing to edit in place (a set member, a stream entry). */
export function editFormFor(entry: RedisValueEntry): RedisEntryForm | null {
  switch (entry.type) {
    case 'hash':
      return {
        title: 'Edit field',
        submitLabel: 'Save',
        fields: [
          { id: 'field', label: 'Field', kind: 'bytes', initial: entry.field },
          { id: 'value', label: 'Value', kind: 'bytes', initial: entry.value, multiline: true }
        ]
      };
    case 'list':
      return {
        title: `Edit element ${entry.index}`,
        submitLabel: 'Save',
        fields: [
          { id: 'value', label: 'Value', kind: 'bytes', initial: entry.value, multiline: true }
        ]
      };
    case 'zset':
      return {
        title: 'Edit score',
        submitLabel: 'Save',
        fields: [
          { id: 'member', label: 'Member', kind: 'bytes', initial: entry.member, readOnly: true },
          { id: 'score', label: 'Score', kind: 'score', initial: entry.score }
        ]
      };
    case 'set':
    case 'stream':
      return null;
  }
}

export function addFormFor(type: RedisCollectionType): RedisEntryForm {
  switch (type) {
    case 'hash':
      return {
        title: 'Add field',
        submitLabel: 'Add',
        fields: [
          { id: 'field', label: 'Field', kind: 'bytes' },
          { id: 'value', label: 'Value', kind: 'bytes', multiline: true }
        ]
      };
    case 'list':
      return {
        title: 'Add element',
        submitLabel: 'Add',
        fields: [
          { id: 'value', label: 'Value', kind: 'bytes', multiline: true },
          {
            id: 'side',
            label: 'Where',
            kind: 'choice',
            initial: 'tail',
            options: [
              { value: 'tail', label: 'At the end (RPUSH)' },
              { value: 'head', label: 'At the start (LPUSH)' }
            ]
          }
        ]
      };
    case 'set':
      return {
        title: 'Add member',
        submitLabel: 'Add',
        fields: [{ id: 'member', label: 'Member', kind: 'bytes' }]
      };
    case 'zset':
      return {
        title: 'Add member',
        submitLabel: 'Add',
        fields: [
          { id: 'member', label: 'Member', kind: 'bytes' },
          { id: 'score', label: 'Score', kind: 'score', initial: '0' }
        ]
      };
    case 'stream':
      return {
        title: 'Add entry',
        submitLabel: 'Add',
        fields: [
          { id: 'field', label: 'Field', kind: 'bytes' },
          { id: 'value', label: 'Value', kind: 'bytes', multiline: true }
        ]
      };
  }
}

/**
 * The edits a submitted edit form makes, in order. A hash field whose name changed is renamed first (keeping its TTL),
 * then its value is set under the new name if that changed too. Nothing changed: no edits.
 */
export function editsFromEditForm(
  entry: RedisValueEntry,
  values: RedisEditValues
): RedisValueEdit[] {
  switch (entry.type) {
    case 'hash': {
      const edits: RedisValueEdit[] = [];
      const field = values.field ?? entry.field.bytes;
      const value = values.value ?? entry.value.bytes;
      if (field !== entry.field.bytes) {
        edits.push({
          kind: 'hash.rename',
          field: entry.field.bytes,
          newField: field,
          expected: entry.value.bytes
        });
      }
      if (value !== entry.value.bytes) {
        edits.push({ kind: 'hash.set', field, value, expected: entry.value.bytes });
      }
      return edits;
    }
    case 'list':
      return values.value === undefined || values.value === entry.value.bytes
        ? []
        : [
            {
              kind: 'list.set',
              index: entry.index,
              value: values.value,
              expected: entry.value.bytes
            }
          ];
    case 'zset':
      return values.score === undefined || values.score === entry.score
        ? []
        : [
            {
              kind: 'zset.set',
              member: entry.member.bytes,
              score: values.score,
              expected: entry.score
            }
          ];
    case 'set':
    case 'stream':
      return [];
  }
}

export function editFromAddForm(
  type: RedisCollectionType,
  values: RedisEditValues
): RedisValueEdit {
  switch (type) {
    case 'hash':
      return { kind: 'hash.set', field: values.field, value: values.value, expected: null };
    case 'list':
      return {
        kind: 'list.push',
        side: values.side === 'head' ? 'head' : 'tail',
        values: [values.value]
      };
    case 'set':
      return { kind: 'set.add', members: [values.member] };
    case 'zset':
      return { kind: 'zset.set', member: values.member, score: values.score, expected: null };
    case 'stream':
      return { kind: 'stream.add', fields: [{ field: values.field, value: values.value }] };
  }
}

export function deleteEditFor(entry: RedisValueEntry): RedisValueEdit {
  switch (entry.type) {
    case 'hash':
      return { kind: 'hash.delete', field: entry.field.bytes, expected: entry.value.bytes };
    case 'list':
      return { kind: 'list.remove', index: entry.index, expected: entry.value.bytes };
    case 'set':
      return { kind: 'set.remove', member: entry.member.bytes };
    case 'zset':
      return { kind: 'zset.remove', member: entry.member.bytes, expected: entry.score };
    case 'stream':
      return { kind: 'stream.delete', id: entry.id };
  }
}

/** How the delete confirmation names an entry. */
export function describeEntry(entry: RedisValueEntry): string {
  switch (entry.type) {
    case 'hash':
      return `field "${entry.field.display}"`;
    case 'list':
      return `element ${entry.index}`;
    case 'set':
    case 'zset':
      return `member "${entry.member.display}"`;
    case 'stream':
      return `entry ${entry.id}`;
  }
}
