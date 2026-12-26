import type { KnownCapture, KnownCheck } from '../collection.types';

export type CheckKind = KnownCheck['kind'];

export const JSON_TYPES = ['string', 'number', 'boolean', 'null', 'object', 'array'] as const;

/** A check of another kind in the place of `check`, with what it expects where that can still be meant. */
export function withKind(check: KnownCheck, kind: CheckKind): KnownCheck {
  if (check.kind === kind) return check;
  const { id, enabled } = check;
  switch (kind) {
    case 'status':
      return { id, enabled, kind, operator: 'in-range', expected: '2xx' };
    case 'time':
      return { id, enabled, kind, expected: '1000' };
    case 'header':
      return { id, enabled, kind, name: 'Content-Type', operator: 'exists', expected: '' };
    case 'body':
      return { id, enabled, kind, path: '$.', operator: 'exists', expected: '' };
    case 'database':
      return {
        id,
        enabled,
        kind,
        connectionId: '',
        query: { text: '' },
        measure: 'row-count',
        operator: 'equals',
        expected: '1'
      };
    default:
      return kind satisfies never;
  }
}

/** The first check most requests want. */
export const newCheck = (id: string): KnownCheck => ({
  id,
  kind: 'status',
  operator: 'in-range',
  expected: '2xx'
});

export const newCapture = (id: string): KnownCapture => ({
  id,
  kind: 'body',
  variable: '',
  path: '$.'
});
