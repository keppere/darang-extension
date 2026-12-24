// ──────────────────────────────────────────────
// mongoEdits.ts: edits and deletes of documents, planned from what the window loaded and changed.
// ──────────────────────────────────────────────

import type { Collection } from 'mongodb';
import {
  planDelete,
  planFieldEdits,
  planReplacement,
  type MongoEditTarget,
  type MongoFieldEdit
} from '@ext/dialect-mongodb/shared/editPlan';
import { readEjson, readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import type {
  MongoApplyEditsRequest,
  MongoCollectionTarget,
  MongoDeleteDocumentsRequest,
  MongoDeleteTarget,
  MongoDocumentEdit,
  MongoWireFieldEdit,
  MongoWriteResult
} from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { toBsonDocument } from './bsonWriter';
import { readCollectionFacts } from './mongoCollection';
import { NO_TRANSACTIONS, refusedAll, saveSteps, writeScope, type SaveStep } from './mongoSaving';
import { writeFailure } from './mongoWriteErrors';

function fieldEdit(edit: MongoWireFieldEdit): MongoFieldEdit {
  return edit.kind === 'set'
    ? { kind: 'set', path: edit.path, value: readEjson(edit.valueEjson) }
    : edit;
}

function editStep(
  collection: Collection,
  target: MongoEditTarget,
  { loadedEjson, change }: MongoDocumentEdit
): SaveStep {
  const loaded = readEjsonObject(loadedEjson);
  const plan =
    change.kind === 'fields'
      ? planFieldEdits(target, loaded, change.edits.map(fieldEdit))
      : planReplacement(target, loaded, readEjsonObject(change.documentEjson));
  if (plan.kind === 'refused' || plan.kind === 'unchanged') {
    return { kind: 'decided', outcome: plan };
  }
  const filter = toBsonDocument(plan.filter);
  const step = {
    kind: 'write',
    keyFilter: plan.keyFilter,
    collation: plan.collation,
    isDelete: false
  } as const;
  if (plan.kind === 'replace') {
    const replacement = toBsonDocument(plan.replacement);
    return {
      ...step,
      send: async options =>
        (await collection.replaceOne(filter, replacement, options)).matchedCount
    };
  }
  // The driver looks for the operators in a plain object.
  const update = Object.fromEntries(toBsonDocument(plan.update).entries());
  return {
    ...step,
    send: async options => (await collection.updateOne(filter, update, options)).matchedCount
  };
}

function deleteStep(
  collection: Collection,
  target: MongoEditTarget,
  subject: MongoDeleteTarget
): SaveStep {
  const plan = planDelete(
    target,
    subject.kind === 'document'
      ? { kind: 'document', document: readEjsonObject(subject.documentEjson) }
      : { kind: 'stub', key: readEjsonObject(subject.keyEjson) }
  );
  if (plan.kind === 'refused') return { kind: 'decided', outcome: plan };
  if (subject.kind === 'document' && !plan.compared) {
    const reason =
      'The document is too large to check whether someone changed it. It would be deleted by its _id alone.';
    return { kind: 'decided', outcome: { kind: 'needsConfirmation', reason } };
  }
  const filter = toBsonDocument(plan.filter);
  return {
    kind: 'write',
    keyFilter: plan.keyFilter,
    collation: plan.collation,
    isDelete: true,
    send: async options => (await collection.deleteOne(filter, options)).deletedCount
  };
}

/** Plans and saves one step for each item. */
function saveItems<T>(
  adapter: MongoAdapter,
  request: MongoCollectionTarget & { readonly allOrNothing: boolean },
  items: readonly T[],
  toStep: (collection: Collection, target: MongoEditTarget, item: T) => SaveStep,
  signal: AbortSignal | undefined
): Promise<MongoWriteResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const facts = await readCollectionFacts(client, run, adapter.server, request);
      const needsTransaction = request.allOrNothing && !adapter.server.hasTransactions;
      const refusal = facts.editRefusal ?? (needsTransaction ? NO_TRANSACTIONS : undefined);
      if (refusal) return refusedAll(items.length, refusal);
      const scope = writeScope(client, run, request);
      const steps = items.map((item): SaveStep => {
        try {
          return toStep(scope.collection, facts.target, item);
        } catch (err) {
          return { kind: 'decided', outcome: writeFailure(err) };
        }
      });
      return saveSteps(scope, steps, request.allOrNothing);
    },
    { signal }
  );
}

export function applyEdits(
  adapter: MongoAdapter,
  request: MongoApplyEditsRequest,
  signal?: AbortSignal
): Promise<MongoWriteResult> {
  return saveItems(adapter, request, request.edits, editStep, signal);
}

export function deleteDocuments(
  adapter: MongoAdapter,
  request: MongoDeleteDocumentsRequest,
  signal?: AbortSignal
): Promise<MongoWriteResult> {
  return saveItems(adapter, request, request.targets, deleteStep, signal);
}
