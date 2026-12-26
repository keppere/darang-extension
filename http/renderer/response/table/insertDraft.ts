import type { ColumnMapping, MaskedChoice } from '@ext/http/shared/insertPlan';

export type InsertPhase =
  | { kind: 'choosing'; error?: string }
  | { kind: 'inserting' }
  | { kind: 'done'; inserted: number; total: number; errors: string[] };

/** What the user chose so far. A choice nobody made yet is absent. */
export interface InsertDraft {
  connectionId?: string;
  database?: string;
  table?: string;
  /** Without one, the columns are matched by name. */
  mapping?: ColumnMapping;
  masked?: MaskedChoice;
  phase: InsertPhase;
}

export type InsertAction =
  | { type: 'connection'; connectionId: string }
  | { type: 'database'; database: string }
  | { type: 'table'; table: string }
  | { type: 'mapping'; mapping: ColumnMapping }
  | { type: 'masked'; masked: MaskedChoice }
  | { type: 'phase'; phase: InsertPhase };

export const EMPTY_DRAFT: InsertDraft = { phase: { kind: 'choosing' } };

/** Whoever chooses another place chooses again what is in it. */
export function insertReducer(draft: InsertDraft, action: InsertAction): InsertDraft {
  // What is being inserted was read from the draft: a change now would not be in it.
  if (draft.phase.kind === 'inserting' && action.type !== 'phase') return draft;
  const { connectionId, database, masked } = draft;
  const { phase } = EMPTY_DRAFT;
  switch (action.type) {
    case 'connection':
      return { connectionId: action.connectionId, masked, phase };
    case 'database':
      return { connectionId, database: action.database, masked, phase };
    case 'table':
      return { connectionId, database, table: action.table, masked, phase };
    case 'mapping':
      return { ...draft, mapping: action.mapping, phase };
    case 'masked':
      return { ...draft, masked: action.masked, phase };
    case 'phase':
      return { ...draft, phase: action.phase };
    default:
      return action satisfies never;
  }
}
