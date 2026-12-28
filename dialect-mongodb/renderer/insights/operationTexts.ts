// ──────────────────────────────────────────────
// operationTexts.ts: what the lists of Logs & Queries say about an operation, and which row is which.
// ──────────────────────────────────────────────

import type { OperationSource } from '@ext/dialect-mongodb/shared/serverOperations';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';

const CELL_LENGTH = 300;

/** A command in a cell; undefined for one that says nothing. The details have all of it. */
export const commandCell = (text: string | undefined) =>
  text === undefined || text === '{}' ? undefined : clipText(text, CELL_LENGTH);

export const sourceText = ({ user, application, client }: OperationSource) =>
  [user, application, client].filter(value => value !== undefined).join(' · ') || undefined;

export interface Identified<T> {
  readonly id: string;
  readonly item: T;
}

/** Records and lines have no id, and two can be equal: the second of the same gets a number. */
export function identified<T>(
  items: readonly T[],
  nameOf: (item: T) => string
): readonly Identified<T>[] {
  const seen = new Map<string, number>();
  return items.map(item => {
    const name = nameOf(item);
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return { id: `${name}#${count}`, item };
  });
}

export const identityOf = ({ id }: Identified<unknown>) => id;
