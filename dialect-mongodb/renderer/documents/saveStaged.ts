// ──────────────────────────────────────────────
// saveStaged.ts: saves what a Documents tab has staged. It runs from a click and goes on when the tab is unmounted, so
// it works on the store: every document is settled there as soon as its outcome is known.
// ──────────────────────────────────────────────

import { hostDialogs } from '@host/renderer/dialogs';
import { log as rootLog } from '@host/renderer/log';
import { getHostConnection } from '@host/renderer/query';
import type { MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoWriteOutcome, MongoWriteResult } from '@ext/dialect-mongodb/shared/ops';
import {
  countText,
  documentKey,
  resolveUnknown,
  stagedDocument,
  stagedKind,
  type SaveOutcome,
  type StagedDocument,
  type UnknownWrite
} from '@ext/dialect-mongodb/shared/stagedEdits';
import {
  saveItem,
  savedOutcome,
  uncomparedReason,
  type SaveItem
} from '@ext/dialect-mongodb/shared/stagedSave';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import { dispatchStaged, stagedEdits } from './stagedEdits.store';

const log = rootLog.child('mongo-documents');

export interface SavePlace {
  readonly tabId: string;
  readonly connectionId: string;
  readonly database: string;
  readonly target: MongoEditTarget;
}

/** What the page has to show after a save. */
export interface SavedDocuments {
  /** The new versions of edited documents, by their staged id. */
  readonly written: ReadonlyMap<string, MongoObject>;
  /** Documents came or went, so the page must be read again. */
  readonly needsRefresh: boolean;
}

export async function saveStaged(
  place: SavePlace,
  { allOrNothing }: { readonly allOrNothing: boolean }
): Promise<SavedDocuments> {
  const run = new SaveRun(place);
  const { isSaving, documents } = stagedEdits(place.tabId);
  if (isSaving || documents.length === 0) return run.saved();
  const uncompared = new Set(
    documents.filter(staged => uncomparedReason(place.target, staged)).map(({ id }) => id)
  );
  if (!(await confirmDeletes(place, documents, uncompared.size))) return run.saved();

  await run.whileSaving(async () => {
    // What an earlier save left open is looked up first: writing it again could only end in a conflict with itself.
    for (const staged of stagedEdits(place.tabId).documents) {
      if (staged.outcome?.kind === 'unknown') await run.check(staged);
    }
    const left = stagedEdits(place.tabId).documents;
    const toSave = left.filter(({ id, outcome }) => {
      const wasOpen = documents.find(staged => staged.id === id)?.outcome?.kind === 'unknown';
      return !wasOpen || outcome?.kind === 'notSaved';
    });
    // One that turned out to be in conflict, or could not be looked up, holds back all the others.
    if (allOrNothing && toSave.length < left.length) return;
    if (allOrNothing) await run.saveTogether(toSave, uncompared);
    else await run.saveOneByOne(toSave, uncompared);
  });
  return run.saved();
}

/** Looks up what became of a write whose answer never came. */
export async function checkUnknownWrite(
  place: SavePlace,
  staged: StagedDocument
): Promise<SavedDocuments> {
  const run = new SaveRun(place);
  if (!stagedEdits(place.tabId).isSaving) await run.whileSaving(() => run.check(staged));
  return run.saved();
}

class SaveRun {
  private readonly written = new Map<string, MongoObject>();
  private needsRefresh = false;

  constructor(private readonly place: SavePlace) {}

  saved(): SavedDocuments {
    return { written: this.written, needsRefresh: this.needsRefresh };
  }

  async whileSaving(work: () => Promise<void>): Promise<void> {
    const { tabId } = this.place;
    dispatchStaged(tabId, { type: 'saveStarted' });
    try {
      await work();
    } finally {
      dispatchStaged(tabId, { type: 'saveEnded' });
    }
  }

  async saveOneByOne(
    documents: readonly StagedDocument[],
    uncompared: ReadonlySet<string>
  ): Promise<void> {
    for (const [at, staged] of documents.entries()) {
      // The tab was closed, and the user agreed to lose what was not saved by then.
      if (!stagedDocument(stagedEdits(this.place.tabId), staged.id)) return;
      const write = async (isUncompared: boolean) =>
        (await this.send([saveItem(this.place.target, staged, isUncompared)], false))[0];
      let outcome = await write(uncompared.has(staged.id));
      if (
        outcome.kind === 'needsConfirmation' &&
        (await confirmUncompared([staged], outcome.reason))
      )
        outcome = await write(true);
      this.settle(staged, outcome);
      // Most likely the connection is gone, and each of the others would end the same way.
      if (outcome.kind === 'unknown') {
        for (const rest of documents.slice(at + 1)) this.settle(rest, { kind: 'notSaved' });
        return;
      }
    }
  }

  async saveTogether(
    documents: readonly StagedDocument[],
    uncompared: ReadonlySet<string>
  ): Promise<void> {
    if (documents.length === 0) return;
    const agreed = new Set(uncompared);
    for (;;) {
      const items = documents.map(staged =>
        saveItem(this.place.target, staged, agreed.has(staged.id))
      );
      const outcomes = await this.send(items, true);
      const asking = documents.filter(
        ({ id }, at) => outcomes[at].kind === 'needsConfirmation' && !agreed.has(id)
      );
      const reason = outcomes.find(outcome => outcome.kind === 'needsConfirmation')?.reason ?? '';
      if (asking.length === 0 || !(await confirmUncompared(asking, reason))) {
        documents.forEach((staged, at) => this.settle(staged, outcomes[at]));
        return;
      }
      for (const { id } of asking) agreed.add(id);
    }
  }

  async check(staged: StagedDocument): Promise<void> {
    const { connectionId, database, target } = this.place;
    const { origin, current, id } = staged;
    const known = origin.kind === 'loaded' ? origin.document : current;
    const keyEjson = writeEjson(documentKey(target, known));
    const request = { database, collection: target.collection, keyEjson };
    try {
      const { documentEjson } = await callMongo(connectionId, 'mongo.readDocument', request);
      const found = documentEjson === undefined ? undefined : readEjsonObject(documentEjson);
      const result = resolveUnknown(staged, found);
      if (result.kind === 'written') {
        if (stagedKind(staged) === 'edited' && found) this.written.set(id, found);
        else this.needsRefresh = true;
      }
      dispatchStaged(this.place.tabId, { type: 'settle', id, outcome: checkedOutcome(result) });
    } catch (err) {
      this.settle(staged, { kind: 'unknown', message: errorMessage(err) });
    }
  }

  private settle(staged: StagedDocument, outcome: MongoWriteOutcome): void {
    const { id } = staged;
    // The server had the value already, which the page may not show.
    if (outcome.kind === 'unchanged') this.needsRefresh = true;
    if (outcome.kind === 'done') {
      const { documentEjson } = outcome;
      if (stagedKind(staged) === 'edited' && documentEjson !== undefined) {
        this.written.set(id, readEjsonObject(documentEjson));
      } else {
        this.needsRefresh = true;
      }
    }
    dispatchStaged(this.place.tabId, { type: 'settle', id, outcome: savedOutcome(outcome) });
  }

  /** One request, of one kind of change. A request that fails as a whole may still have written. */
  private async send(
    items: readonly SaveItem[],
    allOrNothing: boolean
  ): Promise<readonly MongoWriteOutcome[]> {
    try {
      const { outcomes } = await this.write(items, allOrNothing);
      if (outcomes.length === items.length) return outcomes;
      throw new Error('The answer does not match what was sent.');
    } catch (err) {
      log.warn('save got no answer', { connectionId: this.place.connectionId });
      return items.map(() => ({ kind: 'unknown', message: errorMessage(err) }));
    }
  }

  private write(items: readonly SaveItem[], allOrNothing: boolean): Promise<MongoWriteResult> {
    const { connectionId, database, target } = this.place;
    const request = { database, collection: target.collection, allOrNothing };
    const edits = items.flatMap(item => (item.kind === 'edit' ? [item.edit] : []));
    if (edits.length > 0) {
      return callMongo(connectionId, 'mongo.applyEdits', { ...request, edits });
    }
    const documentEjsons = items.flatMap(item =>
      item.kind === 'insert' ? [item.documentEjson] : []
    );
    if (documentEjsons.length > 0) {
      return callMongo(connectionId, 'mongo.insertDocuments', { ...request, documentEjsons });
    }
    const targets = items.flatMap(item => (item.kind === 'delete' ? [item.target] : []));
    return callMongo(connectionId, 'mongo.deleteDocuments', { ...request, targets });
  }
}

function checkedOutcome(result: UnknownWrite): SaveOutcome {
  if (result.kind === 'written') return { kind: 'done' };
  return result.kind === 'notWritten' ? { kind: 'notSaved' } : result;
}

// ── Questions ──

/** Staging a delete can be undone; saving it cannot, so this is where it is asked. */
async function confirmDeletes(
  { connectionId, target }: SavePlace,
  documents: readonly StagedDocument[],
  uncomparedCount: number
): Promise<boolean> {
  const deletes = documents.filter(staged => stagedKind(staged) === 'deleted').length;
  if (deletes === 0) return true;
  const others = documents.length - deletes;
  const title = `Delete ${countText(deletes, 'document')}?`;
  const message = [
    `This permanently deletes ${countText(deletes, 'document')} from "${target.collection}".`,
    others > 0 && `Changes to ${countText(others, 'other document')} will also be saved.`,
    uncomparedCount > 0 &&
      `${countText(uncomparedCount, 'document')} cannot be compared with what is there now, so a change someone else made since would be deleted with it.`,
    '\n\nThis cannot be undone.'
  ]
    .filter(Boolean)
    .join(' ');
  const connection = getHostConnection(connectionId);
  if (connection?.environment !== 'production') {
    return hostDialogs.confirm({ title, message, confirmText: 'Delete', isDangerous: true });
  }
  const typed = await hostDialogs.prompt({
    title,
    message: `${message}\n\n"${connection.name}" is tagged PRODUCTION. Type the connection name to confirm.`,
    promptPlaceholder: `Type "${connection.name}" to confirm`,
    confirmText: 'Delete',
    isDangerous: true,
    validator: value => ({
      isValid: value === connection.name,
      message: 'This is not the connection name.'
    })
  });
  return typed === connection.name;
}

function confirmUncompared(documents: readonly StagedDocument[], reason: string): Promise<boolean> {
  const [{ current }] = documents;
  const what =
    documents.length === 1
      ? previewText(current.entries[0]?.[1] ?? current, 80)
      : countText(documents.length, 'document');
  return hostDialogs.confirm({
    title: 'Delete without comparing?',
    message: `${what}: ${reason}\n\nThe document is not compared with what you loaded, so a change someone else made since would be deleted with it.`,
    confirmText: 'Delete Anyway',
    isDangerous: true
  });
}
