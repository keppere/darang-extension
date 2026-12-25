// ──────────────────────────────────────────────
// stagedSave.ts: staged documents as what a save sends and as the shell text of what will run. The worker plans each
// write again from the same loaded document with the same code, so the text is what it does.
// ──────────────────────────────────────────────

import { documentKey, type MongoEditTarget, type MongoFieldEdit } from './editPlan';
import { readEjsonObject, sameMongoValue, writeEjson } from './mongoEjson';
import { formatMongoCommand, type MongoCommand } from './mongoScript';
import { mongoObject, objectEntry, type MongoObject, type MongoValue } from './mongoValue';
import {
  MONGO_WRITE_BATCH_MAX,
  type MongoDeleteTarget,
  type MongoDocumentEdit,
  type MongoWireFieldEdit,
  type MongoWriteOutcome
} from './ops';
import {
  fieldEdits,
  planStaged,
  stagedKind,
  type SaveOutcome,
  type StagedDocument,
  type StagedKind,
  type StagedPlan
} from './stagedEdits';
import { clipText } from './valueText';

// ── What is sent ──

export type SaveItem =
  | { readonly kind: 'edit'; readonly edit: MongoDocumentEdit }
  | { readonly kind: 'insert'; readonly documentEjson: string }
  | { readonly kind: 'delete'; readonly target: MongoDeleteTarget };

/** `isUncompared`: the user agreed to delete the document by its key alone. */
export function saveItem(
  target: MongoEditTarget,
  staged: StagedDocument,
  isUncompared: boolean
): SaveItem {
  const { origin, steps, current, deletedAt } = staged;
  if (origin.kind === 'new') return { kind: 'insert', documentEjson: writeEjson(current) };
  if (origin.kind === 'stub' || (deletedAt !== undefined && isUncompared)) {
    const key = origin.kind === 'stub' ? origin.key : documentKey(target, origin.document);
    return { kind: 'delete', target: { kind: 'uncompared', keyEjson: writeEjson(key) } };
  }
  const loadedEjson = writeEjson(origin.document);
  if (deletedAt !== undefined) {
    return { kind: 'delete', target: { kind: 'document', documentEjson: loadedEjson } };
  }
  const edits = fieldEdits(steps);
  const change = edits
    ? { kind: 'fields' as const, edits: edits.map(wireEdit) }
    : { kind: 'replace' as const, documentEjson: writeEjson(current) };
  return { kind: 'edit', edit: { loadedEjson, change } };
}

function wireEdit(edit: MongoFieldEdit): MongoWireFieldEdit {
  if (edit.kind !== 'set') return edit;
  return { kind: 'set', path: edit.path, valueEjson: writeEjson(edit.value) };
}

export function savedOutcome(outcome: MongoWriteOutcome): SaveOutcome {
  if (outcome.kind === 'conflict') {
    return { kind: 'conflict', current: readEjsonObject(outcome.documentEjson) };
  }
  return outcome.kind === 'done' ? { kind: 'done' } : outcome;
}

/** Why a delete runs without comparing the document, or undefined when it is compared. */
export function uncomparedReason(
  target: MongoEditTarget,
  staged: StagedDocument
): string | undefined {
  const plan = planStaged(target, staged);
  if (plan.kind !== 'delete' || plan.compared) return undefined;
  return staged.origin.kind === 'stub'
    ? 'The document was not loaded, so it cannot be compared with what is there now.'
    : 'The document is too large to compare with what is there now.';
}

/** Why these documents cannot be saved in one transaction, or undefined when they can. One request is one transaction. */
export function allOrNothingRefusal(
  hasTransactions: boolean,
  documents: readonly StagedDocument[]
): string | undefined {
  if (!hasTransactions) return 'This server has no transactions: they need a replica set.';
  const kinds = new Set<StagedKind>(documents.map(stagedKind));
  if (kinds.size > 1) {
    return 'Edited, new and deleted documents cannot be saved in one transaction together yet.';
  }
  return documents.length > MONGO_WRITE_BATCH_MAX
    ? `One transaction takes at most ${MONGO_WRITE_BATCH_MAX.toLocaleString('en-US')} documents.`
    : undefined;
}

// ── What it says ──

/** Beyond this a statement is cut in the preview; what runs is whole. */
const MAX_STATEMENT_TEXT = 20_000;

export function stagedCommandText(target: MongoEditTarget, staged: StagedDocument): string {
  const plan = planStaged(target, staged);
  if (plan.kind === 'refused') return `// ${plan.reason}`;
  if (plan.kind === 'unchanged') return '// Nothing to save';
  return clipText(`${formatMongoCommand(command(target.collection, plan))};`, MAX_STATEMENT_TEXT);
}

function command(
  collection: string,
  plan: Exclude<StagedPlan, { kind: 'refused' | 'unchanged' }>
): MongoCommand {
  if (plan.kind === 'insert') {
    return { kind: 'insertOne', collection, document: plan.document, options: mongoObject() };
  }
  const options = mongoObject([['collation', plan.collation]]);
  const { filter } = plan;
  switch (plan.kind) {
    case 'update':
      return { kind: 'updateOne', collection, filter, update: plan.update, options };
    case 'replace':
      return { kind: 'replaceOne', collection, filter, replacement: plan.replacement, options };
    case 'delete':
      return { kind: 'deleteOne', collection, filter, options };
    default:
      return plan satisfies never;
  }
}

// ── Three versions of a document ──

export interface ComparedField {
  readonly name: string;
  readonly loaded?: MongoValue;
  readonly mine?: MongoValue;
  readonly now?: MongoValue;
  readonly isChangedByMe: boolean;
  readonly isChangedThere: boolean;
}

/** The top-level fields that differ between what was loaded, what the user made of it, and what is there now. */
export function comparedFields(staged: StagedDocument, now: MongoObject): ComparedField[] {
  const loaded = staged.origin.kind === 'loaded' ? staged.origin.document : mongoObject();
  const mine = staged.deletedAt === undefined ? staged.current : mongoObject();
  const names = new Set([loaded, mine, now].flatMap(({ entries }) => entries.map(([key]) => key)));
  return [...names].flatMap((name): ComparedField[] => {
    const [was, changed, found] = [loaded, mine, now].map(version => objectEntry(version, name));
    const isChangedByMe = !sameMongoValue(was, changed);
    const isChangedThere = !sameMongoValue(was, found);
    if (!isChangedByMe && !isChangedThere) return [];
    return [{ name, loaded: was, mine: changed, now: found, isChangedByMe, isChangedThere }];
  });
}
